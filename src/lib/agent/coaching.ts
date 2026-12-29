import type { PoolClient } from "pg";
import { z } from "zod";
import { Failure } from "../database";

const date = z.iso.date().refine((value) => !value.startsWith("0000"));
const text = z.string().regex(/\S/);
export const coachingInput = z.strictObject({
  kind: z.enum(["commitment", "session_note", "follow_up", "proposed_plan"]),
  occurred_on: date,
  due_on: date.optional(),
  title: text.max(300),
  body: text,
  source: text.max(500),
  relates_to: z.array(z.uuid()).max(50).optional(),
  external_id: text.max(200).optional(),
});

export type CoachingRecord = z.infer<typeof coachingInput> & {
  id: string;
  author: string;
  created_at: string;
};

// JSON in Postgres preserves calendar dates independently of the Node time zone.
const record = "jsonb_strip_nulls(to_jsonb(c) - 'user_id') as item";

export async function coachingRecords(
  db: PoolClient,
  user: string,
): Promise<CoachingRecord[]> {
  const { rows } = await db.query(
    `select ${record} from coaching_records c where user_id=$1 order by created_at desc, id`,
    [user],
  );
  return rows.map((row) => row.item);
}

export async function appendCoaching(
  db: PoolClient,
  user: string,
  agent: string,
  input: z.infer<typeof coachingInput>,
): Promise<CoachingRecord> {
  const {
    kind,
    occurred_on,
    due_on,
    title,
    body,
    source,
    relates_to,
    external_id,
  } = input;
  const original = async () =>
    (
      await db.query(
        `select ${record} from coaching_records c
       where user_id=$1 and author=$2 and external_id=$3`,
        [user, agent, external_id],
      )
    ).rows[0]?.item;
  if (external_id) {
    const existing = await original();
    if (existing) return existing;
  }
  if (relates_to?.length) {
    const owned = await db.query(
      "select id from coaching_records where user_id=$1 and id=any($2::uuid[])",
      [user, relates_to],
    );
    if (owned.rowCount !== relates_to.length)
      throw new Failure(400, "Invalid or duplicate related record");
  }
  const { rows } = await db.query(
    `insert into coaching_records as c
       (user_id,author,kind,occurred_on,due_on,title,body,source,relates_to,external_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict (user_id,author,external_id) do nothing returning ${record}`,
    [
      user,
      agent,
      kind,
      occurred_on,
      due_on,
      title,
      body,
      source,
      relates_to,
      external_id,
    ],
  );
  // A concurrent insert can win after the lookup. A new statement sees its commit.
  return rows[0]?.item ?? (await original());
}
