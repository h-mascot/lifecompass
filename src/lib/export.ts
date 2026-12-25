import { entries, display, Journal } from "./journal";
import { QUESTIONS } from "./questions";
import { PERIOD_INFO } from "./types";
export function markdown(data: Journal) {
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
  ].join("\n\n");
}
