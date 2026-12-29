import type { Entry } from "./journal";
import { LIFE_AREAS } from "./types";

const intentions = [
  "dreams",
  "life_area_goals",
  "commitment",
  "goals",
  "promises",
  "resolutions",
];
const reports = [
  "accomplishments",
  "best_moments",
  "wisest_decisions",
  "wins",
  "outcomes",
];
const difficulties = [...intentions, "challenges"];
const stop = new Set(
  "a an and are at as am be by can do for from had has have i in is it me more my of on or our so that the their this to was we were will with year you your want would commit promise goal goals plan dream every just very about going make".split(
    " ",
  ),
);

function terms(line: string) {
  const words = line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return Array.from(
    new Set(
      words
        .filter((w) => !stop.has(w))
        .map((w) => (w === "ran" || w === "running" ? "run" : w)),
    ),
  );
}
function lines(value: unknown): string[] {
  if (typeof value === "string")
    return value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  return value && typeof value === "object"
    ? Object.values(value).flatMap(lines)
    : [];
}
export type Source = {
  entry: Entry;
  question: string;
  text: string;
  words: string[];
};
function matches(goal: Source, report: Source) {
  if (
    /\b(not|never|failed|couldn’t|didn’t|didn't|couldn't|quit|stopped|haven't|haven’t|missed|without|no)\b/i.test(
      report.text,
    )
  )
    return false;
  return (
    goal.words.length > 0 && goal.words.every((w) => report.words.includes(w))
  );
}
export function analyze(rows: Entry[], year: number) {
  const wins = new Set<string>();
  const history = rows
    .filter((r) => r.is_current !== false && r.year <= year)
    .flatMap((entry) =>
      Object.entries(entry.answers).flatMap(([question, value]) =>
        lines(value).map((text) => ({
          entry,
          question,
          text,
          words: terms(text),
        })),
      ),
    )
    .filter(({ entry, question, text }) => {
      if (!reports.includes(question)) return true;
      const key =
        entry.year + ":" + text.normalize().toLowerCase().replace(/\s+/g, " ");
      if (wins.has(key)) return false;
      wins.add(key);
      return true;
    });
  const current = history.filter((s) => s.entry.year === year);
  const outcomes = current.filter((s) => reports.includes(s.question));
  const goals = history.filter(
    (s) => s.entry.year === year - 1 && intentions.includes(s.question),
  );
  const evidence = Array.from(
    new Map(goals.map((s) => [s.text.toLowerCase(), s])).values(),
  ).map((goal) => ({ goal, hit: outcomes.find((o) => matches(goal, o)) }));
  const count = evidence.filter((e) => e.hit).length;
  const rate =
    evidence.length && outcomes.length
      ? Math.round((count / evidence.length) * 100)
      : null;
  const themes = new Map<string, Source[]>();
  for (const s of history)
    for (const w of s.words) {
      if (w.length < 3 || /^\d+$/.test(w)) continue;
      const sources = themes.get(w) ?? [];
      sources.push(s);
      themes.set(w, sources);
    }
  const recurring = Array.from(themes, ([term, sources]) => {
    const years = Array.from(new Set(sources.map((s) => s.entry.year))).sort(
      (a, b) => a - b,
    );
    const friction = sources.filter((s) => difficulties.includes(s.question));
    const repeated =
      friction.some((s) => s.entry.year === year - 1) &&
      friction.some((s) => s.entry.year === year);
    const unresolved =
      repeated &&
      !outcomes.some(
        (s) => s.words.includes(term) && matches({ ...s, words: [term] }, s),
      );
    return { term, sources, years, unresolved, friction };
  })
    .filter((t) => t.years.length > 1)
    .sort(
      (a, b) =>
        b.years.length - a.years.length ||
        b.sources.length - a.sources.length ||
        a.term.localeCompare(b.term),
    );
  const order = { q1: 1, mid_year: 2, year_end: 3 };
  const word = current
    .filter((s) => s.question === "word_of_year")
    .sort((a, b) => order[b.entry.period] - order[a.entry.period])[0];
  return { word, outcomes, evidence, count, rate, recurring };
}
export function ratings(rows: Entry[], year: number) {
  const entries = rows.filter((e) => e.is_current !== false && e.year === year);
  return LIFE_AREAS.map((area) => {
    const scores = entries.flatMap((e) => {
      const value = (
        e.answers.life_areas_past as Record<string, unknown> | undefined
      )?.[area.id];
      const n =
        typeof value === "string" || typeof value === "number"
          ? Number(value)
          : NaN;
      return n >= 1 && n <= 10 ? [n] : [];
    });
    return scores.length
      ? Math.round(
          (scores.reduce((sum, n) => sum + n, 0) * 10) / scores.length,
        ) / 10
      : null;
  });
}
