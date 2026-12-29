import type { ReviewData } from "./review-options";
import type { Plan } from "./plan";
import { entries, display, Journal } from "./journal";
import { QUESTIONS } from "./questions";
import { PERIOD_INFO } from "./types";
import type { CoachingRecord } from "./agent/coaching";
export function markdown(
  data: Journal & {
    coaching_records?: CoachingRecord[];
    answer_history?: unknown[];
    value_history?: unknown[];
    agent_review?: ReviewData;
  },
  plan?: Plan,
) {
  return [
    "# Life Compass",
    ...entries(data).map((r) =>
      [
        "## " +
          r.year +
          " · " +
          (r.period_label || PERIOD_INFO[r.period].name) +
          " · " +
          r.mode,
        ...Object.entries(r.answers).map(
          ([key, value]) =>
            "### " +
            (QUESTIONS.find((q) => q.id === key)?.title ?? key) +
            "\n\n" +
            display(value),
        ),
      ].join("\n\n"),
    ),
    ...(plan
      ? [
          "## Purpose",
          plan.purpose,
          "## Longer aims",
          ...plan.aims.map((a) => a.horizon + " · " + a.title + "\n\n" + a.why),
          "## Goals",
          ...plan.goals.map((g) =>
            [
              g.period,
              g.title,
              g.measure,
              g.targetPerWeek ? g.targetPerWeek + " per week" : "",
              plan.aims.find((a) => a.id === g.aimId)?.title,
              plan.goals.find((y) => y.id === g.parentId)?.title,
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          "## Days",
          ...plan.days.map((d) =>
            [
              d.date,
              d.did,
              d.note,
              ...plan.goals
                .filter((g) => d.goalIds.includes(g.id))
                .map((g) => g.title),
              d.energy ? "Energy " + d.energy + "/5" : "",
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          "## Reviews",
          ...plan.reviews.map((r) =>
            [r.period, r.reflection, r.next].join("\n\n"),
          ),
          "## Commitment checks",
          ...plan.proposals.map((a) =>
            [a.date, a.text, a.model && a.verdict, a.reason, ...a.evidence]
              .filter(Boolean)
              .join(" · "),
          ),
          "## Coaching decisions",
          ...plan.decisions.map((d) =>
            [d.date, d.status, d.text, d.nextStep, ...d.evidence]
              .filter(Boolean)
              .join(" · "),
          ),
        ]
      : []),
    ...(data.agent_review
      ? [
          "## Rating context",
          ...data.agent_review.contexts.map((c) =>
            [
              c.year,
              c.question_id,
              ...(c.area_id ? [c.area_id] : []),
              c.context,
            ].join(" · "),
          ),
          "## Agent performance",
          ...data.agent_review.performance.map((r) =>
            [r.year, r.agent_name, display(r.answers)].join(" · "),
          ),
          "## Assessments",
          ...data.agent_review.assessments.map((a) =>
            [
              a.year,
              a.review_id || a.agent_name,
              a.question_id,
              a.area_id,
              a.author,
              "Revision " + a.revision,
              a.independent ? "Independent" : "Not independent",
              display(a.answer),
              a.reasoning,
              display(a.citations),
            ]
              .filter(Boolean)
              .join(" · "),
          ),
          "## Review sources",
          display(data.agent_review.sources),
          display(data.agent_review.evidence),
        ]
      : []),
    "## Achievements",
    ...data.achievements.map((a) => a.type),
    ...(data.coaching_records?.length
      ? [
          "## Coaching records",
          ...data.coaching_records.map(({ title, body, ...metadata }) =>
            [`### ${title}`, body, display(metadata)].join("\n\n"),
          ),
        ]
      : []),
    ...(data.value_history?.length
      ? [
          "## Plan and context values replaced by agents",
          ...data.value_history.map((row) =>
            JSON.stringify(row, null, 2).replace(/^/gm, "    "),
          ),
        ]
      : []),
    ...(data.answer_history?.length
      ? [
          "## Answers replaced by agents",
          ...data.answer_history.map((row) =>
            JSON.stringify(row, null, 2).replace(/^/gm, "    "),
          ),
        ]
      : []),
  ].join("\n\n");
}
