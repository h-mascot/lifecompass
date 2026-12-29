import { isDeepStrictEqual } from "node:util";
import { Pool, PoolClient } from "pg";
import type { Dump } from "./import/sql";
import { QUESTIONS } from "./questions";
import { reflectionProgress } from "./journal";
import type { Mode } from "./types";

const shared = globalThis as typeof globalThis & { lifePool?: Pool };
export function pool() {
  if (!process.env.DATABASE_URL) throw new Error("Missing database");
  return (shared.lifePool ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    statement_timeout: 10000,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 5000,
    allowExitOnIdle: true,
  }));
}
export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function draftConflict() {
  return new Failure(409, "This changed elsewhere. Your draft is still here.");
}

export function isMap(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

// A list is one editable text box. Calendar months and area scores are
// separate controls. Merge only the controls changed since the editor opened.
function reconcile(
  key: string,
  original: unknown,
  proposed: unknown,
  stored: unknown,
) {
  if (
    isDeepStrictEqual(stored, original) ||
    isDeepStrictEqual(stored, proposed)
  )
    return proposed;
  if (isDeepStrictEqual(original, proposed)) return stored;
  const base = original ?? {};
  const type = QUESTIONS.find((q) => q.id === key)?.type;
  if (
    (type !== "calendar" && type !== "rating") ||
    !isMap(base) ||
    !isMap(stored) ||
    !isMap(proposed)
  )
    throw draftConflict();
  return mergeFields(base, proposed, stored);
}

// Compare one editable control at a time against the locked record. A
// different value on both sides aborts the whole write, including siblings.
export function mergeFields(
  base: Record<string, unknown>,
  proposed: Record<string, unknown>,
  stored: Record<string, unknown>,
) {
  const merged = new Map(Object.entries(stored));
  for (const field of new Set([
    ...Object.keys(base),
    ...Object.keys(proposed),
  ])) {
    if (isDeepStrictEqual(base[field], proposed[field])) continue;
    if (
      !isDeepStrictEqual(stored[field], base[field]) &&
      !isDeepStrictEqual(stored[field], proposed[field])
    )
      throw draftConflict();
    if (Object.hasOwn(proposed, field)) merged.set(field, proposed[field]);
    else merged.delete(field);
  }
  return Object.fromEntries(merged);
}

const tables = {
  profiles: [
    "email",
    "full_name",
    "avatar_url",
    "theme",
    "created_at",
    "updated_at",
  ],
  reflections: [
    "id",
    "year",
    "period",
    "period_label",
    "mode",
    "progress",
    "completed",
    "started_at",
    "completed_at",
    "upgraded_from",
    "created_at",
    "updated_at",
  ],
  responses: [
    "id",
    "reflection_id",
    "question_id",
    "value",
    "created_at",
    "updated_at",
  ],
  achievements: ["id", "type", "unlocked_at"],
};
const keys = {
  profiles: [],
  reflections: ["id"],
  responses: ["reflection_id", "question_id"],
  achievements: ["type"],
};
const order = {
  profiles: "user_id",
  reflections:
    "year,case period when 'q1' then 1 when 'mid_year' then 2 else 3 end,is_current,version_number",
  responses: "reflection_id,question_id",
  achievements: "type",
};
const names = Object.keys(tables) as (keyof typeof tables)[];
export function journal(db: PoolClient, user: string) {
  const query = (sql: string, ...args: unknown[]) =>
    db.query(sql, [user, ...args]);
  async function read() {
    const result: Record<string, unknown> = { schemaVersion: 1 };
    for (const table of names) {
      result[table] = (
        await query(
          `select extra || (to_jsonb(t)-'extra'-'user_id'-'search_vector') as item from ${table === "reflections" ? "reflection_versions" : table} t where user_id=$1 order by ${order[table]}`,
        )
      ).rows.map((r) => r.item);
    }
    return result;
  }
  async function restore(dump: Dump) {
    let inserted = 0,
      conflicts = 0;
    for (const table of names) {
      for (const row of dump[table]) {
        const fields = tables[table].filter((f) => Object.hasOwn(row, f));
        const extra = Object.fromEntries(
          Object.entries(row).filter(
            ([k]) =>
              !fields.includes(k) &&
              !["user_id", "search_vector", "extra"].includes(k) &&
              !(
                table === "reflections" &&
                ["is_current", "version_number", "successor_id"].includes(k)
              ),
          ),
        );
        const values = fields.map((f) =>
          f === "value" ? JSON.stringify(row[f]) : row[f],
        );
        const columns = [...fields, "extra"];
        const changes = columns
          .filter((f) => !(keys[table] as string[]).includes(f))
          .map((f) =>
            f === "extra"
              ? `extra=${table}.extra || excluded.extra`
              : `${f}=excluded.${f}`,
          );
        const record = await query(
          `insert into ${table}(user_id,${columns}) values($1,${columns.map((_, i) => "$" + (i + 2))})
on conflict (user_id${keys[table].map((k) => "," + k).join("")}) do update set ${changes} returning xmax=0 as fresh`,
          ...values,
          JSON.stringify(extra),
        );
        if (record.rows[0].fresh) inserted++;
        else conflicts++;
      }
    }
    // Preserve explicit legacy progress. Missing values depend on the merged
    // answers, including any the owner already had before this import.
    const derive = new Set(dump.responses.map((a) => a.reflection_id));
    for (const r of dump.reflections) {
      if (r.progress == null) derive.add(r.id);
      else derive.delete(r.id);
    }
    if (derive.size) {
      const merged = await query(
        `select r.id, r.mode, r.completed,
          (select jsonb_object_agg(a.question_id, a.value) from responses a
           where a.user_id=$1 and a.reflection_id=r.id) as answers
         from reflections r where r.user_id=$1 and r.id=any($2::text[])`,
        [...derive],
      );
      await query(
        `update reflections r set progress=p.percent
         from unnest($2::text[], $3::int[]) as p(id, percent)
         where r.user_id=$1 and r.id=p.id and r.progress is distinct from p.percent`,
        merged.rows.map((r) => r.id),
        merged.rows.map((r) =>
          r.completed
            ? 100
            : reflectionProgress(r.mode, r.answers ?? {}).percent,
        ),
      );
    }
    const summary = { inserted, conflicts };
    await query(
      "insert into import_audits(user_id,summary) values($1,$2)",
      summary,
    );
    return summary;
  }
  async function search(params: URLSearchParams) {
    return (
      await query(
        `select reflection_id,question_id,value,year,period,mode,is_current,version_number::int from responses a join reflection_versions r on r.user_id=a.user_id and r.id=a.reflection_id
where a.user_id=$1 and r.user_id=$1 and search_vector @@ plainto_tsquery('simple',$2)
and ($3::int is null or year=$3) and ($4::text is null or period=$4) and ($5::text is null or mode=$5) order by year desc,period,is_current desc,version_number desc,question_id`,
        params.get("q"),
        params.get("year") || null,
        params.get("period") || null,
        params.get("mode") || null,
      )
    ).rows;
  }
  async function write(
    action: string,
    b: Partial<{
      id: string;
      year: number;
      period: string;
      mode: Mode;
      question_id: string;
      value: unknown;
      completed: boolean;
      answers: Record<string, unknown>;
      expected: Record<string, unknown>;
      resume: boolean;
      requireCurrent: boolean;
    }>,
    overwrite = true,
  ) {
    if (action === "reflections" && !b.id) {
      if (b.resume) {
        // Serialize even the first start, when there is no reflection to lock.
        await query("select id from users where id=$1 for no key update");
        const current = await query(
          "select id from reflection_versions where user_id=$1 and year=$2 and period=$3 and is_current",
          b.year,
          b.period,
        );
        if (current.rowCount) return current.rows[0];
      }
      return (
        await query(
          "insert into reflections(user_id,year,period,mode) values($1,$2,$3,$4) returning id",
          b.year,
          b.period,
          b.mode,
        )
      ).rows[0];
    }
    const source = (
      await query(
        "select * from reflections where user_id=$1 and id=$2 for update",
        b.id,
      )
    ).rows[0];
    if (!source) throw new Failure(404, "Reflection unavailable");
    // Upgrades lock the same parent. Read the version view after acquiring
    // that lock, before any completion, answer or shared-context writes.
    if (action === "save" && b.requireCurrent) {
      const current = await query(
        "select is_current from reflection_versions where user_id=$1 and id=$2",
        b.id,
      );
      if (!current.rows[0]?.is_current) throw draftConflict();
    }
    if (action === "delete") {
      await query("delete from reflections where user_id=$1 and id=$2", b.id);
      return { deleted: true };
    }
    if (action === "upgrade") {
      if (!(
        (source.mode === "quick" && b.mode === "ok") ||
        (source.mode === "ok" && b.mode === "deep")
      ))
        throw new Failure(400, "Invalid upgrade");
      // The parent is already locked. Use a fresh READ COMMITTED snapshot
      // after that lock so a concurrent upgrade is visible before copying.
      const { successor_id } = (
        await query(
          "select successor_id from reflection_versions where user_id=$1 and id=$2",
          b.id,
        )
      ).rows[0];
      if (successor_id != null) return { id: successor_id, reused: true };
      const copy = (
        await query(
          `insert into reflections(user_id,year,period,period_label,mode,started_at,upgraded_from)
select $1,year,period,period_label,$3,started_at,id from reflections where user_id=$1 and id=$2 returning id`,
          b.id,
          b.mode,
        )
      ).rows[0];
      await query(
        "insert into responses(user_id,reflection_id,question_id,value,created_at,updated_at,extra) select $1,$3,question_id,value,created_at,updated_at,extra from responses where user_id=$1 and reflection_id=$2",
        b.id,
        copy.id,
      );
      b.id = copy.id;
    } else if (action === "save") {
      if (b.completed === true)
        await query(
          "insert into achievements(user_id,type) values($1,'first_journey') on conflict do nothing",
        );
    } else throw new Failure(400, "Invalid request");
    if (action === "save" || action === "upgrade") {
      if (
        b.answers !== undefined &&
        (!b.answers ||
          typeof b.answers !== "object" ||
          Array.isArray(b.answers) ||
          Object.getPrototypeOf(b.answers) !== Object.prototype)
      )
        throw new Failure(400, "Expected an answers object");
      const answers = b.question_id
        ? { [b.question_id]: b.value }
        : b.answers || {};
      // The reflection lock serializes journal saves. Lock matching answers
      // too, since a legacy import can update just a response. On upgrade the
      // copy holds the latest source values. Any conflict rolls it back.
      const expected = b.expected;
      if (expected !== undefined && !isMap(expected))
        throw new Failure(400, "Expected original answers");
      const stored = new Map<string, unknown>();
      if (expected && Object.keys(answers).length) {
        const records = await query(
          "select question_id,value from responses where user_id=$1 and reflection_id=$2 and question_id=any($3::text[]) for update",
          b.id,
          Object.keys(answers),
        );
        for (const r of records.rows) stored.set(r.question_id, r.value);
      }
      for (const [key, proposed] of Object.entries(answers)) {
        if (expected && !Object.hasOwn(expected, key))
          throw new Failure(400, "Missing original answer");
        const value = expected
          ? reconcile(key, expected[key], proposed, stored.get(key) ?? null)
          : proposed;
        const written = await query(
          `insert into responses(user_id,reflection_id,question_id,value) values($1,$2,$3,$4)
on conflict(user_id,reflection_id,question_id) do update set value=excluded.value,updated_at=now()
where responses.value=excluded.value or
  ($5::boolean and ($6::jsonb is null or responses.value=$6::jsonb))`,
          b.id,
          key,
          JSON.stringify(value),
          overwrite,
          expected ? JSON.stringify(stored.get(key) ?? null) : null,
        );
        if (!written.rowCount && expected) throw draftConflict();
        if (!written.rowCount)
          throw new Failure(
            409,
            "Different answer exists. Set overwrite to true to replace it.",
          );
      }
    }
    const saved = await query(
      "select jsonb_object_agg(question_id, value) as answers from responses where user_id=$1 and reflection_id=$2",
      b.id,
    );
    const { percent } = reflectionProgress(
      action === "upgrade" ? b.mode : source.mode,
      saved.rows[0].answers ?? {},
    );
    await query(
      `update reflections set updated_at=now(),completed=coalesce($3,completed),
completed_at=case when $3 then coalesce(completed_at,now()) when not $3 then null else completed_at end,
progress=case when coalesce($3,completed) then 100 else $4::int end
where user_id=$1 and id=$2`,
      b.id,
      b.completed,
      percent,
    );
    return { id: b.id };
  }
  return { read, restore, search, write };
}
