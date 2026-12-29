import { entries, display, Journal } from "./journal";
import { QUESTIONS } from "./questions";
import { PERIOD_INFO } from "./types";
import type { CoachingRecord } from "./agent/coaching";
export function markdown(
  data: Journal & {
    coaching_records?: CoachingRecord[];
    answer_history?: unknown[];
  },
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
