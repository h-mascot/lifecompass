import type { PoolClient } from "pg";
import { coachingRecords } from "./agent/coaching";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import {
  Failure,
  journal,
  isMap,
  mergeFields,
  draftConflict,
} from "./database";
import type { Journal } from "./journal";
import {
  journalAnswers,
  emptyPlan,
  areas,
  type Plan,
  type State,
  type Proposal,
} from "./plan";
import { active } from "./coach/calendar.mjs";
import { configuredFor } from "./coach/model.mjs";

function requireValid(ok: unknown, msg = "Check the plan fields"): asserts ok {
  if (!ok) throw new Failure(400, msg);
}
export function date(value: string, field = "date") {
  requireValid(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value,
    "Choose a valid " + field,
  );
  return value;
}
function str(s: string, field: string, max = 500, required = true) {
  requireValid(
    typeof s === "string" &&
      s.length <= max &&
      (!required || s.trim()) &&
      !s.includes("\0"),
    field +
      (required && typeof s === "string" && !s.trim()
        ? " is required"
        : " must be valid text up to " + max + " characters"),
  );
  return s.trim();
}
function id(s: string) {
  requireValid(typeof s === "string" && /^[a-zA-Z0-9:_-]{1,80}$/.test(s));
  return s;
}
function period(s: string, kind?: string) {
  requireValid(
    typeof s === "string" &&
      /^\d{4}(-Q[1-4])?$/.test(s) &&
      (!kind || kind === (s.length === 4 ? "year" : "quarter")),
    "Choose the year and quarter",
  );
  return s;
}
function evidence(ids: string[]) {
  requireValid(Array.isArray(ids) && ids.length && ids.length <= 50);
  return ids.map((e) => str(e, "Evidence", 1024));
}
function unique<T>(rows: T[], key: (x: T) => string) {
  requireValid(
    new Set(rows.map(key)).size === rows.length,
    "Duplicate plan entry",
  );
  return rows;
}
// Rebuild from allowed properties on every write, including restores. No account
// identifiers, network configuration or permission fields are part of a plan.
function clean(p: Plan, importing = false): Plan {
  requireValid(
    p &&
      [p.aims, p.goals, p.days, p.reviews, p.proposals, p.decisions].every(
        Array.isArray,
      ),
  );
  const aims = p.aims.map((a) => {
    requireValid(
      areas.some((area) => area === a.area),
      "Choose a life area",
    );
    return {
      id: id(a.id),
      title: str(a.title, "Aim", 200),
      why: str(a.why, "Why does this matter?", 500, false),
      area: a.area,
      horizon: date(a.horizon, "horizon"),
    };
  });
  const goals = p.goals.map((g) => {
    requireValid(g.level === "quarter" || g.level === "year");
    requireValid(
      aims.some((a) => a.id === g.aimId),
      "Choose a long-term aim",
    );
    const n = g.targetPerWeek;
    requireValid(
      n === null || (Number.isInteger(n) && n >= 1 && n <= 7),
      "Choose 1 to 7 sessions per week",
    );
    return {
      id: id(g.id),
      title: str(g.title, "Goal title", 200),
      level: g.level,
      period: period(g.period, g.level),
      measure: str(g.measure, "Progress measure", 500, false),
      aimId: g.aimId,
      parentId: g.parentId === null ? null : id(g.parentId),
      targetPerWeek: n,
    };
  });
  for (const g of goals) {
    requireValid(
      g.level === "year"
        ? g.parentId === null
        : goals.some(
            (y) =>
              y.id === g.parentId &&
              y.level === "year" &&
              y.aimId === g.aimId &&
              y.period === g.period.slice(0, 4),
          ),
      "Link the quarter to a yearly goal under the same aim and year",
    );
  }
  const days = p.days
    .map((d) => {
      const energy = d.energy;
      requireValid(
        energy === null ||
          (Number.isInteger(energy) && energy >= 1 && energy <= 5),
      );
      requireValid(
        Array.isArray(d.goalIds) &&
          d.goalIds.every((key) =>
            goals.some((g) => key === g.id && active(g, d.date)),
          ),
        "Pick a goal in the same period as this day",
      );
      return {
        id: id(d.id),
        date: date(d.date),
        did: str(d.did, "What did you do?", 1000),
        note: str(d.note, "What got in the way?", 500, false),
        goalIds: [...new Set(d.goalIds)],
        energy,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  unique(days, (d) => d.date);
  const reviews = unique(
    p.reviews.map((r) => ({
      period: period(r.period),
      reflection: str(r.reflection, "Review reflection", 2400),
      next: str(r.next, "Next commitment", 1000),
    })),
    (r) => r.period,
  );
  const decisions = p.decisions.map((d) => {
    requireValid(["accepted", "dismissed", "done"].includes(d.status));
    return {
      date: date(d.date),
      status: d.status,
      ...(d.recorded === true && !importing ? { recorded: true as const } : {}),
      text: str(d.text, "Recommendation", 700, false),
      nextStep: str(d.nextStep, "Next step", 700),
      evidence: evidence(d.evidence),
    };
  });
  const proposals = p.proposals.map((a) => {
    requireValid(
      ["misaligned", "aligned", "mixed", "unclear"].includes(a.verdict),
    );
    return {
      date: date(a.date),
      text: str(a.text, "Commitment"),
      proposalId: id(a.proposalId),
      ...(a.model === true && !importing ? { model: true as const } : {}),
      verdict: a.verdict,
      reason: str(a.reason, "Alignment reason", 700, a.verdict !== "unclear"),
      evidence:
        a.verdict === "unclear" &&
        Array.isArray(a.evidence) &&
        !a.evidence.length
          ? []
          : evidence(a.evidence),
    };
  });
  unique(
    [
      ...aims,
      ...goals,
      ...days,
      ...proposals.map((a) => ({ id: a.proposalId })),
    ],
    (x) => x.id,
  );
  const plan = {
    purpose: str(p.purpose, "Purpose", 1000, false),
    aims,
    goals,
    days,
    reviews,
    proposals,
    decisions,
  };
  requireValid(
    Buffer.byteLength(JSON.stringify(plan)) <= 3500000,
    "This plan is full. Export your journal.",
  );
  return plan;
}
// Old plans mixed rule and model output without provenance. Keep the
// underlying owner data intact. Only project it at the read/write boundary.
function commitment(p: Proposal): Proposal {
  return p.model === true
    ? p
    : { ...p, verdict: "unclear", reason: "", evidence: [] };
}
function action(d: Plan["decisions"][number]) {
  const { recorded, ...fields } = d;
  return recorded ? fields : { ...fields, text: "" };
}
function visible(state: State): State {
  const { plan } = state;
  return {
    ...state,
    optIn: state.configured && state.optIn,
    plan: visiblePlan(plan),
  };
}
function visiblePlan(plan: Plan): Plan {
  return {
    ...plan,
    proposals: plan.proposals.map(commitment),
    decisions: plan.decisions
      .filter((d) => d.recorded || d.status !== "dismissed")
      .map(action),
  };
}
export function visibleHistory(row: {
  kind: string;
  previous_value: unknown;
  item_key: unknown;
}) {
  if (row.kind === "compass_plans") {
    const prior = row.previous_value as { plan: Plan };
    return {
      ...row,
      previous_value: {
        ...prior,
        plan: visiblePlan({ ...emptyPlan(), ...prior.plan }),
      },
    };
  }
  if (row.kind === "proposals")
    return {
      ...row,
      previous_value: commitment(row.previous_value as Proposal),
    };
  if (row.kind === "decisions") {
    const d = row.previous_value as Plan["decisions"][number];
    if (!d.recorded && d.status === "dismissed")
      return {
        ...row,
        item_key: {},
        previous_value: { status: d.status, date: d.date },
      };
    return { ...row, previous_value: action(d) };
  }
  return row;
}
export function requireCoach(state: State) {
  if (!state.configured || !state.optIn)
    throw new Failure(
      403,
      "Model coaching is off." +
        (state.configured ? " Enable it in Coach first." : ""),
    );
}
export async function readPlan(db: PoolClient, uid: string, lock = false) {
  return visible(await loadPlan(db, uid, lock));
}
async function loadPlan(
  db: PoolClient,
  uid: string,
  lock = false,
): Promise<State> {
  if (lock)
    await db.query(
      "insert into compass_plans(user_id) values($1) on conflict(user_id) do nothing",
      [uid],
    );
  const row = (
    await db.query(
      "select revision, model_opt_in, plan from compass_plans where user_id=$1" +
        (lock ? " for update" : ""),
      [uid],
    )
  ).rows[0];
  return {
    revision: Number(row?.revision || 0),
    configured: configuredFor(uid),
    optIn: row?.model_opt_in ?? false,
    plan: { ...emptyPlan(), ...row?.plan },
  };
}
async function store(db: PoolClient, uid: string, state: State) {
  state.plan = clean(state.plan);
  await db.query(
    "update compass_plans set plan=$2,model_opt_in=$3,revision=revision+1 where user_id=$1",
    [uid, state.plan, state.optIn],
  );
  state.revision++;
  return visible(state);
}
function put<T>(list: T[], item: T, key: (item: T) => string) {
  const i = list.findIndex((t) => key(t) === key(item));
  if (i === -1) list.push(item);
  else list[i] = item;
}
export async function restorePlan(db: PoolClient, uid: string, input: Plan) {
  const incoming = clean(input, true);
  const state = await loadPlan(db, uid, true);
  const p = state.plan;
  if (incoming.purpose) p.purpose = incoming.purpose;
  for (const a of incoming.aims) put(p.aims, a, (x) => x.id);
  for (const g of incoming.goals) put(p.goals, g, (x) => x.id);
  for (const d of incoming.days) put(p.days, d, (x) => x.date);
  for (const r of incoming.reviews) put(p.reviews, r, (x) => x.period);
  // Import cannot assert provenance. Replaying an unchanged export must
  // also leave both trusted results and redacted originals untouched.
  for (const d of incoming.decisions) {
    const prior = p.decisions.find((x) => x.nextStep === d.nextStep);
    if (!prior || !isDeepStrictEqual(action(prior), d))
      put(p.decisions, d, (x) => x.nextStep);
  }
  for (const a of incoming.proposals) {
    const prior = p.proposals.find((x) => x.proposalId === a.proposalId);
    if (prior) {
      const original = commitment(prior);
      if (
        isDeepStrictEqual(original, {
          ...a,
          ...(original.model && { model: true }),
        })
      )
        continue;
    }
    put(p.proposals, a, (x) => x.proposalId);
  }
  return store(db, uid, state);
}
export function checkRevision(state: State, rev: unknown) {
  if (rev !== state.revision)
    throw new Failure(
      409,
      "Your plan has changed. Compare with the latest version before saving.",
    );
}
// A browser form supplies the original record, never a plan revision.
// The revision protocol remains for MCP and older clients without a baseline.
type Change = ({ revision: number } | { expected: unknown }) &
  (
    | { kind: "proposal" }
    | { kind: "purpose"; value: string }
    | { kind: "consent"; value: boolean }
    | { kind: "aim"; value: Plan["aims"][number] }
    | { kind: "goal"; value: Plan["goals"][number] }
    | { kind: "day"; value: Plan["days"][number] }
    | { kind: "review"; value: Plan["reviews"][number] }
    | { kind: "decision"; value: Plan["decisions"][number] }
  );
function mergeItem<T extends Record<string, unknown>>(
  change: Change,
  item: T,
  saved: T | undefined,
) {
  if (!("expected" in change)) return item;
  const base = change.expected;
  if (!saved && base === null) return item;
  requireValid(
    saved && isMap(base) && isMap(item),
    "Missing original plan fields",
  );
  // IDs identify the record. They are never a user-editable field.
  const proposed = { ...item };
  const original = { ...base };
  delete proposed.id;
  delete original.id;
  for (const key of Object.keys(saved)) {
    if (key !== "id")
      requireValid(
        Object.hasOwn(original, key) && Object.hasOwn(proposed, key),
        "Missing plan field " + key,
      );
  }
  // The quarter picker edits Q1..Q4. The year and aim come from the
  // linked yearly goal, so changing parent and quarter are independent.
  if (change.kind === "goal" && saved.level === "quarter") {
    const quarter = (row: Record<string, unknown>) => {
      const { period, ...fields } = row;
      return { ...fields, period: String(period).slice(5) };
    };
    const merged = mergeFields(
      quarter(original),
      quarter(proposed),
      quarter(saved),
    );
    const linked = merged.parentId === saved.parentId ? saved : proposed;
    return {
      ...saved,
      ...merged,
      period: String(linked.period).slice(0, 5) + merged.period,
    };
  }
  return mergeFields(original, proposed, saved) as T;
}

export async function changePlan(
  db: PoolClient,
  uid: string,
  b: Change,
  proposal?: Proposal,
) {
  const state = await loadPlan(db, uid, true);
  if (proposal) requireCoach(state);
  if (!("expected" in b)) checkRevision(state, b.revision);
  else
    requireValid(
      ["purpose", "aim", "goal", "day", "review", "proposal"].includes(b.kind),
      "Invalid draft type",
    );
  const p = state.plan;
  if (proposal) {
    p.proposals.push({ ...proposal, model: true });
  } else
    switch (b.kind) {
      case "purpose":
        if ("expected" in b) {
          requireValid(
            typeof b.expected === "string",
            "Missing original purpose",
          );
          if (b.value === b.expected) break;
          if (p.purpose !== b.expected && p.purpose !== b.value)
            throw draftConflict();
        }
        p.purpose = b.value;
        break;
      case "consent":
        requireValid(
          typeof b.value === "boolean" && (!b.value || state.configured),
          "Model coaching is unavailable",
        );
        state.optIn = b.value;
        break;
      case "aim":
      case "goal": {
        const items = b.kind === "aim" ? p.aims : p.goals;
        const item = b.value;
        if (item.id && !items.some((x) => x.id === item.id))
          throw new Failure(404, "Plan item unavailable");
        const key = item.id || randomUUID();
        if (b.kind === "aim") {
          const aim = mergeItem(
            b,
            b.value,
            p.aims.find((a) => a.id === key),
          );
          put(p.aims, { ...aim, id: key }, (x) => x.id);
        } else {
          const goal = mergeItem(
            b,
            b.value,
            p.goals.find((g) => g.id === key),
          );
          put(p.goals, { ...goal, id: key }, (x) => x.id);
        }
        break;
      }
      case "day": {
        const saved = p.days.find((x) => x.date === b.value.date);
        const d = mergeItem(
          b,
          b.value,
          saved
            ? { ...saved, goalIds: [...saved.goalIds].sort() }
            : {
                date: b.value.date,
                id: "",
                did: "",
                note: "",
                goalIds: [],
                energy: null,
              },
        );
        put(p.days, { ...d, id: saved?.id || randomUUID() }, (x) => x.date);
        break;
      }
      case "review": {
        const period = b.value.period;
        const saved = p.reviews.find((r) => r.period === period);
        const review = mergeItem(
          b,
          b.value,
          saved ?? { period, reflection: "", next: "" },
        );
        put(p.reviews, review, (x) => x.period);
        break;
      }
      case "decision": {
        const ids = evidence(b.value.evidence);
        const known = new Set([
          ...p.aims.map((a) => a.id),
          ...p.goals.map((g) => g.id),
          ...p.days.map((d) => d.id),
          ...p.reviews.map((r) => "review:" + r.period),
          ...p.proposals.map((a) => a.proposalId),
        ]);
        if (ids.some((key) => key.startsWith("r:"))) {
          const data = await journal(db, uid).read();
          for (const a of journalAnswers(data as unknown as Journal, true))
            known.add(a.id);
        }
        if (ids.some((id) => id.startsWith("coach:"))) {
          for (const r of await coachingRecords(db, uid))
            known.add("coach:" + r.id);
        }
        requireValid(
          ids.every((key) => known.has(key)),
          "Evidence is not in this journal",
        );
        put(p.decisions, { ...b.value, recorded: true }, (x) => x.nextStep);
        break;
      }
      default:
        throw new Failure(400, "Unknown plan change");
    }
  return store(db, uid, state);
}
export function proposed(text: unknown) {
  return { id: randomUUID(), text: str(text as string, "Commitment") };
}
