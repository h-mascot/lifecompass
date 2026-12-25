"use client";
import { useMemo, useState } from "react";
import type { Entry } from "@/lib/journal";
import { analyze, ratings, type Source } from "@/lib/insights";
import { PERIOD_INFO } from "@/lib/types";
import { QUESTIONS } from "@/lib/questions";
const axes = [
  "Growth",
  "Career",
  "Health",
  "Relationships",
  "Joy",
  "Finance",
  "Purpose",
];
const colors = [
  "#126459",
  "#ad492a",
  "#5f58a5",
  "#89620c",
  "#3370a1",
  "#933971",
];
function point(i: number, r: number) {
  const a = (i * 2 * Math.PI) / axes.length;
  return { x: 180 + Math.sin(a) * r, y: 148 - Math.cos(a) * r };
}
function polygon(values: number[]) {
  return values
    .map((n, i) => {
      const p = point(i, n * 11);
      return p.x + "," + p.y;
    })
    .join(" ");
}
function Radar({
  series,
}: {
  series: { year: number; scores: (number | null)[]; color: string }[];
}) {
  return (
    <svg
      viewBox="0 0 360 280"
      width="100%"
      role="img"
      aria-label="Life balance radar"
      style={{ maxWidth: 460, display: "block", margin: "auto" }}
    >
      {[2, 4, 6, 8, 10].map((n) => (
        <polygon
          key={n}
          points={polygon(axes.map(() => n))}
          fill="none"
          stroke="#c8d3cc"
        />
      ))}
      {axes.map((label, i) => {
        const { x, y } = point(i, 110);
        return (
          <g key={label}>
            <line x1={180} y1={148} x2={x} y2={y} stroke="#c8d3cc" />
            <text
              {...point(i, 135)}
              textAnchor="middle"
              fontSize="13"
              dominantBaseline="middle"
              fill="currentColor"
            >
              {label}
            </text>
          </g>
        );
      })}
      {series.map(({ year, color, scores }) => (
        <g key={year}>
          {scores.every((n): n is number => n !== null) && (
            <polygon
              points={polygon(scores)}
              stroke={color}
              strokeWidth="2"
              fill={color}
              fillOpacity=".09"
            />
          )}
          {scores.map(
            (v, i) =>
              v !== null && (
                <circle
                  key={i}
                  cx={point(i, v * 11).x}
                  cy={point(i, v * 11).y}
                  r="4"
                  fill={color}
                >
                  <title>
                    {year} · {axes[i]} · {v}/10
                  </title>
                </circle>
              ),
          )}
        </g>
      ))}
    </svg>
  );
}

