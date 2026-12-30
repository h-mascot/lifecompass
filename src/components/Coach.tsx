import { useDraft, DraftStatus } from "./Drafts";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { fmt, fields, type Workspace } from "./workspace";
import { Icon } from "./Frame";
import { type Findings } from "@/lib/plan";

export default function Coach({
  state,
  journal,
  today,
  cite,
  save,
  busy,
  findings,
  check,
  go,
}: Workspace & {
  findings?: Findings;
  check: (text?: string) => Promise<boolean>;
}) {
  const { plan, optIn, configured } = state;
  const [budget, setBudget] = useState<{
    spentMicros: number;
    capMicros: number;
    resetAt: string;
  } | null>();
  const form = useDraft("proposal", { input: "" });
  const { input } = form.values;
  const latest = plan.proposals.filter((p) => p.model).at(-1);
  const records = journal.coaching_records ?? [];
  const suggested =
    findings?.recommendations.filter(
      (a) => !plan.decisions.some((d) => d.nextStep === a.nextStep),
    ) ?? [];
  const on = optIn && configured;
  const refreshBudget = useCallback(async () => {
    if (!configured) {
      setBudget(null);
      return;
    }
    try {
      setBudget(await api("coach-budget"));
    } catch {
      setBudget(null);
    }
  }, [configured]);
  useEffect(() => {
    void refreshBudget();
  }, [refreshBudget]);
  const money = (micros: number) => "$" + (micros / 1_000_000).toFixed(2);
  const resetDate = (iso: string) => new Date(iso).toISOString().slice(0, 10);
  return (
    <>
      <div className="heading">
        <div>
          <small>Notes & commitments</small>
          <h1>Coach</h1>
        </div>
        {on && (
          <button
            disabled={busy}
            onClick={async () => {
              try {
                await check();
              } finally {
                void refreshBudget();
              }
            }}
          >
            <Icon name="Coach" />
            {busy ? "Checking..." : "Ask the model"}
          </button>
        )}
      </div>
      <div className="spread">
        <div>
          {!records.length ? (
            <section className="panel coachNote">
              <small>
                <Icon name="Coach" /> From your agents
              </small>
              <h2>No coaching records yet</h2>
              <p>
                Keep the notes and commitments from your next conversation here.
              </p>
              <div className="muted">
                An agent with permission to add coaching records can save a note
                with its author, date and source.
              </div>
              <button className="text" onClick={() => go("Settings")}>
                Manage agent access <Icon name="Arrow" />
              </button>
            </section>
          ) : (
            <section className="panel">
              <small>From your agents</small>
              <h2>Coaching records</h2>
              {records.map((r) => (
                <div className="rule" key={r.id}>
                  <small>
                    {r.author} · {fmt(r.occurred_on)}
                  </small>
                  <h3>{r.title}</h3>
                  <p>{r.body}</p>
                  <p className="muted">
                    {r.kind.replaceAll("_", " ")} · {r.source}
                    {r.due_on ? " · Due " + fmt(r.due_on) : ""}
                  </p>
                </div>
              ))}
            </section>
          )}
          {on && findings && (
            <section className="panel">
              <small>Model assisted</small>
              <h2>
                {findings.drift.length
                  ? "Where you drifted"
                  : "What stands out"}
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
              {!findings.drift.length && !suggested.length && (
                <p>The model returned no new findings.</p>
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
            </section>
          )}
        </div>
        <div>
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
          {on && (
            <section className="panel">
              <h2>Check a commitment</h2>
              <form
                onSubmit={async (e) => {
                  const v = fields(e);
                  try {
                    if (await check(v.proposal)) form.commit();
                  } finally {
                    void refreshBudget();
                  }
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
                    disabled={busy}
                    onChange={(e) => form.edit({ input: e.target.value })}
                    placeholder="Take on a new client on Thursday evenings..."
                  />
                </label>
                <div className="row">
                  <button disabled={busy || !input.trim()} className="primary">
                    Check alignment <Icon name="Arrow" />
                  </button>
                  <DraftStatus draft={form} />
                </div>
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
                  {!!latest.evidence.length && cite(latest.evidence)}
                </div>
              )}
            </section>
          )}
          <section className="panel model">
            <small>
              <Icon name="Lock" /> Privacy
            </small>
            <h3>Model coaching is {on ? "on" : "off"}</h3>
            <p>
              {configured
                ? "Cloudflare processes each request and forwards it to OpenAI. For coaching or a commitment check, we send your purpose, plan, recent logs, selected answers, reviews, coaching notes and any proposal. For a built-in assessment, we send the question, year, area and enabled evidence excerpts. Ordinary saves stay local. Profile fields and tokens are excluded. Check free text for personal details."
                : "No entries are sent to a coaching model. You can review or revoke agent access in Settings."}
            </p>
            {budget && (
              <p className="muted">
                This month: {money(budget.spentMicros)} of{" "}
                {money(budget.capMicros)}
                {" · "}resets {resetDate(budget.resetAt)} UTC
              </p>
            )}
            {configured && (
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
            {on && !findings && (
              <p>Choose Ask the model to review your recent entries.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
