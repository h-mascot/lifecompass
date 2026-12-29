import type { CoachingRecord } from "./agent/coaching";
import type { Mode, ReflectionPeriod } from "./types";
export type Entry = {
  id: string;
  year: number;
  period: ReflectionPeriod;
  period_label?: string;
  mode: Mode;
  answers: Record<string, unknown>;
  upgraded_from?: string;
  progress: number;
  completed: boolean;
};
export type Answer = {
  reflection_id: string;
  question_id: string;
  value: unknown;
};
export type Journal = {
  coaching_records?: CoachingRecord[];
  reflections: Entry[];
  responses: Answer[];
  achievements: { type: string }[];
  profiles: { full_name?: string }[];
};
export function entries(data: Journal) {
  return data.reflections.map((r) => ({
    ...r,
    answers: Object.fromEntries(
      data.responses
        .filter((a) => a.reflection_id === r.id)
        .map((a) => [a.question_id, a.value]),
    ),
  }));
}
export function display(v: unknown): string {
  if (Array.isArray(v)) return v.map(display).join("\n");
  if (v && typeof v === "object")
    return Object.entries(v)
      .map(([key, val]) => key.replaceAll("_", " ") + ": " + display(val))
      .join("\n");
  return String(v ?? "");
}
