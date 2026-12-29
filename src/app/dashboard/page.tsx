"use client";
import { DraftProvider, useDrafts, exitAfterLogout } from "@/components/Drafts";
import { ReviewProvider } from "@/components/AgentReview";
import type { ReviewData } from "@/lib/review-options";
import { useEffect, useState } from "react";
import { api, EditConflict } from "@/lib/client";
import {
  display,
  entries,
  hasContent,
  reflectionProgress,
  type Answer,
  type Entry,
  type Journal,
} from "@/lib/journal";
import { MODE_INFO, PERIOD_INFO } from "@/lib/types";
import { QUESTIONS } from "@/lib/questions";
import Editor, { ReflectionVersion } from "@/components/Editor";
import Insights from "@/components/Insights";
import AgentSettings from "@/components/AgentSettings";
function highlight(value: string, q: string) {
  const terms = q.match(/[\p{L}\p{N}]+/gu);
  return terms
    ? value
        .split(new RegExp("(" + terms.join("|") + ")", "ig"))
        .map((t, i) => (i % 2 ? <mark key={i}>{t}</mark> : t))
    : value;
}
import { Frame, mainTabs } from "@/components/Frame";
import Compass from "@/components/Compass";
import type { State } from "@/lib/plan";
import { useJournalDraft } from "@/components/useJournalDraft";

export default function Dashboard() {
  return (
    <DraftProvider>
      <Workspace />
    </DraftProvider>
  );
}

