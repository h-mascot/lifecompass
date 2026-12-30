import { z } from "zod";
import type { PoolClient } from "pg";
import { Failure, draftConflict, journal } from "../database";
import { QUESTIONS, getQuestionsForMode } from "../questions";
import { LIFE_AREAS } from "../types";
import { reviewId, reviewFields } from "./reviews";
import { tool } from "./tool";

const year = reviewFields.year;
const question_id = z.enum(QUESTIONS.map((q) => q.id));
const ratingQuestionId = z.enum(
  QUESTIONS.filter((q) => q.type === "rating").map((q) => q.id),
);
const area_id = z.enum(LIFE_AREAS.map((a) => a.id));
const context = z.string().max(4000);
const key = { year, question_id, area_id: area_id.nullish() };
const contextWrite = z
  .strictObject({ ...key, context })
  .superRefine((value, check) => {
    const question = QUESTIONS.find((q) => q.id === value.question_id);
    if (question?.type === "rating" && !value.area_id)
      check.addIssue({
        code: "custom",
        path: ["area_id"],
        message: "required",
      });
    if (question?.type !== "rating" && value.area_id)
      check.addIssue({
        code: "custom",
        path: ["area_id"],
        message: "not allowed",
      });
  });
const ownerContext = contextWrite.extend({ expected: context.optional() });
const list = z.array(z.string().trim().min(1).max(2000)).max(50);
const nonRatingContextKeys = Object.fromEntries(
  QUESTIONS.filter((q) => q.type !== "rating").map((q) => [
    q.id + "_context",
    context.optional(),
  ]),
);
const imports = z.strictObject({
  year,
  question_id: ratingQuestionId.optional(),
  review_id: reviewId.optional(),
  overwrite: z.boolean().optional(),
  data: z.strictObject({
    ...Object.fromEntries(LIFE_AREAS.map((a) => [a.id, context.optional()])),
    ...nonRatingContextKeys,
    ...Object.fromEntries(
      QUESTIONS.filter((q) => q.type === "list").map((q) => [
        q.id + "_extra",
        list.optional(),
      ]),
    ),
  }),
});
export async function contexts(
  db: PoolClient,
  uid: string,
  filter?: { year: number; question_id?: string; area_id?: string },
) {
  const rows = (
    await db.query(
      `select year,question_id,nullif(area_id,'') as area_id,context from rating_context where user_id=$1
 and ($2::int is null or year=$2) and ($3::text is null or question_id=$3)
 and ($4::text is null or nullif(area_id,'')=$4) order by year,question_id,area_id`,
      [uid, filter?.year, filter?.question_id, filter?.area_id],
    )
  ).rows;
  return rows;
}
export async function putContext(
  db: PoolClient,
  uid: string,
  input: unknown,
  overwrite = true,
) {
  const parsed = ownerContext.safeParse(input);
  if (!parsed.success)
    throw new Failure(
      400,
      "Check rating context " +
        String(parsed.error.issues[0].path[0] ?? "fields").replaceAll("_", " "),
    );
  const { year, question_id, area_id, context, expected } = parsed.data;
  const storedArea = area_id ?? "";
  const result = await db.query(
    `insert into rating_context as c(user_id,year,question_id,area_id,context) values($1,$2,$3,$4,$5)
 on conflict(user_id,year,question_id,area_id) do update set context=excluded.context
 where $6 and (
   ($7::text is null and c.context is distinct from excluded.context)
   or c.context=$7 or ($7 is not null and c.context=excluded.context)
 ) returning xmax=0 as fresh`,
    [uid, year, question_id, storedArea, context, overwrite, expected],
  );
  if (!result.rowCount && expected !== undefined) throw draftConflict();
  return result.rows[0]?.fresh === true
    ? "inserted"
    : result.rowCount
      ? "updated"
      : "skipped";
}
export async function importContexts(
  db: PoolClient,
  uid: string,
  input: z.infer<typeof imports>,
  writeLists: boolean,
) {
  const {
    year,
    review_id,
    question_id = "life_areas_past",
    overwrite = false,
    data,
  } = input;
  const counts = { inserted: 0, updated: 0, skipped: 0, appended: 0 };
  const extras = Object.keys(data).filter((k) => k.endsWith("_extra"));
  if (extras.length) {
    if (!writeLists) throw new Failure(403, "Requires reviews:write for lists");
    const { rows } = await db.query(
      `select r.id,r.mode from reflections r
       join reflection_versions v using(user_id,id)
       where r.user_id=$1 and r.year=$2 and
         (r.id=$3 or ($3::text is null and r.period='year_end' and v.is_current))
       for update of r`,
      [uid, year, review_id],
    );
    if (rows.length !== 1)
      throw new Failure(400, "Choose one review for this year");
    const { id, mode } = rows[0];
    const answers: Record<string, string[]> = {};
    for (const key of extras) {
      const q = key.slice(0, -6);
      const spec = getQuestionsForMode(mode).find(
        (item) => item.id === q && item.type === "list",
      );
      if (!spec) throw new Failure(400, "List unavailable in this mode");
      const old = (
        await db.query(
          "select value from responses where user_id=$1 and reflection_id=$2 and question_id=$3 for update",
          [uid, id, q],
        )
      ).rows[0];
      const items: unknown =
        typeof old?.value === "string"
          ? old.value.split(/\r?\n/)
          : old
            ? old.value
            : [];
      if (!Array.isArray(items) || items.some((t) => typeof t !== "string"))
        throw new Failure(409, "Review the existing list first");
      const seen = new Set(items.map((s) => s.trim()));
      for (const item of data[key] as string[]) {
        if (seen.has(item)) {
          counts.skipped++;
          continue;
        }
        items.push(item);
        seen.add(item);
        counts.appended++;
        answers[q] = items;
      }
      if (items.length > spec.listCount!)
        throw new Failure(400, "List is full");
    }
    if (counts.appended) await journal(db, uid).write("save", { id, answers });
  }
  for (const [key, value] of Object.entries(data)) {
    if (extras.includes(key) || value === undefined) continue;
    const isQuestionContext = key.endsWith("_context");
    const targetQuestion = isQuestionContext
      ? key.slice(0, -"_context".length)
      : question_id;
    const targetArea = isQuestionContext ? undefined : key;
    counts[
      await putContext(
        db,
        uid,
        {
          year,
          question_id: targetQuestion,
          ...(targetArea === undefined ? {} : { area_id: targetArea }),
          context: value,
        },
        overwrite,
      )
    ]++;
  }
  return counts;
}
export const contextTools = [
  tool(
    "get_rating_context",
    "context:read",
    "List shared context by year, optionally question and life area. Non-rating questions have no area.",
    z.strictObject({
      year,
      question_id: question_id.optional(),
      area_id: area_id.optional(),
    }),
    async ({ db, user_id }, b) => ({
      contexts: await contexts(db, user_id, b),
    }),
  ),
  tool(
    "save_rating_context",
    "context:write",
    "Save context separately from a rating or non-rating answer.",
    contextWrite,
    async ({ db, user_id }, b) => ({
      status: await putContext(db, user_id, b),
    }),
  ),
  tool(
    "import_rating_context",
    "context:write",
    "Import an area map, non-rating question context, and optional list extras. Use <question_id>_context keys for non-rating questions. Set overwrite to replace context. Extras require reviews:write.",
    imports,
    ({ db, user_id, scopes }, b) =>
      importContexts(db, user_id, b, scopes.includes("reviews:write")),
  ),
];
