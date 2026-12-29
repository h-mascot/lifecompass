import { display, type Journal } from "./journal";
import { QUESTIONS } from "./questions";
import { quarter, credits } from "./coach/signals.mjs";

export const areas = [
  "work",
  "health",
  "family",
  "craft",
  "money",
  "community",
  "other",
] as const;
export type Aim = {
  id: string;
  title: string;
  why: string;
  horizon: string;
  area: string;
};
export type Goal = {
  id: string;
  title: string;
  level: "year" | "quarter";
  period: string;
  measure: string;
  targetPerWeek: number | null;
  aimId: string;
  parentId: string | null;
};
export type Day = {
  id: string;
  date: string;
  did: string;
  goalIds: string[];
  note: string;
  energy: number | null;
};
export type Review = { period: string; reflection: string; next: string };
export type Advice = { text: string; nextStep: string; evidence: string[] };
export type Decision = Advice & {
  date: string;
  status: "accepted" | "dismissed" | "done";
};
export type Alignment = {
  proposalId: string;
  verdict: string;
  reason: string;
  evidence: string[];
};
export type Proposal = Alignment & { text: string; date: string };
export type Plan = {
  purpose: string;
  aims: Aim[];
  goals: Goal[];
  days: Day[];
  reviews: Review[];
  proposals: Proposal[];
  decisions: Decision[];
};
export type State = {
  revision: number;
  optIn: boolean;
  configured: boolean;
  plan: Plan;
};
export type Findings = {
  drift: {
    targetId: string;
    kind: string;
    since: string;
    summary: string;
    evidence: string[];
  }[];
  alignment: Alignment[];
  recommendations: Advice[];
};
export type Analysis = {
  mode: "model" | "local" | "fallback";
  result: Findings;
};
export const emptyPlan = (): Plan => ({
  purpose: "",
  aims: [],
  goals: [],
  days: [],
  reviews: [],
  proposals: [],
  decisions: [],
});

export function journalAnswers(journal: Journal, includePrevious = false) {
  const prior = new Set(journal.reflections.map((r) => r.upgraded_from));
  const latest = new Map(
    journal.reflections
      .filter((r) => includePrevious || !prior.has(r.id))
      .map((r) => [r.id, r]),
  );
  return journal.responses
    .flatMap((a) => {
      const r = latest.get(a.reflection_id);
      const answer = display(a.value).trim();
      if (!r || !answer) return [];
      const key = a.question_id;
      return [
        {
          id: "r:" + encodeURIComponent(r.id) + ":" + encodeURIComponent(key),
          year: r.year,
          key,
          question: QUESTIONS.find((q) => q.id === key)?.title || key,
          answer,
        },
      ];
    })
    .sort((a, b) => a.year - b.year);
}
export function historyOf(plan: Plan, journal: Journal, today: string) {
  const { aims, goals, days, purpose } = plan;
  const answers = journalAnswers(journal);
  const reviews = plan.reviews.map((r) => ({
    id: "review:" + r.period,
    year: Number(r.period.slice(0, 4)),
    question: r.period + " review",
    answer: r.reflection + "\n" + r.next,
  }));
  return {
    aims,
    goals,
    days,
    purpose,
    today,
    v1Answers: [
      ...answers,
      ...reviews,
      ...(journal.coaching_records ?? [])
        .slice(0, 6)
        .reverse()
        .map((r) => ({
          id: "coach:" + r.id,
          year: Number(r.occurred_on.slice(0, 4)),
          question: r.kind + " by " + r.author,
          answer: [r.occurred_on, r.title, r.body, r.source].join(" · "),
        })),
    ],
    proposals: [],
  };
}
export function rollup(plan: Plan, period: string) {
  const days = plan.days.filter((d) =>
    period.length === 4
      ? d.date.startsWith(period)
      : quarter(d.date) === period,
  );
  const goals = plan.goals.filter((g) =>
    period.length === 4
      ? g.period.startsWith(period)
      : [period.slice(0, 4), period].includes(g.period),
  );
  const linked = days.map((d) => credits(plan.goals, d));
  return {
    days,
    goals: goals.map((g) => ({
      ...g,
      count: linked.filter((set) => set.has(g.id)).length,
    })),
  };
}