function Workspace() {
  const [data, set] = useState<Journal>(),
    [tab, view] = useState("Today"),
    [historyDays, setHistoryDays] = useState(false),
    [state, setState] = useState<State>(),
    [id, select] = useState(""),
    [focus, point] = useState(""),
    [msg, say] = useState(""),
    [busy, lock] = useState(false);
  const [reviewData, setReviewData] = useState<ReviewData>();
  const all = data ? entries(data) : [];
  const entry = tab === "Write" ? all.find((r) => r.id === id) : undefined;
  const {
    form,
    answers: draft,
    notes,
    annotate,
    expected,
    labels,
  } = useJournalDraft(entry, reviewData);
  const { mayLeave } = useDrafts();
  async function refresh() {
    setReviewData(await api("review-data"));
  }
  async function leave(t: string) {
    if (t === tab) return;
    if (entry && form.dirty) {
      if (!mayLeave("journal:", "Save your changes and leave this reflection?"))
        return;
      if (!(await submit("save", { id, answers: draft }))) return;
    } else if (!mayLeave()) return;
    if (t === "Sign out") await submit("logout", {});
    else go(t);
  }
  const [hits, results] = useState<Answer[]>(),
    [q, term] = useState("");
  useEffect(() => {
    Promise.all([
      api("journal"),
      api("plan"),
      api("review-data"),
      api("coaching-records"),
    ])
      .then(([j, s, reviews, records]) => {
        setReviewData(reviews);
        set({ ...j, coaching_records: records });
        setState(s);
      })
      .catch((e) => say(String(e)));
  }, []);
  useEffect(() => {
    if (tab === "Write" && focus)
      document.getElementById("q-" + focus)?.scrollIntoView();
  }, [focus, tab, id]);
  function go(t: string, daysOnly = false) {
    setHistoryDays(daysOnly);
    view(t);
    say("");
    window.scrollTo(0, 0);
  }
  function open(key: string, question = "") {
    select(key);
    point(question);
    go("Write");
  }
  async function submit(action: string, body: object | string) {
    if (form.conflicts.length) {
      document.querySelector<HTMLElement>(".draftConflict")?.focus();
      return;
    }
    if (
      action === "upgrade" &&
      !entry?.successor_id &&
      !mayLeave(
        "journal:",
        "Save these changes in the upgraded reflection? The earlier version will keep its original answers.",
      )
    )
      return;
    lock(true);
    say("");
    try {
      if (action === "save" || action === "upgrade") {
        for (const q of QUESTIONS) {
          const value = draft[q.id];
          if (
            q.type === "list" &&
            Array.isArray(value) &&
            value.length > q.listCount!
          )
            throw Error(
              q.title +
                " accepts up to " +
                q.listCount +
                " lines. Your draft is still here.",
            );
        }
      }
      if (
        (action === "save" || action === "upgrade") &&
        typeof body !== "string"
      )
        body = { ...body, expected, contexts: notes };
      const result = await api(action, body);
      if (action === "logout") {
        exitAfterLogout();
        return;
      }
      if (
        result.reused &&
        !mayLeave(
          "journal:",
          "Open the existing upgrade without saving your changes?",
        )
      )
        return;
      const [j, records] = await Promise.all([
        api("journal"),
        api("coaching-records"),
        refresh(),
      ]);
      set({ ...j, coaching_records: records });

      if (action === "import") setState(await api("plan"));
      results(undefined);

      if (action === "import")
        say(
          result.inserted +
            " inserted · " +
            result.conflicts +
            " conflicts merged",
        );
      else if (action === "save") form.commit();
      else open(result.id);
      return true;
    } catch (e) {
      if (e instanceof EditConflict && entry && data) {
        try {
          const [journal, reviews] = await Promise.all([
            api("journal"),
            api("review-data"),
          ]);
          set({ ...journal, coaching_records: data.coaching_records });
          setReviewData(reviews);
        } catch {
          say(e.message + " Could not load the saved version. Try again.");
        }
      } else say((e as Error).message);
    } finally {
      lock(false);
    }
  }
  if (!data || !state || !reviewData)
    return <p role="status">{msg || "Opening your journal…"}</p>;
  const printable =
    tab === "Print" ? all.filter((r) => hasContent(r.answers)) : [];
  const rows = all.filter((r) => r.is_current);
  const emptyInsights = tab === "Insights" && !rows.length;
  const years = Array.from(new Set(all.map((r) => r.year))).reverse();
  return (
    <ReviewProvider
      data={reviewData}
      model={state.configured && state.optIn}
      refresh={refresh}
    >
      <Frame {...{ tab, busy, leave }}>
        <p className="status" role="status">
          {msg}
        </p>
        {mainTabs.includes(tab) && (
          <Compass
            {...{
              state,
              setState,
              tab,
              historyDays,
              go,
              journal: data,
              busy,
              lock,
              say,
            }}
          />
        )}
        {tab === "Settings" && <AgentSettings />}
        {tab === "Timeline" && (
          <>
            <small>
              Personal archive · {years.length}{" "}
              {years.length === 1 ? "year" : "years"}
            </small>
            <h1>Your timeline</h1>
          </>
        )}
        {tab === "Today" && <h2 className="journalTitle">Yearly journal</h2>}
        {emptyInsights && (
          <>
            <small>Yearly journal</small>
            <h1>Insights</h1>
            <h2>Begin with one reflection</h2>
            <p>
              Your answers will show up here as highlights, patterns and changes
              in your ratings over time.
            </p>
          </>
        )}
        {(tab === "Timeline" || tab === "Today" || emptyInsights) && (
          <StartReflection
            key={tab}
            rows={rows}
            busy={busy}
            start={(values) => {
              if (mayLeave()) void submit("reflections", values);
            }}
          />
        )}
        {tab === "Timeline" && (
          <>
            {!years.length && (
              <p>Choose a year to begin or import an existing journal.</p>
            )}
            {years.map((y) => (
              <section key={y} className="year">
                <h2>{y}</h2>
                <div>
                  {all
                    .filter((r) => r.year === y)
                    .reverse()
                    .map((r) => (
                      <button
                        className="entry"
                        key={r.id}
                        onClick={() => open(r.id)}
                      >
                        <span className="between entryMeta">
                          <span>
                            <strong>
                              {r.period_label || PERIOD_INFO[r.period].name}
                            </strong>{" "}
                            · {MODE_INFO[r.mode].name}
                          </span>
                          <span className="muted">
                            {r.is_current ? (
                              <>
                                <strong>Current version</strong>
                                {" · "}
                                <span>
                                  {r.completed
                                    ? "Complete"
                                    : reflectionProgress(r.mode, r.answers)
                                        .label}
                                </span>
                              </>
                            ) : (
                              "Earlier version · " + r.version_number
                            )}
                          </span>
                        </span>
                        <em>{display(r.answers.word_of_year)}</em>
                      </button>
                    ))}
                </div>
              </section>
            ))}
            <div className="row">
              <a href="/api/export" download>
                Export JSON
              </a>
              <a href="/api/export?format=md" download>
                Export Markdown
              </a>
            </div>
            {data.achievements.map((a) => (
              <p key={a.type}>✧ {a.type.replaceAll("_", " ")}</p>
            ))}
          </>
        )}
        {tab === "Write" && entry && (
          <Editor
            key={id}
            {...{
              entry,
              rows,
              focus,
              submit,
              busy,
              draft,
              edit: (key: string, value: unknown) =>
                form.edit({ [key]: value }),
              form,
              labels,
              notes,
              annotate,
            }}
          />
        )}
        {tab === "Insights" &&
          (emptyInsights ? (
            <button onClick={() => go("Import")}>Import journal</button>
          ) : (
            <Insights rows={rows} open={open} />
          ))}
        {tab === "Search" && (
          <>
            <small>Yearly journal</small>
            <h1>Search reflections</h1>
            <form
              className="panel row"
              onSubmit={async (e) => {
                e.preventDefault();
                const params = new URLSearchParams(
                  new FormData(e.currentTarget) as unknown as Record<
                    string,
                    string
                  >,
                );
                try {
                  lock(true);
                  // An upgrade in another tab can change which version is current.
                  const [matches, journal] = await Promise.all([
                    api("search?" + params),
                    api("journal"),
                  ]);
                  set({ ...journal, coaching_records: data.coaching_records });
                  results(matches);
                  term(params.get("q")!);
                } catch (err) {
                  say(String(err));
                } finally {
                  lock(false);
                }
              }}
            >
              <input name="q" placeholder="Search answers" required />
              <select aria-label="Year" name="year">
                <option value="">Every year</option>
                {years.map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
              <ReflectionFilters search />
              <button disabled={busy} className="primary">
                Find
              </button>
            </form>
            {hits?.length === 0 && (
              <section className="panel">
                <h2>No matching reflections</h2>
                <p>Daily reviews live in History, under Days.</p>
                <button onClick={() => go("History", true)}>
                  View daily history
                </button>
              </section>
            )}
            {hits?.map((a) => {
              const match = all.find((r) => r.id === a.reflection_id);
              if (!match) return null;
              const question = QUESTIONS.find(
                (item) => item.id === a.question_id,
              );
              return (
                <button
                  key={match.id + ":" + a.question_id}
                  className="entry searchHit"
                  onClick={() => open(match.id, a.question_id)}
                >
                  <ReflectionVersion entry={match} />
                  <strong>
                    {question?.title || a.question_id.replaceAll("_", " ")}
                  </strong>
                  <p>{highlight(display(a.value), q)}</p>
                </button>
              );
            })}
          </>
        )}
        {tab === "Import" && (
          <section className="panel">
            <h1>Bring your journal</h1>
            <p>
              Import one account from SQL, JSON or this browser. Matching
              answers and plan entries will be updated. Model consent stays
              private to this account. Export a copy first.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const file = new FormData(e.currentTarget).get(
                  "archive",
                ) as File;
                await submit("import", await file.text());
              }}
            >
              <label>
                Journal file
                <input type="file" name="archive" required />
              </label>
              <button className="primary" disabled={busy}>
                Import file
              </button>
            </form>
            <button
              disabled={busy}
              onClick={() => {
                const raw = localStorage.getItem("lifecompass-storage");
                if (raw) submit("import", raw);
                else say("No local journal found");
              }}
            >
              Import browser data
            </button>
          </section>
        )}
        {tab === "Print" && (
          <>
            <div className={printable.length ? "no-print heading" : ""}>
              <div>
                <small>Yearly journal</small>
                <h1>Print reflections</h1>
              </div>
              {printable.length > 0 && (
                <button className="primary" onClick={() => window.print()}>
                  Print / Save PDF
                </button>
              )}
            </div>
            {!printable.length && (
              <section className="panel">
                <h2>No answers to print yet</h2>
                <p>
                  Save an answer in your yearly journal or import past
                  reflections. You can print your questions and answers together
                  or save them as a PDF.
                </p>
                <div className="row no-print">
                  {rows.length ? (
                    <button
                      className="primary"
                      onClick={() => open(rows[rows.length - 1].id)}
                    >
                      Continue reflection
                    </button>
                  ) : (
                    <button className="primary" onClick={() => go("Timeline")}>
                      Start a reflection
                    </button>
                  )}
                  <button onClick={() => go("Import")}>Import journal</button>
                </div>
              </section>
            )}
            {printable.map((r) => (
              <article key={r.id}>
                <h2>
                  {r.year} · {r.period_label || PERIOD_INFO[r.period].name} ·{" "}
                  {r.mode}
                </h2>
                {Object.entries(r.answers).map(([k, v]) => (
                  <section key={k}>
                    <h3>{QUESTIONS.find((q) => q.id === k)?.title || k}</h3>
                    <p>{display(v)}</p>
                  </section>
                ))}
              </article>
            ))}
          </>
        )}
      </Frame>
    </ReviewProvider>
  );
}

