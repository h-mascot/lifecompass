import { createContext, useContext, useState, type ReactNode } from "react";
import { api, EditConflict } from "@/lib/client";
import { display } from "@/lib/journal";
import {
  sources,
  performanceQuestions,
  type ReviewData,
  type Assessment,
} from "@/lib/review-options";
import { DraftConflicts, DraftStatus, useDraft, useDrafts } from "./Drafts";
import { Icon } from "./Frame";

type Reviews = {
  data: ReviewData;
  configured: boolean;
  model: boolean;
  busy: boolean;
  refresh: () => Promise<void>;
  change: (path: string, body: object) => Promise<boolean>;
};
const ReviewContext = createContext<Reviews | null>(null);
export const useReview = () => useContext(ReviewContext)!;
export function ReviewProvider({
  children,
  data,
  configured,
  model,
  refresh,
}: {
  children: ReactNode;
  data: ReviewData;
  configured: boolean;
  model: boolean;
  refresh: () => Promise<void>;
}) {
  const [busy, lock] = useState(false);
  const [error, say] = useState("");
  async function reload() {
    say("");
    lock(true);
    try {
      await refresh();
    } catch (e) {
      say((e as Error).message);
    } finally {
      lock(false);
    }
  }
  async function change(path: string, body: object) {
    say("");
    lock(true);
    try {
      await api(path, body);
      await refresh();
      return true;
    } catch (e) {
      if (
        e instanceof EditConflict &&
        (path === "agent-review" || path === "review-evidence")
      )
        await reload();
      else say((e as Error).message);
      return false;
    } finally {
      lock(false);
    }
  }
  return (
    <ReviewContext.Provider
      value={{ data, configured, model, busy, refresh: reload, change }}
    >
      {error && (
        <p role="alert" className="status">
          {error} <button onClick={() => say("")}>Close</button>
        </p>
      )}
      {children}
    </ReviewContext.Provider>
  );
}

export function SourceSettings() {
  const { data, configured, busy } = useReview();
  const [year, setYear] = useState(new Date().getFullYear());
  const { hasDraft, mayLeave } = useDrafts();
  return (
    <section className="panel">
      <small>Agent mode</small>
      <h2>Evidence sources</h2>
      <p>
        Choose which sources an assessor may cite. Nothing connects
        automatically. Switching a source off stops future use across all years.
        Earlier assessments stay on record.
      </p>
      {(configured || data.evidence.length > 0 || hasDraft("evidence:")) && (
        <label>
          Evidence year
          <input
            type="number"
            value={year || ""}
            min={1}
            max={9999}
            disabled={busy}
            onChange={(e) => {
              if (mayLeave("evidence:")) setYear(Number(e.target.value));
            }}
          />
        </label>
      )}
      {data.sources.map(({ source, enabled }) => (
        <EvidenceForm
          key={source}
          year={year}
          source={source}
          enabled={enabled}
        />
      ))}
    </section>
  );
}

