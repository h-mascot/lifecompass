import { display, type Entry } from "@/lib/journal";
import { QUESTIONS } from "@/lib/questions";
import type { ReviewData } from "@/lib/review-options";
import { LIFE_AREAS, MONTHS } from "@/lib/types";
import { useDraft } from "./Drafts";

type Note = ReviewData["contexts"][number];
const contextKey = (q: string, area?: string | null) =>
  "context:" + q + ":" + (area ?? "");

// Track each editable control separately, including when a conflict or an
// assessment refresh brings in newer values for the rest of the journal.
export function useJournalDraft(entry?: Entry, reviews?: ReviewData) {
  const saved: Record<string, unknown> = {};
  const labels: Record<string, string> = {};
  for (const q of QUESTIONS) {
    const v = entry?.answers[q.id];
    if (q.type === "calendar" || q.type === "rating") {
      const values = v as Record<string, unknown> | undefined;
      const parts =
        q.type === "calendar"
          ? MONTHS.map((name) => ({ id: name, name }))
          : LIFE_AREAS;
      for (const { id, name } of parts) {
        const field = q.id + ":" + id;
        saved[field] = values?.[id] ?? "";
        labels[field] = name;
        if (q.type === "rating") {
          saved[contextKey(q.id, id)] = "";
          labels[contextKey(q.id, id)] = name + " context · " + entry?.year;
        }
      }
    } else {
      saved[q.id] = q.type === "list" ? display(v).split("\n") : (v ?? "");
      labels[q.id] = q.title;
      saved[contextKey(q.id)] = "";
      labels[contextKey(q.id)] = q.title + " context · " + entry?.year;
    }
  }
  for (const n of reviews?.contexts ?? []) {
    if (n.year === entry?.year) {
      saved[contextKey(n.question_id, n.area_id)] = n.context;
      labels[contextKey(n.question_id, n.area_id)] =
        (n.area_id
          ? LIFE_AREAS.find((a) => a.id === n.area_id)?.name + " context · "
          : QUESTIONS.find((q) => q.id === n.question_id)?.title +
            " context · ") + entry?.year;
    }
  }
  const form = useDraft("journal:" + (entry?.id ?? ""), saved);
  const answers: Record<string, unknown> = {};
  const expected: Record<string, unknown> = {};
  const notes: (Note & { expected: string })[] = [];
  for (const [field, value] of Object.entries(form.changes)) {
    const [key, part, area] = field.split(":");
    if (key === "context" && entry) {
      notes.push({
        year: entry.year,
        question_id: part,
        area_id: area || null,
        context: String(value),
        expected: String(saved[field] ?? ""),
      });
    } else {
      expected[key] = entry?.answers[key] ?? null;
      answers[key] = part
        ? { ...((answers[key] ?? expected[key]) as object), [part]: value }
        : value;
    }
  }
  function annotate(note: Note) {
    const key = contextKey(note.question_id, note.area_id);
    form.edit({ [key]: note.context });
  }
  return { form, answers, notes, annotate, expected, labels };
}
