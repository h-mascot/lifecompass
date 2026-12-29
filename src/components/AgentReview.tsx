import { createContext, useContext, useState, type ReactNode } from "react";
import { api } from "@/lib/client";
import { display } from "@/lib/journal";
import {
  sources,
  performanceQuestions,
  type ReviewData,
  type Assessment,
} from "@/lib/review-options";
import { Icon } from "./Frame";

type Reviews = {
  data: ReviewData;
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
  model,
  refresh,
}: {
  children: ReactNode;
  data: ReviewData;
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
      say((e as Error).message);
      return false;
    } finally {
      lock(false);
    }
  }
  return (
    <ReviewContext.Provider
      value={{ data, model, busy, refresh: reload, change }}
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
  const { data, busy, change } = useReview();
  const [year, setYear] = useState(new Date().getFullYear());
  const [message, say] = useState("");
  return (
    <section className="panel">
      <small>Agent mode</small>
      <h2>Evidence sources</h2>
      <p>
        Choose which sources an assessor may cite. Nothing connects
        automatically. Switching a source off stops future use across all years.
        Earlier assessments stay on record.
      </p>
      <label>
        Evidence year
        <input
          type="number"
          value={year || ""}
          min={1}
          max={9999}
          onChange={(e) => setYear(Number(e.target.value))}
        />
      </label>
      {data.sources.map(({ source, enabled }) => (
        <div key={source} className="rule">
          <div className="between">
            <strong>{sources[source]}</strong>
            <button
              aria-label={(enabled ? "Disable " : "Enable ") + sources[source]}
              aria-pressed={enabled}
              disabled={busy}
              onClick={async () => {
                say("");
                await change("review-sources", { source, enabled: !enabled });
              }}
            >
              {enabled ? "Enabled" : "Off"}
            </button>
          </div>
          {enabled && (
            <form
              key={year}
              onSubmit={async (e) => {
                e.preventDefault();
                say("");
                const excerpt = new FormData(e.currentTarget).get("excerpt");
                if (await change("review-evidence", { year, source, excerpt }))
                  say(sources[source] + " evidence saved for " + year);
              }}
            >
              <label>
                Evidence for {sources[source]} in {year}
                <textarea
                  name="excerpt"
                  required
                  maxLength={2000}
                  rows={3}
                  defaultValue={
                    data.evidence.find(
                      (x) => x.source === source && x.year === year,
                    )?.excerpt
                  }
                  placeholder="A dated outcome or goal. Exclude customer information."
                />
              </label>
              <p className="muted">
                Only enabled excerpts from this year reach the built-in assessor
                when you ask. Leave out private identifiers and your
                self-assessment.
              </p>
              <button disabled={busy || year < 1 || year > 9999}>
                Save evidence
              </button>
            </form>
          )}
        </div>
      ))}
      <p role="status">{message}</p>
    </section>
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
  const [message, say] = useState("");
  const current = reviews.find((r) => r.agent_name === selected);
  const [draft, edit] = useState<Record<string, string | number>>({});
  const open = (name: string, saved = false) => {
    if (
      !saved &&
      Object.keys(draft).length &&
      !window.confirm("Discard unsaved agent answers?")
    )
      return;
    select(name);
    edit({});
    say("");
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
            aria-pressed={selected === r.agent_name}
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
          <fieldset disabled={busy} className="grid pair">
            {performanceQuestions.map((q) => {
              const human = draft[q.id] ?? current?.answers[q.id] ?? "";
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
                          edit({ ...draft, [q.id]: Number(e.target.value) })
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
                          edit({ ...draft, [q.id]: e.target.value })
                        }
                      />
                    )}
                  </label>
                  <Comparison
                    agent_name={selected}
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
            disabled={busy || !Object.keys(draft).length}
            onClick={async () => {
              if (
                await change("agent-review", {
                  year,
                  agent_name: selected,
                  answers: draft,
                })
              ) {
                open(selected.trim(), true);
                say("Agent review saved");
              }
            }}
          >
            Save agent review
          </button>
          <p role="status">{message}</p>
        </>
      )}
    </section>
  );
}