function ReflectionFilters({
  search = false,
  onPeriod,
  current,
}: {
  search?: boolean;
  onPeriod?: (period: string) => void;
  current?: Entry;
}) {
  return (
    <>
      <select
        name="period"
        aria-label="Period"
        onChange={(e) => onPeriod?.(e.target.value)}
        defaultValue={search ? "" : "year_end"}
      >
        {search && <option value="">Every period</option>}
        {Object.entries(PERIOD_INFO).map(([key, p]) => (
          <option key={key} value={key}>
            {p.name}
          </option>
        ))}
      </select>
      {current ? (
        <>
          <input type="hidden" name="mode" value={current.mode} />
          <span className="muted">
            {reflectionProgress(current.mode, current.answers).label}
          </span>
        </>
      ) : (
        <select name="mode" aria-label="Mode">
          {search && <option value="">Every mode</option>}
          {Object.entries(MODE_INFO).map(([key, p]) => (
            <option key={key} value={key}>
              {p.name}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

function StartReflection({
  rows,
  busy,
  start,
}: {
  rows: Entry[];
  busy: boolean;
  start: (values: object) => void;
}) {
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [period, setPeriod] = useState("year_end");
  const current = rows.find(
    (r) => r.year === Number(year) && r.period === period,
  );
  return (
    <form
      className="row panel"
      onSubmit={(e) => {
        e.preventDefault();
        start(Object.fromEntries(new FormData(e.currentTarget)));
      }}
    >
      <input
        name="year"
        aria-label="Year"
        type="number"
        min="1"
        required
        value={year}
        onChange={(e) => setYear(e.target.value)}
      />
      <ReflectionFilters onPeriod={setPeriod} current={current} />
      <button className="primary" disabled={busy}>
        {current
          ? "Resume " + MODE_INFO[current.mode].name
          : "Start reflection"}
      </button>
    </form>
  );
}
