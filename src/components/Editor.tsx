import { DraftStatus, DraftConflicts, type ConflictState } from "./Drafts";
import { useState, useRef, useLayoutEffect } from "react";
import { Comparison, useReview } from "./AgentReview";
import type { ReviewData } from "@/lib/review-options";
type Annotations = {
  notes: ReviewData["contexts"];
  annotate: (note: ReviewData["contexts"][number]) => void;
};
import { Entry, display, reflectionProgress } from "@/lib/journal";
import { getQuestionsForMode } from "@/lib/questions";
import {
  LIFE_AREAS,
  MODE_INFO,
  MONTHS,
  PERIOD_INFO,
  Question,
} from "@/lib/types";

function SharedContext({
  entry,
  q,
  notes,
  annotate,
}: Annotations & { entry: Entry; q: Question }) {
  const { data } = useReview();
  const value =
    [...notes, ...data.contexts].find(
      (n) =>
        n.year === entry.year &&
        n.question_id === q.id &&
        (n.area_id ?? null) === null,
    )?.context ?? "";
  return (
    <details>
      <summary>{value ? "View context" : "Add context"}</summary>
      <p id={"sharing-" + q.id} className="muted">
        <strong>Shared note for {entry.year}</strong>
        <br />
        This note appears beside this answer in every {entry.year} reflection,
        including earlier versions.
      </p>
      <textarea
        aria-describedby={"sharing-" + q.id}
        aria-label={q.title + " context"}
        rows={3}
        maxLength={4000}
        placeholder="What shaped your answer?"
        value={value}
        onChange={(e) =>
          annotate({
            year: entry.year,
            question_id: q.id,
            area_id: null,
            context: e.target.value,
          })
        }
      />
    </details>
  );
}

export function ReflectionVersion({ entry }: { entry: Entry }) {
  return (
    <span className="reflectionVersion">
      <span>
        {entry.year} · {PERIOD_INFO[entry.period].name}
      </span>
      <strong className={entry.is_current ? "" : "earlier"}>
        {MODE_INFO[entry.mode].name} ·{" "}
        {entry.is_current
          ? "Current version"
          : "Earlier version · " + entry.version_number}
      </strong>
    </span>
  );
}

export type VersionChoice = {
  earlier: Entry;
  current: Entry;
  choose: (target?: Entry) => void;
};

export function VersionDialog({ earlier, current, choose }: VersionChoice) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog
      className="panel versionChoice"
      ref={dialog}
      aria-labelledby="version-title"
      aria-describedby="version-detail"
      onCancel={() => choose()}
    >
      <small>
        {current.year} · {PERIOD_INFO[current.period].name}
      </small>
      <h2 id="version-title">Which reflection should keep your edits?</h2>
      <p id="version-detail">
        {MODE_INFO[current.mode].name} became the current version while you were
        writing in {MODE_INFO[earlier.mode].name}. Nothing has been saved yet.
        You can compare any answers that changed in both places.
      </p>
      <div className="grid">
        <button className="primary" onClick={() => choose(current)}>
          Carry into current version
        </button>
        <button onClick={() => choose(earlier)}>Keep in earlier version</button>
        <button className="text" onClick={() => choose()}>
          Keep editing
        </button>
      </div>
    </dialog>
  );
}