function EvidenceForm({
  year,
  source,
  enabled,
}: {
  year: number;
  source: keyof typeof sources;
  enabled: boolean;
}) {
  const { data, configured, busy, change } = useReview();
  const { mayLeave } = useDrafts();
  const current = data.evidence.find(
    (x) => x.source === source && x.year === year,
  );
  const form = useDraft("evidence:" + source + ":" + year, {
    excerpt: enabled ? (current?.excerpt ?? "") : undefined,
  });
  return (
    <div className="rule">
      <div className="between">
        <strong>{sources[source]}</strong>
        <button
          aria-label={(enabled ? "Disable " : "Enable ") + sources[source]}
          aria-pressed={enabled}
          disabled={busy}
          onClick={async () => {
            if (enabled && !mayLeave("evidence:" + source + ":")) return;
            if (
              (await change("review-sources", { source, enabled: !enabled })) &&
              enabled
            )
              form.discard();
          }}
        >
          {enabled ? "Enabled" : "Off"}
        </button>
      </div>
      {((enabled && (configured || current)) || form.dirty) && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!enabled || form.conflicts.length) return;
            if (
              await change("review-evidence", {
                year,
                source,
                ...form.values,
                expected: current?.excerpt ?? "",
              })
            )
              form.commit();
          }}
        >
          {enabled ? (
            <DraftConflicts
              draft={form}
              label={() => sources[source] + " · " + year}
              busy={busy}
            />
          ) : (
            <p role="alert">
              This source was turned off elsewhere. Enable it to compare and
              save your draft.
            </p>
          )}
          <label>
            Evidence for {sources[source]} in {year}
            <textarea
              name="excerpt"
              aria-label={"Evidence for " + sources[source] + " in " + year}
              required={!current}
              maxLength={2000}
              rows={3}
              disabled={busy}
              value={form.values.excerpt ?? ""}
              onChange={(e) => form.edit({ excerpt: e.target.value })}
              placeholder="A dated outcome or goal. Exclude customer information."
            />
          </label>
          <p className="muted">
            {configured &&
              "Only enabled excerpts from this year reach the built-in assessor when you ask. "}
            Leave out private identifiers and your self-assessment. Clear and
            save to withdraw this excerpt.
          </p>
          <div className="row">
            <button
              disabled={
                !enabled ||
                busy ||
                !!form.conflicts.length ||
                year < 1 ||
                year > 9999
              }
            >
              Save evidence
            </button>
            <DraftStatus
              draft={form}
              exists={!!current}
              success={sources[source] + " evidence saved for " + year}
            />
          </div>
        </form>
      )}
    </div>
  );
}

function RecordView({ item, human }: { item: Assessment; human: unknown }) {
  const { answer } = item;
  const other = display(human).trim();
  const difference =
    typeof answer === "number" && other ? answer - Number(other) : null;
  return (
    <div className="assessment">
      <small>
        {item.author} · {item.independent ? "Independent" : "Not independent"}
        {item.revision > 1 ? " · Revision " + item.revision : ""}
      </small>
      {answer !== null && (
        <p>
          <strong>
            {display(answer)}
            {typeof answer === "number" ? " / 10" : ""}
          </strong>
          {other && (
            <span className="difference">
              {difference !== null && difference !== 0
                ? (difference > 0 ? "+" : "") + difference + " vs you"
                : display(answer).trim() === other
                  ? "Matches you"
                  : "Different answer"}
            </span>
          )}
        </p>
      )}
      <p>{item.reasoning}</p>
      {item.citations.map((c, i) => (
        <details key={i} className="evidence">
          <summary>
            {sources[c.source]} · {c.reference}
          </summary>
          <p>{c.excerpt}</p>
        </details>
      ))}
    </div>
  );
}

