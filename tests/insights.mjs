import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";
const { analyze, ratings } = createRequire(import.meta.url)(
  process.env.INSIGHTS_MODULE,
);
const rows = [
  {
    id: "a",
    year: 2024,
    period: "year_end",
    answers: {
      dreams: ["Run a marathon", "Write a book"],
      commitment: "Write a book",
      challenges: ["Stress"],
      life_areas_past: { personal_growth: 5 },
    },
  },
  {
    id: "b",
    year: 2025,
    period: "q1",
    answers: {
      accomplishments: ["Ran a marathon", "Never managed to write a book"],
      challenges: ["Stress"],
      life_areas_past: { personal_growth: 6 },
    },
  },
  {
    id: "c",
    year: 2025,
    period: "mid_year",
    answers: { life_areas_past: { personal_growth: 9, work_career: 11 } },
  },
];
test("distinct goals, negative outcomes, missing years and source identities", () => {
  const report = analyze(rows, 2025);
  assert.equal(report.rate, 50);
  assert.equal(report.evidence.length, 2);
  assert.equal(report.evidence[0].goal.entry.id, "a");
  assert.equal(report.evidence[0].hit.entry.id, "b");
  assert.equal(report.evidence[1].hit, undefined);
  assert.equal(analyze(rows, 2024).rate, null);
  assert.equal(analyze(rows, 2026).rate, null);
});
test("domain averages skip missing or invalid ratings and unresolved themes require persistence", () => {
  assert.deepEqual(ratings(rows, 2025), [
    7.5,
    null,
    null,
    null,
    null,
    null,
    null,
  ]);
  const stress = (history) =>
    analyze(history, 2025).recurring.find((t) => t.term === "stress");
  assert.equal(stress(rows).unresolved, true);
  assert.equal(stress([{ ...rows[0], year: 2022 }, rows[1]]).unresolved, false);
  assert.equal(
    stress([
      ...rows,
      { year: 2025, answers: { accomplishments: "Reduced stress" } },
    ]).unresolved,
    false,
  );
});