function Field({
  q,
  v,
  change,
  entry,
  compare,
  notes,
  annotate,
}: Annotations & {
  entry: Entry;
  compare: boolean;
  q: Question;
  v: unknown;
  change: (v: unknown, part?: string) => void;
}) {
  const { data } = useReview();
  if (q.type === "rating") {
    const scores = (v || {}) as Record<string, number>;
    return (
      <>
        {LIFE_AREAS.map(({ id, name }) => {
          const value =
            [...notes, ...data.contexts].find(
              (n) =>
                n.year === entry.year &&
                n.question_id === q.id &&
                n.area_id === id,
            )?.context ?? "";
          return (
            <div
              className={"ratingLine rule" + (compare ? " grid pair" : "")}
              key={id}
            >
              <div>
                <label className="between">
                  {name}
                  <select
                    aria-label={name}
                    value={scores[id] ?? ""}
                    onChange={(e) => change(Number(e.target.value), id)}
                  >
                    <option disabled value="">
                      Rate 1 to 10
                    </option>
                    {Array.from({ length: 10 }, (_, i) => (
                      <option key={i}>{i + 1}</option>
                    ))}
                  </select>
                </label>
                <details>
                  <summary>{value ? "View context" : "Add context"}</summary>
                  <p id={"sharing-" + q.id + id} className="muted">
                    <strong>Shared note for {entry.year}</strong>
                    <br />
                    This note appears in every {entry.year} reflection for{" "}
                    {name}, including earlier versions. Each score stays
                    separate.
                  </p>
                  <textarea
                    aria-describedby={"sharing-" + q.id + id}
                    aria-label={name + " context"}
                    rows={3}
                    maxLength={4000}
                    placeholder="What shaped your year?"
                    value={value}
                    onChange={(e) =>
                      annotate({
                        year: entry.year,
                        question_id: q.id,
                        area_id: id,
                        context: e.target.value,
                      })
                    }
                  />
                </details>
              </div>
              {compare && (
                <Comparison
                  year={entry.year}
                  review_id={entry.id}
                  question_id={q.id}
                  area_id={id}
                  human={scores[id]}
                />
              )}
            </div>
          );
        })}
      </>
    );
  }
  if (q.type === "calendar") {
    const obj = (v || {}) as Record<string, string>;
    return (
      <>
        {MONTHS.map((name) => (
          <label key={name}>
            {name}
            <input
              value={obj[name] ?? ""}
              onChange={(e) => change(e.target.value, name)}
            />
          </label>
        ))}
        <SharedContext {...{ entry, q, notes, annotate }} />
      </>
    );
  }
  return (
    <>
      <textarea
        rows={5}
        aria-label={q.title}
        placeholder={q.type === "list" ? "One thought per line" : q.placeholder}
        value={display(v)}
        onChange={(e) =>
          change(
            q.type === "list" ? e.target.value.split("\n") : e.target.value,
          )
        }
      />
      <SharedContext {...{ entry, q, notes, annotate }} />
    </>
  );
}
export default function Editor({
  entry,
  rows,
  focus,
  submit,
  busy,
  draft,
  form,
  labels,
  edit,
  notes,
  annotate,
}: Annotations & {
  entry: Entry;
  rows: Entry[];
  focus: string;
  submit: (action: string, body: object) => void;
  busy: boolean;
  draft: Record<string, unknown>;
  form: ConflictState & { dirty: boolean; confirmed: boolean };
  labels: Record<string, string>;
  edit: (key: string, value: unknown) => void;
}) {
  const { data, model, refresh } = useReview();
  const [compare, toggle] = useState(
    data.assessments.some((a) => a.review_id === entry.id),
  );
  const questions = getQuestionsForMode(entry.mode);

  const prior = rows
    .filter((r) => r.year < entry.year)
    .reverse()
    .sort(
      (a, b) =>
        b.year - a.year ||
        Number(b.period === entry.period) - Number(a.period === entry.period),
    );
  const next = entry.mode === "quick" ? "ok" : "deep";
  function recall(id: string) {
    const r = prior.find((r) => display(r.answers[id]).trim());
    return (
      r && (
        <div key={id}>
          <small>
            {r.year} · {r.period.replace("_", " ")} · {id.replaceAll("_", " ")}
          </small>
          <p>{display(r.answers[id])}</p>
        </div>
      )
    );
  }
  return (
    <>
      <small>
        {reflectionProgress(entry.mode, { ...entry.answers, ...draft }).label}
      </small>
      <h1>
        {entry.year} · {MODE_INFO[entry.mode].name}
      </h1>
      <DraftConflicts
        draft={form}
        label={(field) => labels[field]}
        busy={busy}
      />
      <div className="segments">
        <button aria-pressed={!compare} onClick={() => toggle(false)}>
          Human mode
        </button>
        <button
          aria-pressed={compare}
          onClick={() => {
            toggle(true);
            void refresh();
          }}
        >
          Agent mode
        </button>
      </div>
      {compare && (
        <div className="panel">
          <div className="between">
            <h2>Compare assessments</h2>
            <button onClick={refresh}>Refresh assessments</button>
          </div>
          <p>
            Your answers stay separate. An assessor commits its view before
            comparison. Choose evidence sources in Settings.
            {!model
              ? " Model coaching is off. You can still use an external assessor."
              : ""}
          </p>
          <details>
            <summary>Review ID for your assessor</summary>
            <code>{entry.id}</code>
          </details>
        </div>
      )}
      {questions.map((q, i) => (
        <section
          className={compare && q.type === "rating" ? "panel" : "grid panel"}
          key={q.id}
          id={"q-" + q.id}
        >
          <div>
            <small>
              {i + 1} / {questions.length} · {q.section}
            </small>
            <h2>{q.title}</h2>
            <p>{q.prompt}</p>
            {q.type === "list" && (
              <p className="muted">
                One item per line ·{" "}
                {Array.isArray(draft[q.id] ?? entry.answers[q.id])
                  ? ((draft[q.id] ?? entry.answers[q.id]) as string[]).filter(
                      (s) => String(s).trim(),
                    ).length
                  : 0}{" "}
                of {q.listCount} items
              </p>
            )}
            <fieldset disabled={busy} aria-describedby="editing-version">
              <Field
                {...{ q, entry, notes, annotate, compare }}
                v={draft[q.id] ?? entry.answers[q.id]}
                change={(v, part) => edit(part ? q.id + ":" + part : q.id, v)}
              />
            </fieldset>
          </div>
          {compare && q.type !== "rating" && (
            <Comparison
              year={entry.year}
              review_id={entry.id}
              question_id={q.id}
              human={draft[q.id] ?? entry.answers[q.id]}
            />
          )}
          {!compare && prior.length > 0 && (
            <details
              open={
                focus === q.id ||
                i === 0 ||
                (typeof window !== "undefined" && window.innerWidth > 700)
              }
            >
              <summary>Look back</summary>
              {Array.from(
                new Set([
                  q.id,
                  "dreams",
                  "life_area_goals",
                  "commitment",
                  "word_of_year",
                  "goals",
                  "promises",
                ]),
              ).map(recall)}
            </details>
          )}
        </section>
      ))}
      {Object.entries(entry.answers)
        .filter(([id]) => !questions.some((q) => q.id === id))
        .map(([id, value]) => (
          <section className="panel" key={id} id={"q-" + id}>
            <h2>{id.replaceAll("_", " ")}</h2>
            <p>{display(value)}</p>
          </section>
        ))}
      <div className="bar row">
        <div id="editing-version">
          <ReflectionVersion entry={entry} />
          <DraftStatus draft={form} success="Saved" />
        </div>
        {["save", ...(entry.mode === "deep" ? [] : ["upgrade"]), "finish"].map(
          (action) => (
            <button
              key={action}
              disabled={busy || !!form.conflicts.length}
              aria-describedby="editing-version"
              className={action === "save" ? "primary" : ""}
              onClick={() =>
                submit(action === "finish" ? "save" : action, {
                  id: entry.id,
                  answers: draft,
                  mode: next,
                  ...(action === "finish" ? { completed: true } : {}),
                })
              }
            >
              {action === "upgrade"
                ? entry.successor_id
                  ? "Open " + MODE_INFO[next].name
                  : "Upgrade to " + next
                : action === "save"
                  ? "Save"
                  : "Finish"}
            </button>
          ),
        )}
      </div>
    </>
  );
}
