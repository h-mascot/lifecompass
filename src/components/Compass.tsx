"use client";
import { useState, useEffect, useMemo } from "react";
import { api, EditConflict } from "@/lib/client";
import {
  historyOf,
  journalAnswers,
  type Analysis,
  type Findings,
  type State,
} from "@/lib/plan";
import {
  offset,
  quarter,
  active,
  signals,
  credits,
} from "@/lib/coach/signals.mjs";
import { useDraft, useDrafts, DraftStatus, DraftConflicts } from "./Drafts";
import { Icon } from "./Frame";
import PlanEditor from "./PlanEditor";
import { Reviews, History } from "./Reviews";
import Coach from "./Coach";

import { citations, fmt, localDate, type Workspace } from "./workspace";
type Props = Omit<Workspace, "today" | "save" | "cite"> & {
  tab: string;
  historyDays: boolean;
  setState: (state: State) => void;
  lock: (busy: boolean) => void;
  say: (msg: string) => void;
};

export default function Compass({
  state,
  setState,
  tab,
  historyDays,
  go,
  journal,
  busy,
  lock,
  say,
}: Props) {
  const { pending, mayLeave: discard } = useDrafts();
  const [today, setToday] = useState(localDate);
  const [date, select] = useState(today);
  // A history link selects a day for that visit only.
  if (tab !== "Today" && date !== today) select(today);
  const [period, setPeriod] = useState(quarter(today));
  const [analysis, setAnalysis] = useState<Analysis>();
  useEffect(() => {
    const timer = setInterval(() => {
      const now = localDate();
      if (now !== today) {
        setToday(now);
        setAnalysis(undefined);
        if (date === today && !pending) select(now);
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [today, date, pending]);
  const plan = state.plan;
  const local = useMemo(
    () => signals(historyOf(plan, journal, today)) as Findings,
    [plan, journal, today],
  );
  const findings = analysis?.result || local;
  async function save(
    kind: string,
    value: unknown,
    message: string,
    expected?: unknown,
  ) {
    lock(true);
    say("");
    try {
      const next = await api(
        "plan",
        expected === undefined
          ? { kind, value, revision: state.revision }
          : { kind, value, expected },
      );
      setState(next);
      if (kind !== "decision") setAnalysis(undefined);
      say(message);
      return true;
    } catch (e) {
      if (e instanceof EditConflict) {
        try {
          setState(await api("plan"));
          setAnalysis(undefined);
          if (expected === undefined)
            say("Your plan changed. Review the update and try again.");
        } catch {
          say("Could not load the latest plan. Your draft is here. Try again.");
        }
      } else say((e as Error).message);
      return false;
    } finally {
      lock(false);
    }
  }
  async function check(proposal?: string) {
    lock(true);
    say("");
    try {
      const response = await api("coach", {
        today,
        proposal,
        append: true,
        useModel: state.optIn,
      });
      if (response.state) {
        setState(response.state);
      }
      setAnalysis(response.analysis);
      return true;
    } catch (e) {
      say((e as Error).message);
      return false;
    } finally {
      lock(false);
    }
  }
  const cite = useMemo(() => citations(plan, journal), [plan, journal]);
  const props = {
    state,
    today,
    journal,
    go: (t: string, year?: string) => {
      if (discard()) go(t, year);
    },
    busy,
    save,
    cite,
  };
  function day(d: string) {
    if (!discard()) return;
    select(d);
    go("Today");
  }
  function review(p: string) {
    if (!discard()) return;
    setPeriod(p);
    go("Reviews");
  }
  if (tab === "Plan")
    return <PlanEditor {...props} clearMessage={() => say("")} />;
  if (tab === "Reviews")
    return (
      <Reviews
        {...props}
        {...{
          period,
          setPeriod: (p: string) => {
            if (!busy && period !== p && discard()) {
              say("");
              setPeriod(p);
            }
          },
          day,
        }}
      />
    );
  if (tab === "History")
    return <History {...props} {...{ day, review, historyDays }} />;
  if (tab === "Coach")
    return <Coach {...props} {...{ findings, mode: analysis?.mode, check }} />;
  return (
    <Today
      key={date}
      {...props}
      {...{
        date,
        select: (d: string) => {
          if (!busy && date !== d && discard()) {
            say("");
            select(d);
          }
        },
        findings,
        review,
      }}
    />
  );
}
function Today({
  state,
  cite,
  go,
  today,
  date,
  select,
  save,
  busy,
  journal,
  findings,
  review,
}: Workspace & {
  date: string;
  select: (d: string) => void;
  findings: Findings;
  review: (p: string) => void;
}) {
  const { plan } = state;
  const days = plan.days;
  const recent = days.filter(
    (d) => d.date >= offset(today, -6) && d.date <= today,
  );
  const log = days.find((d) => d.date === date);
  const saved = {
    did: log?.did ?? "",
    note: log?.note ?? "",
    goalIds: [...(log?.goalIds ?? [])].sort(),
  };
  const form = useDraft("day:" + date, saved);
  const { values, edit } = form;
  const goals = plan.goals.filter((g) => active(g, date));
  const entries = journalAnswers(journal);
  const prior =
    entries.filter((a) => a.key === "commitment").at(-1) ||
    entries
      .filter((a) =>
        [
          "commitment",
          "dreams",
          "life_area_goals",
          "goals",
          "word_of_year",
        ].includes(a.key),
      )
      .at(-1) ||
    entries.at(-1);
  const purpose = plan.purpose || prior?.answer.split("\n")[0];
  const next = plan.decisions.filter((d) => d.status === "accepted");
  const q = quarter(today);
  const focus = goals.filter(
    (g) =>
      g.level === "quarter" || !goals.some((child) => child.parentId === g.id),
  );
  const thisWeek = plan.goals.filter(
    (g) =>
      active(g, today) &&
      !plan.goals.some(
        (child) => child.parentId === g.id && active(child, today),
      ),
  );
  return (
    <>
      <div className="heading">
        <div>
          <small>
            {fmt(date, {
              weekday: "long",
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </small>
          <h1>{date === today ? "Today" : "Daily review"}</h1>
        </div>
        <button
          className="plain"
          onClick={() =>
            document
              .querySelector<HTMLTextAreaElement>(".daily textarea")
              ?.focus()
          }
        >
          <Icon name="Pen" /> Write
        </button>
      </div>
      <section className="horizon">
        <small>
          {plan.purpose
            ? "My purpose"
            : prior
              ? "From your " + prior.year + " journal"
              : "A place to begin"}
        </small>
        <h2>{purpose || "What do you want to make time for?"}</h2>
        <button onClick={() => go("Plan")}>
          {plan.aims.length
            ? "View plan"
            : prior
              ? "Plan from my answers"
              : "Build my plan"}{" "}
          <Icon name="Arrow" />
        </button>
      </section>
      <div className="spread">
        <section className="panel daily">
          <div className="between">
            <h2>Daily review</h2>
            <label className="calendar">
              <Icon name="Reviews" />
              {date === today ? "Today" : fmt(date)}
              <input
                aria-label="Review date"
                type="date"
                max={today}
                value={date}
                onChange={(e) => {
                  if (e.target.value && e.target.value <= today)
                    select(e.target.value);
                }}
              />
            </label>
          </div>
          <div className="week" aria-label="Past seven days">
            {Array.from({ length: 7 }, (_, i) => {
              const d = offset(today, i - 6);
              const done = days.some((x) => x.date === d);
              return (
                <button
                  key={d}
                  aria-pressed={date === d}
                  aria-label={fmt(d) + (done ? ", reviewed" : "")}
                  className={done ? "logged" : ""}
                  onClick={() => select(d)}
                >
                  <span>{fmt(d, { weekday: "short" })}</span>
                  <strong>{Number(d.slice(-2))}</strong>
                </button>
              );
            })}
          </div>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (form.conflicts.length) return;
              if (
                await save(
                  "day",
                  { date, ...values, energy: log?.energy ?? null },
                  "",
                  { date, ...saved, energy: log?.energy ?? null },
                )
              )
                form.commit();
            }}
          >
            <DraftConflicts
              draft={form}
              busy={busy}
              label={(key) =>
                key === "did"
                  ? "What did you do?"
                  : key === "note"
                    ? "What got in the way?"
                    : "Goals served"
              }
              format={(_, value) =>
                Array.isArray(value)
                  ? value
                      .map(
                        (id) =>
                          plan.goals.find((g) => g.id === id)?.title ?? id,
                      )
                      .join("\n")
                  : undefined
              }
            />
            <fieldset disabled={busy}>
              <label>
                What did you do?
                <textarea
                  name="did"
                  required
                  rows={2}
                  maxLength={1000}
                  placeholder="One thing you want to remember"
                  value={values.did}
                  onChange={(e) => edit({ did: e.target.value })}
                />
              </label>
              {goals.length > 0 && (
                <>
                  <span className="label">Which goals did it serve?</span>
                  <div className="chips">
                    {focus
                      .concat(goals.filter((g) => !focus.includes(g)))
                      .map((g) => (
                        <label key={g.id}>
                          <input
                            type="checkbox"
                            name="goal"
                            value={g.id}
                            checked={values.goalIds.includes(g.id)}
                            onChange={(e) =>
                              edit({
                                goalIds: e.target.checked
                                  ? [...values.goalIds, g.id].sort()
                                  : values.goalIds.filter((id) => id !== g.id),
                              })
                            }
                          />
                          <span>{g.title}</span>
                        </label>
                      ))}
                  </div>
                </>
              )}
              <label>
                What got in the way? <span className="muted">Optional</span>
                <input
                  name="note"
                  maxLength={500}
                  value={values.note}
                  onChange={(e) => edit({ note: e.target.value })}
                  placeholder="A tradeoff or a surprise"
                />
              </label>
              <div className="between">
                <DraftStatus
                  draft={form}
                  exists={!!log}
                  success="Review saved"
                  idle="About a minute"
                />
                <button className="primary" disabled={!!form.conflicts.length}>
                  <Icon name={log && !form.dirty ? "Check" : "Pen"} />
                  {log ? "Update review" : "Save review"}
                </button>
              </div>
            </fieldset>
          </form>
        </section>
        <div>
          {next.length > 0 && (
            <section className="panel">
              <small>What you chose</small>
              {next.map((n) => (
                <div key={n.nextStep} className="task">
                  <p>{n.nextStep}</p>
                  {cite(n.evidence)}
                  <button
                    disabled={busy}
                    onClick={() =>
                      save(
                        "decision",
                        { ...n, status: "done", date: today },
                        "Marked complete",
                      )
                    }
                  >
                    <Icon name="Check" /> Mark done
                  </button>
                </div>
              ))}
            </section>
          )}
          <section className="panel tally">
            <small>This week</small>
            <h2>{recent.length} of 7 days logged</h2>
            {thisWeek.length ? (
              thisWeek.map((g) => {
                const count = recent.filter((d) =>
                  credits(plan.goals, d).has(g.id),
                ).length;
                return (
                  <div className="goalCount" key={g.id}>
                    <div className="between">
                      <strong>{g.title}</strong>
                      <span>
                        {count}
                        {g.targetPerWeek
                          ? " / " + g.targetPerWeek
                          : count === 1
                            ? " day"
                            : " days"}
                      </span>
                    </div>
                    <progress
                      max={g.targetPerWeek || 7}
                      value={count}
                      aria-label={g.title}
                    />
                  </div>
                );
              })
            ) : (
              <p className="muted">
                Link a goal to your daily review to see how often you make time
                for it.
              </p>
            )}
            <button
              className="text"
              onClick={() => (thisWeek.length ? review(q) : go("Plan"))}
            >
              {thisWeek.length ? "Review " + q.slice(-2) : "Set a goal"}{" "}
              <Icon name="Arrow" />
            </button>
          </section>
          <section className="panel coachNote">
            <small>
              <Icon name="Coach" /> From your coach
            </small>
            <p>
              {findings.drift[0]?.summary ||
                findings.recommendations.find(
                  (r) => !plan.decisions.some((d) => d.nextStep === r.nextStep),
                )?.text ||
                "Before taking on something new, what would you need to give up?"}
            </p>
            <button className="text" onClick={() => go("Coach")}>
              {findings.drift.length
                ? "See the evidence"
                : "Check a commitment"}{" "}
              <Icon name="Arrow" />
            </button>
          </section>
        </div>
      </div>
    </>
  );
}
