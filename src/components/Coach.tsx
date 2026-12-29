import { useState } from "react";
import { fmt, fields, type Workspace } from "./Compass";
import { Icon } from "./Frame";
import { historyOf, type Analysis, type Findings } from "@/lib/plan";

export default function Coach({
  state,
  today,
  journal,
  save,
  busy,
  findings,
  mode,
  check,
  go,
}: Workspace & {
  findings: Findings;
  mode?: Analysis["mode"];
  check: (text?: string) => Promise<boolean>;
}) {
  const { plan, optIn, configured } = state;
  const [input, type] = useState("");
  const latest = plan.proposals.at(-1);
  const evidence = new Map<string, string>();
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
  for (const a of historyOf(plan, journal, today).v1Answers)
    evidence.set(a.id, a.year + " · " + a.question + " · " + a.answer);
  function cite(ids: string[]) {
    return (
      <details className="evidence">
        <summary>View evidence ({ids.length})</summary>
        {ids.map((id) => (
          <p key={id}>{evidence.get(id) || "Source no longer available"}</p>
        ))}
      </details>
    );
  }
  const suggested = findings.recommendations.filter(
    (a) => !plan.decisions.some((d) => d.nextStep === a.nextStep),
  );
  const on = optIn && configured;
  return (
    <>
      <div className="heading">
        <div>
          <small>Priorities & tradeoffs</small>
          <h1>Coach</h1>
        </div>
        <button disabled={busy} onClick={() => check()}>
          <Icon name="Coach" />
          {busy ? "Checking..." : on ? "Ask the model" : "Refresh"}
        </button>
      </div>
      {mode === "fallback" && (
        <p role="status">
          The model didn’t return a usable answer. Showing your local review.
        </p>
      )}
      <div className="spread">
        <div>
          <section className="panel">
            <small>
              {mode === "model" ? "Model assisted" : "Local review"} · Last 7
              days
            </small>
            <h2>
              {findings.drift.length ? "Where you drifted" : "What stands out"}
            </h2>
            {findings.drift.map((d, i) => (
              <div className="rule" key={i}>
                <small>
                  {d.kind} · Since {fmt(d.since)}
                </small>
                <p>{d.summary}</p>
                {cite(d.evidence)}
              </div>
            ))}
            {!findings.drift.length && (
              <p>
                {plan.days.length < 5
                  ? "The week is still taking shape. Log a few more days to compare your actions with your goals."
                  : "No clear gap in the days you logged. Missing days stay open."}
              </p>
            )}
            {suggested.map((a) => (
              <div className="suggestion" key={a.nextStep}>
                <small>
                  <Icon name="Coach" /> Consider this
                </small>
                <h3>{a.text}</h3>
                <p>{a.nextStep}</p>
                {cite(a.evidence)}
                <div className="row">
                  {(["accepted", "dismissed"] as const).map((status) => (
                    <button
                      key={status}
                      className={status === "accepted" ? "primary" : ""}
                      disabled={busy}
                      onClick={() =>
                        save(
                          "decision",
                          { ...a, status, date: today },
                          status === "accepted"
                            ? "Accepted. Your next step is on Today."
                            : "Dismissed. You can revisit this in History.",
                        )
                      }
                    >
                      {status === "accepted" ? "Accept" : "Dismiss"}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {!suggested.length && (
              <button
                onClick={() => go(plan.decisions.length ? "History" : "Plan")}
              >
                {plan.decisions.length ? "Review decisions" : "Set an aim"}{" "}
                <Icon name="Arrow" />
              </button>
            )}
          </section>
          {plan.decisions.some((d) => d.status === "accepted") && (
            <section className="panel">
              <h2>What you took on</h2>
              {plan.decisions
                .filter((d) => d.status === "accepted")
                .map((d) => (
                  <div key={d.nextStep} className="rule">
                    <p>{d.nextStep}</p>
                    {cite(d.evidence)}
                    <button
                      disabled={busy}
                      onClick={() =>
                        save(
                          "decision",
                          { ...d, status: "done", date: today },
                          "Marked complete",
                        )
                      }
                    >
                      Mark done
                    </button>
                  </div>
                ))}
            </section>
          )}
        </div>
        <div>
          <section className="panel">
            <h2>Check a commitment</h2>
            <form
              onSubmit={async (e) => {
                const v = fields(e);
                if (await check(v.proposal)) type("");
              }}
            >
              <label>
                What are you considering?
                <textarea
                  name="proposal"
                  required
                  rows={3}
                  maxLength={500}
                  value={input}
                  onChange={(e) => type(e.target.value)}
                  placeholder="Take on a new client on Thursday evenings..."
                />
              </label>
              <button disabled={busy || !input.trim()} className="primary">
                Check alignment <Icon name="Arrow" />
              </button>
            </form>
            {latest && (
              <div className="rule">
                <small>
                  {latest.verdict} · {fmt(latest.date)}
                </small>
                <p>
                  <strong>{latest.text}</strong>
                </p>
                <p>{latest.reason}</p>
                {cite(latest.evidence)}
              </div>
            )}
          </section>
          <section className="panel model">
            <small>
              <Icon name="Lock" /> Privacy
            </small>
            <h3>Model coaching is {on ? "on" : "off"}</h3>
            <p>
              {configured
                ? "When you ask the model or check a commitment, your purpose, plan, recent logs, selected answers, reviews and proposal are shared with the configured model. Ordinary daily saves stay local."
                : "This journal uses local rules. No model endpoint is configured."}
            </p>
            {(configured || optIn) && (
              <button
                disabled={busy}
                onClick={() =>
                  save(
                    "consent",
                    !optIn,
                    optIn
                      ? "Model coaching turned off"
                      : "Model coaching enabled. Ask the model when you are ready.",
                  )
                }
              >
                {optIn ? "Turn off model coaching" : "Allow model coaching"}
              </button>
            )}
            {on && mode !== "model" && (
              <p>Choose Ask the model to read between the lines.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
