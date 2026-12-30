import { z } from "zod";
import { ModelCall, tool, type Context } from "./tool";
import { Failure } from "../database";
import {
  requireCoach,
  readPlan,
  changePlan,
  proposed,
  checkRevision,
} from "../planning";
import { type Analysis, areas, historyOf, rollup } from "../plan";
import { evaluate } from "../coach/model.mjs";
import { journal } from "../database";
import { coachingRecords } from "./coaching";
import type { Journal } from "../journal";
import { limit } from "../auth";
import type { PoolClient } from "pg";

const revision = z.int().nonnegative();
const text = z.string();
const day = z.iso.date();
const optionalId = text.optional();
const period = text.regex(/^\d{4}(-Q[1-4])?$/);
const aim = z.strictObject({
  id: optionalId,
  title: text,
  why: text,
  area: z.enum(areas),
  horizon: day,
});
const goal = z.strictObject({
  id: optionalId,
  title: text,
  measure: text,
  level: z.enum(["year", "quarter"]),
  period,
  aimId: text,
  parentId: text.nullable(),
  targetPerWeek: z.int().min(1).max(7).nullable(),
});
const daily = z.strictObject({
  date: day,
  did: text,
  note: text,
  goalIds: z.array(text),
  energy: z.int().min(1).max(5).nullable(),
});
const review = z.strictObject({ period, reflection: text, next: text });
const decision = z.strictObject({
  date: day,
  status: z.enum(["accepted", "dismissed", "done"]),
  text,
  nextStep: text,
  evidence: z.array(text).min(1),
});
const analysisInput = { revision, today: day };

export async function coachInput(
  db: PoolClient,
  uid: string,
  rev: number | null,
  today: string,
) {
  const state = await readPlan(db, uid);
  if (rev !== null) checkRevision(state, rev);
  requireCoach(state);
  const data = await journal(db, uid).read();
  data.coaching_records = await coachingRecords(db, uid);
  return {
    state,
    history: historyOf(state.plan, data as unknown as Journal, today),
  };
}
export function requireResult(analysis: Analysis) {
  if (analysis.mode === "limit") {
    const reset = analysis.resetAt
      ? new Date(analysis.resetAt).toISOString().slice(0, 16).replace("T", " ")
      : "the next month";
    throw new Failure(
      429,
      "Monthly coaching limit reached. Resets " + reset + " UTC.",
    );
  }
  if (analysis.mode !== "model")
    throw new Failure(503, "Coach unavailable. Try again later.");
  return analysis;
}
async function analyze(
  { db, user_id: uid, targets, scopes }: Context,
  input: { today: string; revision: number; proposal?: string },
  view: "drift" | "recommendations" | "alignment",
) {
  const { state, history } = await coachInput(
    db,
    uid,
    input.revision,
    input.today,
  );
  const proposal =
    input.proposal === undefined ? null : proposed(input.proposal);
  return new ModelCall(async () => {
    await limit("coach:" + uid, 40);
    const analysis = await evaluate(
      { ...history, proposals: proposal ? [proposal] : [] },
      { uid, optIn: state.optIn },
    );
    return async (db) => {
      const current = await readPlan(db, uid, true);
      checkRevision(current, input.revision);
      requireCoach(current);
      const { mode, result } = requireResult(analysis);
      if (!proposal) {
        if (view === "recommendations")
          return { mode, recommendations: result.recommendations };
        return {
          mode,
          drift: result.drift,
          ...(scopes.includes("recommendations:read")
            ? { recommendations: result.recommendations }
            : {}),
        };
      }
      const checked = {
        ...result.alignment[0],
        date: input.today,
        text: proposal.text,
      };
      const next = await changePlan(
        db,
        uid,
        { revision: input.revision, kind: "proposal" },
        checked,
      );
      targets.push(proposal.id);
      return { mode, revision: next.revision, alignment: checked };
    };
  });
}

type Change = Parameters<typeof changePlan>[2];
async function write({ db, user_id, targets }: Context, change: Change) {
  const { revision, plan } = await changePlan(db, user_id, change);
  const key = change.kind;
  if (key === "aim" || key === "goal")
    targets.push(
      change.value.id || (key === "aim" ? plan.aims : plan.goals).at(-1)!.id,
    );
  if (key === "day")
    targets.push(plan.days.find((d) => d.date === change.value.date)!.id);
  if (key === "review") targets.push(change.value.period);
  return { revision, id: targets[0] };
}
const evidenceScopes = ["plan:read", "reviews:read", "coaching:read"] as const;
export const planTools = [
  tool(
    "get_plan",
    "plan:read",
    "Read plan, revision, days, period reviews, decisions and commitment history.",
    z.strictObject({}),
    async ({ db, user_id }) => readPlan(db, user_id),
  ),
  tool(
    "set_purpose",
    "plan:write",
    "Set purpose at the current revision.",
    z.strictObject({ revision, value: text }),
    (c, b) => write(c, { kind: "purpose", ...b }),
  ),
  tool(
    "save_aim",
    "plan:write",
    "Add a long-term aim or edit by ID.",
    z.strictObject({ revision, value: aim }),
    (c, b) =>
      write(c, {
        kind: "aim",
        ...b,
        value: { ...b.value, id: b.value.id ?? "" },
      }),
  ),
  tool(
    "save_goal",
    "plan:write",
    "Add or edit an annual or quarterly goal.",
    z.strictObject({ revision, value: goal }),
    (c, b) =>
      write(c, {
        kind: "goal",
        ...b,
        value: { ...b.value, id: b.value.id ?? "" },
      }),
  ),
  tool(
    "save_daily_review",
    "daily:write",
    "Log one day or update by date.",
    z.strictObject({ revision, value: daily }),
    (c, b) => write(c, { kind: "day", ...b, value: { ...b.value, id: "" } }),
  ),
  tool(
    "save_period_review",
    "periods:write",
    "Save a quarterly or yearly reflection and next step.",
    z.strictObject({ revision, value: review }),
    (c, b) => write(c, { kind: "review", ...b }),
  ),
  tool(
    "get_period_review",
    "plan:read",
    "Read a quarter or year with daily evidence, goals and linked counts.",
    z.strictObject({ period }),
    async ({ db, user_id }, { period }) => {
      const { plan, revision } = await readPlan(db, user_id);
      return {
        revision,
        ...rollup(plan, period),
        reviews: plan.reviews.filter((r) => r.period.startsWith(period)),
      };
    },
  ),
  tool(
    "check_alignment",
    ["alignment:check", ...evidenceScopes],
    "Evaluate and save a commitment against your priorities.",
    z.strictObject({ ...analysisInput, proposal: text }),
    (c, b) => analyze(c, b, "alignment"),
  ),
  tool(
    "check_drift",
    ["drift:read", ...evidenceScopes],
    "Check recent activity against aims and goals.",
    z.strictObject(analysisInput),
    (c, b) => analyze(c, b, "drift"),
  ),
  tool(
    "get_recommendations",
    ["recommendations:read", ...evidenceScopes],
    "Get cited steps.",
    z.strictObject(analysisInput),
    (c, b) => analyze(c, b, "recommendations"),
  ),
  tool(
    "save_recommendation",
    "recommendations:write",
    "Accept, dismiss or complete a cited step.",
    z.strictObject({ revision, value: decision }),
    (c, b) => write(c, { kind: "decision", ...b }),
  ),
];