export default function Insights({
  rows,
  open,
}: {
  rows: Entry[];
  open: (id: string, q: string) => void;
}) {
  const years = Array.from(new Set(rows.map((r) => r.year))).sort(
    (a, b) => b - a,
  );
  const [selected, setSelected] = useState(years[0]);
  const year = years.includes(selected) ? selected : years[0];
  const [comparisons, setComparisons] = useState<number[] | null>(null);
  const visible = comparisons ?? years.filter((y) => y < year).slice(0, 2);
  const chosen = [year, ...visible.filter((y) => y !== year)];
  const series = chosen.map((y, i) => ({
    year: y,
    scores: ratings(rows, y),
    color: colors[i],
  }));
  const previous = ratings(rows, year - 1);
  const deltas = series[0].scores.map((score, i) => {
    const before = previous[i];
    return score === null || before === null
      ? null
      : Math.round((score - before) * 10) / 10;
  });
  const shift = deltas
    .map((diff, i) => ({ diff, i }))
    .filter((d) => d.diff !== null)
    .sort((a, b) => Math.abs(b.diff ?? 0) - Math.abs(a.diff ?? 0))[0];
  const { word, outcomes, evidence, rate, count, recurring } = useMemo(
    () => analyze(rows, year),
    [rows, year],
  );
  if (!years.length)
    return (
      <section className="panel">
        <h2>State of Me</h2>
        <p>Start a reflection to see your words and ratings here.</p>
      </section>
    );
  function source(s: Source) {
    const prompt =
      QUESTIONS.find((q) => q.id === s.question)?.title ?? s.question;
    return (
      <button className="source" onClick={() => open(s.entry.id, s.question)}>
        {s.text}
        <small>
          {s.entry.year} · {PERIOD_INFO[s.entry.period].name} · {prompt} ↗
        </small>
      </button>
    );
  }
  function patterns(unresolved: boolean) {
    const list = recurring.filter((t) => !unresolved || t.unresolved);
    return list.length ? (
      list.map((t) => {
        const examples = unresolved
          ? t.friction.filter((s) => s.entry.year >= year - 1)
          : t.sources;
        return (
          <details key={t.term}>
            <summary>
              <strong>{t.term}</strong> · {examples.length} mentions ·{" "}
              {unresolved ? year - 1 + "–" + year : t.years.join(", ")}
            </summary>
            {examples.map((s, i) => (
              <div key={i}>{source(s)}</div>
            ))}
          </details>
        );
      })
    ) : (
      <p>No matching patterns yet.</p>
    );
  }
  function signed(n: number | null) {
    return n === null ? "—" : (n > 0 ? "+" : "") + n;
  }
  return (
    <div className="report">
      <div className="row no-print">
        <label>
          Report year{" "}
          <select
            aria-label="Report year"
            value={year}
            onChange={(e) => {
              setSelected(Number(e.target.value));
              setComparisons(null);
            }}
          >
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </label>
        <button onClick={() => window.print()}>Print State of Me / PDF</button>
      </div>
      <div className="grid">
        <section className="panel">
          <small>PRIVATE · {year}</small>
          <h2>State of Me</h2>
          <h3>Word of the year</h3>
          {word ? (
            <div className="word">{source(word)}</div>
          ) : (
            <p>No word chosen.</p>
          )}
          <h3>Top wins</h3>
          {outcomes.length ? (
            outcomes.slice(0, 3).map((s, i) => <div key={i}>{source(s)}</div>)
          ) : (
            <p>No outcomes recorded.</p>
          )}
          <h3>Follow-through</h3>
          {rate === null ? (
            <p>
              Add goals from {year - 1} and outcomes from {year} to compare.
            </p>
          ) : (
            <p>
              <strong className="metric">{rate}%</strong> · {count} of{" "}
              {evidence.length} goals matched
            </p>
          )}
          <h3>Key shift</h3>
          <p>
            {shift
              ? shift.diff === 0
                ? "Comparable ratings held steady."
                : axes[shift.i] +
                  " " +
                  signed(shift.diff) +
                  " points since " +
                  (year - 1)
              : "Rate the same area in consecutive years to see a shift."}
          </p>
        </section>
        <section className="panel">
          <h2>Life balance</h2>
          <p className="muted">
            Average ratings out of 10 across check-ins. Gaps mean no rating.
          </p>
          <div className="row no-print">
            {years.map((y) => (
              <button
                key={y}
                aria-label={"Compare " + y}
                aria-pressed={chosen.includes(y)}
                disabled={y === year}
                style={
                  chosen.includes(y)
                    ? {
                        background: series[chosen.indexOf(y)].color,
                        color: "white",
                        opacity: 1,
                      }
                    : undefined
                }
                onClick={() =>
                  setComparisons(
                    visible.includes(y)
                      ? visible.filter((n) => n !== y)
                      : [y, ...visible].slice(0, colors.length - 1),
                  )
                }
              >
                {y}
              </button>
            ))}
          </div>
          <Radar series={series} />
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Area</th>
                  {series.map((s) => (
                    <th key={s.year} style={{ color: s.color }}>
                      {s.year}
                    </th>
                  ))}
                  <th>Δ vs {year - 1}</th>
                </tr>
              </thead>
              <tbody>
                {axes.map((a, i) => (
                  <tr key={a}>
                    <th>{a}</th>
                    {series.map((s) => (
                      <td key={s.year}>{s.scores[i] ?? "—"}</td>
                    ))}
                    <td>{signed(deltas[i])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <section className="panel no-print">
        <h2>Goal evidence</h2>
        <p>
          Each distinct goal from {year - 1} counts once. All its keywords must
          appear together in a {year} win, best moment or wise decision. Common
          filler words and simple negations are excluded. A text match is a
          clue, not proof of completion.
        </p>
        {evidence.map(({ goal, hit }, i) => (
          <div key={i} className="grid pair">
            {source(goal)}
            {hit ? source(hit) : <p className="muted">No matching outcome</p>}
          </div>
        ))}
      </section>
      <div className="grid no-print">
        <section className="panel">
          <h2>Recurring themes</h2>
          <p>
            Keywords across two or more years through {year}, ranked by years
            and mentions.
          </p>
          {patterns(false)}
        </section>
        <section className="panel">
          <h2>Unresolved patterns</h2>
          <p>
            Goals or challenges with shared keywords in {year - 1} and {year}{" "}
            without a corresponding outcome mention in {year}. Check your
            entries for context.
          </p>
          {patterns(true)}
        </section>
      </div>
      <style jsx global>{`
        .report {
          display: grid;
          grid-template-columns: minmax(0, 1fr);
          gap: 1.2rem;
          overflow-wrap: anywhere;
        }
        .report .panel,
        .report .grid,
        .report .grid > * {
          min-width: 0;
        }
        .report .source {
          background: transparent;
          color: #155951;
          border: 0;
          display: block;
          text-align: left;
          padding: 0.45rem 0;
          line-height: 1.35;
          width: 100%;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          font-weight: 500;
        }
        .report .source:hover {
          text-decoration: underline;
        }
        .report .source small {
          font: normal 0.78rem/1.5 system-ui;
          display: block;
          color: #58685f;
        }
        .report .word .source,
        .report .metric {
          font:
            italic 2.4rem Georgia,
            serif;
          color: #a34321;
        }
        .report h3 {
          margin: 1rem 0 0.25rem;
        }
        .report .pair,
        .report details {
          border-top: 1px solid #d8ded7;
        }
        .report summary {
          cursor: pointer;
          padding: 0.8rem 0.1rem;
        }
        .report table {
          width: 100%;
          font-size: 0.85rem;
          border-collapse: collapse;
          font-variant-numeric: tabular-nums;
        }
        .report th,
        .report td {
          padding: 0.35rem 0.2rem;
          text-align: right;
          border-bottom: 1px solid #d8ded7;
        }
        .report th:first-child {
          text-align: left;
        }
        @media print {
          .report .grid {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 1rem;
          }
          .report .no-print {
            display: none !important;
          }
          .report button.source {
            display: block !important;
          }
          .report .panel {
            padding: 0.5rem;
            box-shadow: none;
          }
          .report table {
            font-size: 9pt;
          }
          .report {
            font-size: 10pt;
          }
        }
      `}</style>
    </div>
  );
}
