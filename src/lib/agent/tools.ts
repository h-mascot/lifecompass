import { tool } from "./tool";
export type { Context } from "./tool";
import { z } from "zod";
import { Failure, journal } from "../database";
import type { Journal } from "../journal";
import { QUESTIONS, getQuestionsForMode } from "../questions";
import { appendCoaching, coachingInput, coachingRecords } from "./coaching";
import {
  mode,
  reviewFields,
  reviewId,
  saveAnswers,
  saveInput,
} from "./reviews";

import { planTools } from "./plan-tools";
import { contextTools, contexts } from "./context";
import { assessmentTools, assessments, performance } from "./assessments";
import { journalTools } from "./journal-tools";
import { readPlan } from "../planning";
const empty = z.strictObject({});
const registry = [
  ...planTools,
  ...contextTools,
  ...assessmentTools,
  ...journalTools,
  tool(
    "list_questions",
    "reviews:read",
    "List prompts and answer types, optionally by mode.",
    z.strictObject({ mode: mode.optional() }),
    async (_, { mode }) => ({
      questions: mode ? getQuestionsForMode(mode) : QUESTIONS,
    }),
  ),
  tool(
    "list_reviews",
    "reviews:read",
    "List review metadata, including earlier versions.",
    empty,
    async ({ db, user_id }) => {
      const data = await journal(db, user_id).read();
      return { reviews: data.reflections };
    },
  ),
  tool(
    "get_review",
    "reviews:read",
    "Read one review with its answers keyed by question ID.",
    z.strictObject({ review_id: reviewId }),
    async ({ db, user_id, targets }, { review_id }) => {
      const { reflections, responses } = (await journal(
        db,
        user_id,
      ).read()) as unknown as Journal;
      const review = reflections.find((r) => r.id === review_id);
      if (!review) throw new Failure(404, "Review unavailable");
      targets.push(review.id);
      const answers = Object.fromEntries(
        responses
          .filter((r) => r.reflection_id === review_id)
          .map((r) => [r.question_id, r.value]),
      );
      return { review: { ...review, answers } };
    },
  ),
  tool(
    "create_review",
    "reviews:write",
    "Start a review. Returns review_id.",
    z.strictObject(reviewFields),
    async ({ db, user_id, targets }, input) => {
      const { id } = await journal(db, user_id).write("reflections", input);
      targets.push(id);
      return { review_id: id };
    },
  ),
  tool(
    "save_answers",
    "reviews:write",
    "Save a nonempty set of answers for this mode. Different existing values require overwrite=true.",
    saveInput,
    ({ db, user_id, targets }, input) =>
      saveAnswers(db, user_id, input, targets),
  ),
  tool(
    "search_answers",
    "reviews:read",
    "Find answers by keyword and optional review filters.",
    z
      .strictObject(reviewFields)
      .partial()
      .extend({ q: z.string().regex(/\S/).max(500) }),
    async ({ db, user_id }, input) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(input))
        params.set(key, String(value));
      return { matches: await journal(db, user_id).search(params) };
    },
  ),
  tool(
    "export_journal",
    "reviews:read",
    "Export reviews and achievements. Includes coaching only with coaching:read.",
    empty,
    async ({ db, user_id, scopes }) => {
      const { schemaVersion, reflections, responses, achievements } =
        await journal(db, user_id).read();
      return {
        schemaVersion,
        reflections,
        responses,
        achievements,
        ...(scopes.includes("plan:read")
          ? {
              compass: { version: 2, plan: (await readPlan(db, user_id)).plan },
            }
          : {}),
        ...(scopes.includes("context:read")
          ? { rating_context: await contexts(db, user_id) }
          : {}),
        ...(scopes.includes("assessment:read")
          ? {
              assessments: await assessments(db, user_id),
              agent_reviews: await performance(db, user_id),
            }
          : {}),
        ...(scopes.includes("coaching:read")
          ? { coaching_records: await coachingRecords(db, user_id) }
          : {}),
      };
    },
  ),
  tool(
    "append_coaching_record",
    "coaching:append",
    "Append an immutable record. Reuse external_id for retries. Full record requires coaching:read.",
    coachingInput,
    async ({ db, user_id, agent, targets, scopes }, input) => {
      const record = await appendCoaching(db, user_id, agent, input);
      const { id, author, created_at } = record;
      targets.push(id);
      return {
        record: scopes.includes("coaching:read")
          ? record
          : { id, author, created_at },
      };
    },
  ),
  tool(
    "list_coaching_records",
    "coaching:read",
    "List coaching records, most recent first.",
    empty,
    async ({ db, user_id }) => ({
      records: await coachingRecords(db, user_id),
    }),
  ),
];

export const tools = new Map(registry.map((t) => [t.definition.name, t]));
export const definitions = registry.map((t) => t.definition);
