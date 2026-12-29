import { useState, type FormEvent } from "react";
import { areas, journalAnswers, type Goal, type Aim } from "@/lib/plan";
import { quarter, credits } from "@/lib/coach/calendar.mjs";
import { DraftConflicts, DraftStatus, useDraft, useDrafts } from "./Drafts";
import { type Workspace } from "./workspace";
import { Icon } from "./Frame";

type Draft = {
  kind: "purpose" | "aim" | "year" | "quarter";
  aim?: Aim;
  goal?: Goal;
  parent?: Goal;
  seed?: string;
};
export default function PlanEditor({
  state: { plan },
  journal,
  today,
  save,
  busy,
  go,
  clearMessage,
}: Workspace & { clearMessage: () => void }) {
  const [draft, set] = useState<Draft>();
  const { mayLeave } = useDrafts();
  const answers = journalAnswers(journal).reverse();
  const purpose = answers.find((a) =>
    ["purpose", "commitment", "self_advice"].includes(a.key),
  );
  const suggestions = answers
    .filter((a) =>
      [
        "dreams",
        "life_area_goals",
        "goals",
        "promises",
        "resolutions",
        "daydream",
        "commitment",
        "word_of_year",
        "secret_wish",
      ].includes(a.key),
    )
    .flatMap((a) =>
      a.answer
        .split("\n")
        .filter((s) => s.trim())
        .map((line) => ({ ...a, line: line.trim() })),
    );
  const year = today.slice(0, 4);
  const { aims, goals, days } = plan;
  const years = goals.filter((g) => g.level === "year");
  function open(next?: Draft) {
    if (next) clearMessage();
    set(next);
    window.scrollTo(0, 0);
  }
  const isAim = draft?.kind === "aim";
  const isPurpose = draft?.kind === "purpose";
  const isQuarter = draft?.kind === "quarter";
  // The selected IDs are stable. Always compare with the latest server
  // record, including after a conflict while this editor remains open.
  const aim = aims.find((a) => a.id === draft?.aim?.id);
  const goal = goals.find((g) => g.id === draft?.goal?.id);
  const item = isAim ? aim : goal;
  const form = useDraft(
    "plan:" + draft?.kind + ":" + (item?.id ?? "new"),
    {
      purpose: plan.purpose,
      link: goal?.parentId || goal?.aimId || draft?.parent?.id || aim?.id || "",
      title: item?.title ?? "",
      why: aim?.why ?? "",
      area: String(aim?.area || "other"),
      horizon: aim?.horizon || Number(year) + 3 + "-12-31",
      year: goal?.period || year,
      quarter: (goal?.period || quarter(today)).slice(-2),
      cadence: String(goal?.targetPerWeek ?? ""),
      measure: goal?.measure ?? "",
    },
    isPurpose && !plan.purpose && purpose
      ? { purpose: purpose.answer.slice(0, 1000) }
      : draft?.seed
        ? { title: draft.seed.slice(0, 200) }
        : {},
  );
  const { values: v, edit } = form;
  const { link } = v;
  const selected = years.find((g) => g.id === link);
  const qyear = selected?.period || year;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!draft || form.conflicts.length) return;
    const ok = isPurpose
      ? await save("purpose", v.purpose, "Purpose saved", plan.purpose)
      : isAim
        ? await save(
            "aim",
            {
              title: v.title,
              why: v.why,
              area: v.area,
              horizon: v.horizon,
              id: aim?.id,
            },
            "Aim saved. Add a year to give it a starting point.",
            aim ?? null,
          )
        : await save(
            "goal",
            {
              id: goal?.id,
              title: v.title,
              level: draft.kind,
              period: isQuarter ? qyear + "-" + v.quarter : v.year,
              measure: v.measure,
              aimId: isQuarter ? selected?.aimId : link,
              parentId: isQuarter ? link : null,
              targetPerWeek: v.cadence ? Number(v.cadence) : null,
            },
            isQuarter
              ? "Quarter linked. You can log a day now."
              : "Yearly goal saved.",
            goal ?? null,
          );
    if (ok) open();
  }
  function linkedDays(g: Goal) {
    const count = days.filter((d) => credits(goals, d).has(g.id)).length;
    return count === 1 ? "1 day linked" : count + " days linked";
  }
  const name = isPurpose
    ? "purpose"
    : isAim
      ? "long-term aim"
      : isQuarter
        ? "quarterly goal"
        : "yearly goal";
  const labels: Record<string, string> = {
    purpose: "Purpose",
    title: isAim
      ? "Aim"
      : isQuarter
        ? "Quarterly goal title"
        : "Yearly goal title",
    link: isQuarter ? "Yearly goal" : "Long-term aim",
    why: "Why does this matter?",
    area: "Life area",
    horizon: "Horizon",
    year: "Goal year",
    quarter: "Quarter",
    cadence: "Sessions per week",
    measure: "Progress measure",
  };
  return (
    <>
      <div className="heading">
        <div>
          <small>From purpose to practice</small>
          <h1>My plan</h1>
        </div>
        {!draft && (
          <button className="primary" onClick={() => open({ kind: "aim" })}>
            <Icon name="Plus" /> Add aim
          </button>
        )}
      </div>
      {draft ? (
        <form className="panel narrow" onSubmit={submit}>
          <h2>
            {(item || (isPurpose && plan.purpose) ? "Edit " : "Set ") + name}
          </h2>
          <DraftConflicts
            draft={form}
            label={(key) => labels[key]}
            format={(key, value) =>
              key === "link"
                ? (isQuarter ? years : aims).find((x) => x.id === value)?.title
                : undefined
            }
            busy={busy}
          />
          <fieldset disabled={busy}>
            {isPurpose ? (
              <label>
                What are you here to do?
                <textarea
                  name="purpose"
                  rows={4}
                  maxLength={1000}
                  value={v.purpose}
                  onChange={(e) => edit({ purpose: e.target.value })}
                  placeholder="The responsibility I choose to own is..."
                />
              </label>
            ) : (
              <>
                {!isAim && (
                  <label>
                    {isQuarter ? "Yearly goal" : "Long-term aim"}
                    <select
                      required
                      value={link}
                      onChange={(e) => edit({ link: e.target.value })}
                    >
                      <option value="">Choose a link</option>
                      {(isQuarter ? years : aims).map((a) => (
                        <option key={a.id} value={a.id}>
                          {"period" in a ? a.period + " · " : ""}
                          {a.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {isAim
                    ? "Aim"
                    : isQuarter
                      ? "Quarterly goal title"
                      : "Yearly goal title"}
                  <input
                    required
                    maxLength={200}
                    name="title"
                    value={v.title}
                    onChange={(e) => edit({ title: e.target.value })}
                    placeholder={
                      isAim
                        ? "Publish a collection of essays"
                        : isQuarter
                          ? "Draft the first three essays"
                          : "Finish a first draft"
                    }
                  />
                </label>
                {isAim ? (
                  <>
                    <label>
                      Why does this matter?
                      <textarea
                        name="why"
                        maxLength={500}
                        rows={2}
                        value={v.why}
                        onChange={(e) => edit({ why: e.target.value })}
                      />
                    </label>
                    <div className="grid pair">
                      <label>
                        Life area
                        <select
                          name="area"
                          value={v.area}
                          onChange={(e) => edit({ area: e.target.value })}
                        >
                          {areas.map((a) => (
                            <option value={a} key={a}>
                              {a[0].toUpperCase() + a.slice(1)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Horizon
                        <input
                          type="date"
                          name="horizon"
                          required
                          value={v.horizon}
                          onChange={(e) => edit({ horizon: e.target.value })}
                        />
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid pair">
                      {isQuarter ? (
                        <label>
                          Quarter of {qyear}
                          <select
                            name="quarter"
                            value={v.quarter}
                            onChange={(e) => edit({ quarter: e.target.value })}
                          >
                            {[1, 2, 3, 4].map((n) => (
                              <option key={n}>Q{n}</option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <label>
                          Goal year
                          <input
                            name="year"
                            type="number"
                            required
                            min="1000"
                            max="9999"
                            value={v.year}
                            onChange={(e) => edit({ year: e.target.value })}
                          />
                        </label>
                      )}
                      <label>
                        Sessions per week
                        <select
                          name="cadence"
                          value={v.cadence}
                          onChange={(e) => edit({ cadence: e.target.value })}
                        >
                          <option value="">No fixed target</option>
                          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                            <option key={n}>{n}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      How will you measure progress?
                      <input
                        name="measure"
                        maxLength={500}
                        value={v.measure}
                        onChange={(e) => edit({ measure: e.target.value })}
                        placeholder="One complete draft per month"
                      />
                    </label>
                  </>
                )}
              </>
            )}
            <div className="row">
              <button className="primary" disabled={!!form.conflicts.length}>
                Save {isPurpose ? "purpose" : isAim ? "aim" : "goal"}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (mayLeave("plan:")) open();
                }}
              >
                Cancel
              </button>
              <DraftStatus
                draft={form}
                exists={!!item || (isPurpose && !!plan.purpose)}
              />
            </div>
          </fieldset>
        </form>
      ) : (
        <>
          <section className="horizon">
            <small>Purpose</small>
            <h2>
              {plan.purpose || purpose?.answer || "What are you here to do?"}
            </h2>
            <button onClick={() => open({ kind: "purpose" })}>
              <Icon name="Pen" />
              {plan.purpose
                ? "Edit purpose"
                : purpose
                  ? "Use this commitment"
                  : "Set purpose"}
            </button>
            {!plan.purpose && purpose && (
              <span className="caption">
                From {purpose.year} · {purpose.question}
              </span>
            )}
          </section>
          {!aims.length && !suggestions.length && (
            <section className="panel">
              <h2>Choose a direction</h2>
              <p>
                Add a longer aim. Give it a yearly goal, then decide what you
                can do this quarter. When you review a day, it will count toward
                both.
              </p>
              <button onClick={() => open({ kind: "aim" })}>
                Set a long-term aim <Icon name="Arrow" />
              </button>
            </section>
          )}
          {aims.map((a) => (
            <section className="panel path" key={a.id}>
              <div className="between">
                <small>
                  {a.area} · By {fmtHorizon(a.horizon)}
                </small>
                <button
                  className="text"
                  onClick={() => open({ kind: "aim", aim: a })}
                >
                  Edit aim
                </button>
              </div>
              <h2>{a.title}</h2>
              {a.why && <p>{a.why}</p>}
              {years
                .filter((y) => y.aimId === a.id)
                .map((y) => (
                  <div className="branch" key={y.id}>
                    <div className="between">
                      <small>
                        {y.period} · {linkedDays(y)}
                      </small>
                      <button
                        className="text"
                        onClick={() => open({ kind: "year", goal: y, aim: a })}
                      >
                        Edit year
                      </button>
                    </div>
                    <h3>{y.title}</h3>
                    <Description goal={y} />
                    {goals
                      .filter((g) => g.parentId === y.id)
                      .map((g) => (
                        <div className="leaf" key={g.id}>
                          <div className="between">
                            <small>
                              {g.period.slice(-2)} · {linkedDays(g)}
                            </small>
                            <button
                              className="text"
                              onClick={() =>
                                open({ kind: "quarter", goal: g, parent: y })
                              }
                            >
                              Edit quarter
                            </button>
                          </div>
                          <strong>{g.title}</strong>
                          <Description goal={g} />
                          <button className="text" onClick={() => go("Today")}>
                            Daily review <Icon name="Arrow" />
                          </button>
                        </div>
                      ))}
                    <button
                      className="text"
                      onClick={() => open({ kind: "quarter", parent: y })}
                    >
                      <Icon name="Plus" /> Add quarterly goal
                    </button>
                  </div>
                ))}
              <button onClick={() => open({ kind: "year", aim: a })}>
                <Icon name="Plus" /> Add yearly goal
              </button>
            </section>
          ))}
          {suggestions.length > 0 && (
            <section className="panel">
              <small>From your journal</small>
              <h2>Carry an answer forward</h2>
              <p className="muted">
                Choose a line to start an aim. Your original words stay in the
                journal.
              </p>
              {suggestions
                .slice(0, 12)
                .map(({ id, line, year, question }, i) => (
                  <button
                    className="entry"
                    key={id + i}
                    onClick={() => open({ kind: "aim", seed: line })}
                  >
                    <small>
                      {year} · {question}
                    </small>
                    <div className="between">
                      <strong>{line}</strong>
                      <Icon name="Plus" />
                    </div>
                  </button>
                ))}
            </section>
          )}
        </>
      )}
    </>
  );
}
function fmtHorizon(horizon: string) {
  return new Date(horizon + "T12:00:00").toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
  });
}
function Description({ goal: g }: { goal: Goal }) {
  return (
    <p className="muted">
      {[g.measure, g.targetPerWeek && g.targetPerWeek + " per week"]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}
