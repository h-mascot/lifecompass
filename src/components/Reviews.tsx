import { AgentPerformance } from "./AgentReview";
import { useState } from "react";
import { fields, fmt, type Workspace } from "./workspace";
import { rollup, type Day, type Plan, type Review } from "@/lib/plan";
import { quarter } from "@/lib/coach/signals.mjs";
import { Icon } from "./Frame";

type Visit = { day: (d: string) => void; review: (p: string) => void };
function Log({ d, plan, day }: { d: Day; plan: Plan; day: Visit["day"] }) {
  return (
    <button className="entry" onClick={() => day(d.date)}>
      <small>{fmt(d.date)}</small>
      <p>{d.did}</p>
      {d.note && <p className="muted">{d.note}</p>}
      <span className="muted">
        {d.goalIds
          .map((id) => plan.goals.find((g) => g.id === id)?.title)
          .join(" · ")}
      </span>
    </button>
  );
}
type ReviewDraft = {
  period: string;
  pending: boolean;
  setPending: (pending: boolean) => void;
};

function ReviewForm({
  period,
  current,
  pending,
  setPending,
  busy,
  save,
  revision,
}: ReviewDraft &
  Pick<Workspace, "busy" | "save"> & {
    current?: Review;
    revision: number;
  }) {
  const yearly = period.length === 4;
  const [confirmed, setConfirmed] = useState(false);
  return (
    <form
      onChange={(e) => {
        const values = new FormData(e.currentTarget);
        setConfirmed(false);
        setPending(
          values.get("reflection") !== (current?.reflection ?? "") ||
            values.get("next") !== (current?.next ?? ""),
        );
      }}
      onSubmit={async (e) => {
        setConfirmed(await save("review", { period, ...fields(e) }, ""));
      }}
    >
      <fieldset disabled={busy}>
        <label>
          Where did your time match your priorities?
          <textarea
            key={"reflection-" + revision}
            name="reflection"
            maxLength={2400}
            rows={4}
            required
            defaultValue={current?.reflection}
            placeholder="Point to a day that tells the story."
          />
        </label>
        <label>
          What will you own next {yearly ? "year" : "quarter"}?
          <textarea
            key={"next-" + revision}
            name="next"
            maxLength={1000}
            rows={2}
            required
            defaultValue={current?.next}
            placeholder="One change you can keep."
          />
        </label>
        <div className="between reviewActions">
          <span role="status" className={pending ? "draftStatus" : "muted"}>
            {pending
              ? "Unsaved changes"
              : confirmed
                ? "Review saved to history"
                : current
                  ? "Saved · editable"
                  : ""}
          </span>
          <button className="primary">
            {current ? "Update" : "Save"} {yearly ? "yearly" : "quarterly"}{" "}
            review
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function Reviews({
  state: { plan, revision },
  period,
  pending,
  setPending,
  setPeriod,
  day,
  today,
  journal,
  busy,
  save,
  go,
}: Workspace &
  ReviewDraft &
  Pick<Visit, "day"> & { setPeriod: (p: string) => void }) {
  const yearly = period.length === 4;
  const year = period.slice(0, 4);
  const years = Array.from(
    new Set([
      year,
      String(Number(today.slice(0, 4)) - 1),
      today.slice(0, 4),
      ...plan.days.map((d) => d.date.slice(0, 4)),
      ...plan.goals.map((g) => g.period.slice(0, 4)),
      ...plan.reviews.map((r) => r.period.slice(0, 4)),
      ...journal.reflections.map((r) => String(r.year)),
    ]),
  )
    .sort()
    .reverse();
  const current = plan.reviews.find((r) => r.period === period);
  const quarters = yearly
    ? plan.reviews.filter((r) => r.period.startsWith(year + "-"))
    : [];
  const { goals, days } = rollup(plan, period);
  const logged = days.filter((d) => d.goalIds.length);
  const prior = plan.reviews
    .filter((r) => r.period.length === period.length && r.period < period)
    .sort((a, b) => b.period.localeCompare(a.period))[0];
  return (
    <>
      <div className="heading">
        <div>
          <small>Look back, choose again</small>
          <h1>Reviews</h1>
        </div>
        <select
          aria-label="Review year"
          value={year}
          onChange={(e) => setPeriod(e.target.value + period.slice(4))}
        >
          {years.map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
      </div>
      <div className="segments">
        {["Q1", "Q2", "Q3", "Q4", "Year"].map((v) => {
          const p = v === "Year" ? year : year + "-" + v;
          return (
            <button
              aria-pressed={period === p}
              key={v}
              onClick={() => setPeriod(p)}
            >
              {v}
            </button>
          );
        })}
      </div>
      <div className="spread">
        <div>
          <section className="panel">
            <small>{period.replace("-", " · ")}</small>
            <h2>{yearly ? "Yearly" : "Quarterly"} review</h2>
            <p>
              {days.length} {days.length === 1 ? "day" : "days"} logged ·{" "}
              {logged.length} linked to goals
            </p>
            {goals.map((g) => (
              <div key={g.id} className="rule">
                <small>
                  {g.period} · {g.count} linked {g.count === 1 ? "day" : "days"}
                </small>
                <p>
                  <strong>{g.title}</strong>
                </p>
                <p className="muted">
                  {[
                    plan.aims.find((a) => a.id === g.aimId)?.title,
                    g.measure,
                    g.targetPerWeek && g.targetPerWeek + " per week",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            ))}
            {!days.length && (
              <button className="text" onClick={() => go("Today")}>
                Log a day <Icon name="Arrow" />
              </button>
            )}
            {quarters.map((r) => (
              <div className="rule" key={r.period}>
                <small>{r.period} review</small>
                <p>{r.reflection}</p>
                <strong>{r.next}</strong>
              </div>
            ))}
            {prior && (
              <div className="leaf">
                <small>You chose in {prior.period}</small>
                <p>{prior.next}</p>
              </div>
            )}
            <ReviewForm
              key={period}
              {...{
                period,
                current,
                pending,
                setPending,
                busy,
                save,
                revision,
              }}
            />
          </section>
          {yearly && (
            <button onClick={() => go("Timeline")}>
              Open full yearly journal <Icon name="Arrow" />
            </button>
          )}
        </div>
        <section className="panel">
          <h2>Daily evidence</h2>
          {days.length ? (
            [...days]
              .reverse()
              .map((d) => <Log key={d.id} {...{ d, plan, day }} />)
          ) : (
            <p className="muted">
              No reviews for this period yet. Choose another period or start
              with today.
            </p>
          )}
        </section>
      </div>
      {yearly && <AgentPerformance year={Number(year)} key={year} />}
    </>
  );
}

export function History({
  cite,
  state: { plan },
  day,
  review,
  go,
  today,
  historyDays,
}: Workspace & Visit & { historyDays: boolean }) {
  const [filter, pick] = useState(historyDays ? "Days" : "All");
  const items = [
    ...plan.days.map((d) => ({
      tab: "Days",
      id: d.id,
      date: d.date,
      node: <Log {...{ d, plan, day }} />,
    })),
    ...plan.reviews.map((r) => ({
      tab: "Reviews",
      id: r.period,
      date: new Date(
        Date.UTC(
          +r.period.slice(0, 4),
          r.period.length === 4 ? 12 : 3 * Number(r.period.at(-1)),
          0,
        ),
      )
        .toISOString()
        .slice(0, 10),
      node: (
        <button className="entry" onClick={() => review(r.period)}>
          <small>{r.period} review</small>
          <p>{r.reflection}</p>
          <strong>{r.next}</strong>
        </button>
      ),
    })),
    ...plan.proposals.map((p) => ({
      tab: "Checks",
      id: p.proposalId,
      date: p.date,
      node: (
        <div className="entry">
          <small>
            {fmt(p.date)} · {p.verdict}
          </small>
          <p>
            <strong>{p.text}</strong>
          </p>
          {p.reason}
          {cite(p.evidence)}
        </div>
      ),
    })),
    ...plan.decisions.map((d) => ({
      tab: "Actions",
      id: d.nextStep,
      date: d.date,
      node: (
        <div className="entry">
          <small>
            {fmt(d.date)} · {d.status}
          </small>
          <p>{d.text}</p>
          <strong>{d.nextStep}</strong>
          {cite(d.evidence)}
        </div>
      ),
    })),
  ]
    .sort((a, b) => b.date.localeCompare(a.date))
    .filter((i) => filter === "All" || filter === i.tab);
  return (
    <>
      <div className="heading">
        <div>
          <small>Daily entries & decisions</small>
          <h1>History</h1>
        </div>
        <button onClick={() => go("Timeline")}>
          Yearly journal <Icon name="Arrow" />
        </button>
      </div>
      <div className="segments">
        {["All", "Days", "Reviews", "Checks", "Actions"].map((t) => (
          <button key={t} aria-pressed={filter === t} onClick={() => pick(t)}>
            {t}
          </button>
        ))}
      </div>
      <section className="panel">
        {items.length ? (
          items.map((i) => <div key={i.tab + i.id}>{i.node}</div>)
        ) : (
          <>
            <h2>Nothing recorded here yet</h2>
            <p>
              Start with one sentence about today or look back at this quarter.
            </p>
            <div className="row">
              <button className="primary" onClick={() => go("Today")}>
                Log a day
              </button>
              <button onClick={() => review(quarter(today))}>
                Review this quarter
              </button>
            </div>
          </>
        )}
      </section>
      <div className="row">
        <a href="/api/export" download>
          Export JSON
        </a>
        <a href="/api/export?format=md" download>
          Export Markdown
        </a>
      </div>
    </>
  );
}
