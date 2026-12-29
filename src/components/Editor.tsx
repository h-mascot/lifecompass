import { Entry, display } from "@/lib/journal";
import { getQuestionsForMode } from "@/lib/questions";
import { LIFE_AREAS, MONTHS, Question } from "@/lib/types";
function Field({
  q,
  v,
  change,
}: {
  q: Question;
  v: unknown;
  change: (v: unknown) => void;
}) {
  if (q.type === "rating" || q.type === "calendar") {
    const obj = (v || {}) as Record<string, string>;
    return (
      <>
        {(q.type === "rating"
          ? LIFE_AREAS
          : MONTHS.map((name) => ({ id: name, name }))
        ).map(({ id, name }) => (
          <label key={id}>
            {name}
            {q.type === "rating" ? (
              <select
                value={obj[id] ?? ""}
                onChange={(e) =>
                  change({ ...obj, [id]: Number(e.target.value) })
                }
              >
                <option disabled value="">
                  Rate 1 to 10
                </option>
                {Array.from({ length: 10 }, (_, i) => (
                  <option key={i}>{i + 1}</option>
                ))}
              </select>
            ) : (
              <input
                value={obj[id] ?? ""}
                onChange={(e) => change({ ...obj, [id]: e.target.value })}
              />
            )}
          </label>
        ))}
      </>
    );
  }
  return (
    <textarea
      rows={5}
      aria-label={q.title}
      placeholder={q.type === "list" ? "One thought per line" : q.placeholder}
      value={display(v)}
      onChange={(e) =>
        change(q.type === "list" ? e.target.value.split("\n") : e.target.value)
      }
    />
  );
}
export default function Editor({
  entry,
  rows,
  focus,
  submit,
  busy,
  draft,
  edit,
}: {
  entry: Entry;
  rows: Entry[];
  focus: string;
  submit: (action: string, body: object) => void;
  busy: boolean;
  draft: Record<string, unknown>;
  edit: (key: string, value: unknown) => void;
}) {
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
      <div className="row">
        <h1>
          {entry.year} · {entry.mode}
        </h1>
        <span>{entry.progress}% saved</span>
      </div>
      {questions.map((q, i) => (
        <section className="grid panel" key={q.id} id={"q-" + q.id}>
          <div>
            <small>
              {i + 1} / {questions.length} · {q.section}
            </small>
            <h2>{q.title}</h2>
            <p>{q.prompt}</p>
            <fieldset disabled={busy}>
              <Field
                q={q}
                v={draft[q.id] ?? entry.answers[q.id]}
                change={(v) => edit(q.id, v)}
              />
            </fieldset>
          </div>
          {prior.length > 0 && (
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
        {["save", ...(entry.mode === "deep" ? [] : ["upgrade"]), "finish"].map(
          (action) => (
            <button
              key={action}
              disabled={busy}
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
                ? "Upgrade to " + next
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