export function Comparison({
  year,
  review_id,
  agent_name,
  question_id,
  area_id,
  human,
}: {
  year: number;
  review_id?: string;
  agent_name?: string;
  question_id: string;
  area_id?: string;
  human: unknown;
}) {
  const { data, model, busy, change } = useReview();
  const rows = data.assessments.filter(
    (a) =>
      a.year === year &&
      a.review_id === (review_id ?? null) &&
      a.agent_name === (agent_name ?? null) &&
      a.question_id === question_id &&
      a.area_id === (area_id ?? null),
  );
  const prior = new Set(rows.map((r) => r.revises));
  const latest = rows.filter((a) => !prior.has(a.id));
  const revises = latest.find((a) => a.built_in)?.id;
  return (
    <div className="comparison">
      {!latest.length && <p className="muted">No assessment yet</p>}
      {latest.map((item) => (
        <RecordView key={item.id} {...{ item, human }} />
      ))}
      {latest.length < rows.length && (
        <details>
          <summary>Earlier assessments</summary>
          {rows
            .filter((a) => prior.has(a.id))
            .map((item) => (
              <RecordView key={item.id} {...{ item, human }} />
            ))}
        </details>
      )}
      {model && (
        <button
          disabled={busy}
          onClick={() =>
            change("run-assessment", {
              year,
              review_id,
              agent_name,
              question_id,
              area_id,
              revises,
            })
          }
        >
          <Icon name="Coach" />
          {revises ? "Commit a revision" : "Assess with coach"}
        </button>
      )}
    </div>
  );
}
export function AgentPerformance({ year }: { year: number }) {
  const { data, busy, change, refresh } = useReview();
  const reviews = data.performance.filter((r) => r.year === year);
  const [selected, select] = useState("");
  const { mayLeave } = useDrafts();
  const name = selected.trim();
  const current = reviews.find((r) => r.agent_name === name);
  const form = useDraft<Record<string, string | number>>(
    "agent:" + year + ":" + name,
    current?.answers ?? {},
  );
  const open = (next: string) => {
    if (next.trim() === name || mayLeave("agent:")) select(next);
  };
  const results = data.assessments.filter(
    (a) => a.year === year && a.agent_name,
  );
  return (
    <section className="panel">
      <div className="between">
        <small>{year} · Agent performance</small>
        <button className="text" disabled={busy} onClick={refresh}>
          Refresh reviews
        </button>
      </div>
      <h2>How did your agents perform?</h2>
      <p className="muted">
        Compare your experience with a separate assessment of each agent’s work.
      </p>
      {reviews.map((r) => {
        const items = results.filter((a) => a.agent_name === r.agent_name);
        const rating = items.find((a) => a.question_id === "reliability");
        return (
          <button
            className="entry"
            key={r.agent_name}
            disabled={busy}
            aria-pressed={name === r.agent_name}
            onClick={() => open(r.agent_name)}
          >
            <strong>{r.agent_name}</strong>
            <br />
            Reliability · You {r.answers.reliability ?? "unrated"} · Assessor{" "}
            {display(rating?.answer) || "unrated"}
          </button>
        );
      })}
      <div className="row">
        <label>
          Agent to review
          <input
            disabled={busy}
            value={selected}
            maxLength={80}
            placeholder="Agent name"
            onChange={(e) => open(e.target.value)}
          />
        </label>
      </div>
      {!!selected.trim() && (
        <>
          <DraftConflicts
            draft={form}
            label={(field) =>
              performanceQuestions.find((q) => q.id === field)?.title ?? field
            }
            busy={busy}
          />
          <fieldset disabled={busy} className="grid pair">
            {performanceQuestions.map((q) => {
              const human = form.values[q.id] ?? "";
              return (
                <div className="rule" key={q.id}>
                  <label>
                    {q.title}
                    <p className="muted">{q.prompt}</p>
                    {q.type === "rating" ? (
                      <select
                        aria-label={q.title}
                        value={human}
                        onChange={(e) =>
                          form.edit({ [q.id]: Number(e.target.value) })
                        }
                      >
                        <option value="" disabled>
                          Rate 1 to 10
                        </option>
                        {Array.from({ length: 10 }, (_, i) => (
                          <option key={i}>{i + 1}</option>
                        ))}
                      </select>
                    ) : (
                      <textarea
                        aria-label={q.title}
                        value={human}
                        maxLength={2000}
                        rows={3}
                        onChange={(e) =>
                          form.edit({
                            [q.id]:
                              e.target.value ||
                              current?.answers[q.id] !== undefined
                                ? e.target.value
                                : undefined,
                          })
                        }
                      />
                    )}
                  </label>
                  <Comparison
                    agent_name={name}
                    year={year}
                    question_id={q.id}
                    human={human}
                  />
                </div>
              );
            })}
          </fieldset>
          <button
            className="primary"
            disabled={busy || !form.dirty || !!form.conflicts.length}
            onClick={async () => {
              if (
                await change("agent-review", {
                  year,
                  agent_name: name,
                  answers: form.changes,
                  expected: Object.fromEntries(
                    Object.keys(form.changes).map((k) => [
                      k,
                      current?.answers[k],
                    ]),
                  ),
                })
              ) {
                select(name);
                form.commit();
              }
            }}
          >
            Save agent review
          </button>
          <p>
            <DraftStatus
              draft={form}
              exists={!!current && !!Object.keys(current.answers).length}
              success="Agent review saved"
            />
          </p>
        </>
      )}
    </section>
  );
}
