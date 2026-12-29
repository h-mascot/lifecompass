import type { PoolClient } from "pg";
import { z } from "zod";
import { Failure, journal } from "../database";
import { getQuestionsForMode, QUESTIONS } from "../questions";
import { LIFE_AREAS, MONTHS, type Question } from "../types";

export const mode = z.enum(["quick", "ok", "deep"]);
export const reviewFields = {
  year: z.int().min(1).max(9999),
  period: z.enum(["q1", "mid_year", "year_end"]),
  mode,
};
export const reviewId = z.string().min(1).max(256);

function fields(names: string[], schema: z.ZodType) {
  return z
    .strictObject(
      Object.fromEntries(names.map((name) => [name, schema.optional()])),
    )
    .refine((value) => Object.keys(value).length > 0)
    .meta({ minProperties: 1 });
}

export function answerType(question: Question) {
  switch (question.type) {
    case "word":
      return z.string().regex(/^\S+$/);
    case "text":
    case "textarea":
      return z.string();
    case "list":
      return z.array(z.string()).min(1).max(question.listCount!);
    case "rating":
      return fields(
        LIFE_AREAS.map((a) => a.id),
        z.int().min(1).max(10),
      );
    case "calendar":
      return fields(MONTHS, z.string());
  }
}

export const saveInput = z.strictObject({
  review_id: reviewId,
  answers: z
    .strictObject(
      Object.fromEntries(
        QUESTIONS.map((q) => [q.id, answerType(q).optional()]),
      ),
    )
    .refine((answers) => Object.keys(answers).length > 0)
    .meta({ minProperties: 1 }),
  overwrite: z.boolean().optional(),
});

export async function saveAnswers(
  db: PoolClient,
  user: string,
  { review_id: id, answers, overwrite }: z.infer<typeof saveInput>,
  targets: string[],
) {
  // Keep the mode stable through the journal's conditional upsert.
  const review = await db.query(
    "select mode from reflections where user_id=$1 and id=$2 for update",
    [user, id],
  );
  if (!review.rowCount) throw new Failure(404, "Review unavailable");
  const keys = Object.keys(answers);
  targets.push(id, ...keys);
  const allowed = getQuestionsForMode(review.rows[0].mode).map((q) => q.id);
  if (keys.some((key) => !allowed.includes(key)))
    throw new Failure(400, "Question unavailable in this review mode");
  await journal(db, user).write("save", { id, answers }, overwrite === true);
  return { review_id: id, saved: keys };
}
