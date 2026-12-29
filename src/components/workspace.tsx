import type { FormEvent, ReactNode } from "react";
import type { Journal } from "@/lib/journal";
import { journalAnswers, type Plan, type State } from "@/lib/plan";
export function localDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
export function fmt(
  date: string,
  options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
  },
) {
  return new Date(date + "T12:00:00").toLocaleDateString("en-GB", options);
}
export const fields = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<
    string,
    string
  >;
};
export type Workspace = {
  state: State;
  cite: (ids: string[]) => ReactNode;
  journal: Journal;
  go: (tab: string, year?: string) => void;
  busy: boolean;
  today: string;
  save: (
    kind: string,
    value: unknown,
    message: string,
    expected?: unknown,
  ) => Promise<boolean>;
};

export function citations(plan: Plan, journal: Journal) {
  const evidence = new Map<string, string>();
  for (const r of journal.coaching_records ?? [])
    evidence.set(
      "coach:" + r.id,
      [r.author, fmt(r.occurred_on), r.title, r.body, r.source].join(" · "),
    );
  for (const a of plan.aims)
    evidence.set(a.id, "Aim · " + a.title + (a.why ? " · " + a.why : ""));
  for (const g of plan.goals)
    evidence.set(
      g.id,
      [
        g.period,
        g.title,
        g.measure,
        g.targetPerWeek && g.targetPerWeek + " per week",
      ]
        .filter(Boolean)
        .join(" · "),
    );
  for (const d of plan.days)
    evidence.set(
      d.id,
      [fmt(d.date), d.did, d.note].filter(Boolean).join(" · "),
    );
  for (const p of plan.proposals)
    evidence.set(p.proposalId, "Proposal · " + p.text);
  for (const a of journalAnswers(journal, true))
    evidence.set(a.id, a.year + " · " + a.question + " · " + a.answer);
  for (const r of plan.reviews)
    evidence.set(
      "review:" + r.period,
      [r.period, r.reflection, r.next].join(" · "),
    );
  return function cite(ids: string[]) {
    return (
      <details className="evidence">
        <summary>View evidence ({ids.length})</summary>
        {ids.map((id) => (
          <p key={id}>{evidence.get(id) || "Source no longer available"}</p>
        ))}
      </details>
    );
  };
}
