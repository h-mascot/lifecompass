import { z } from "zod";
import { getQuestionsForMode } from "@/lib/questions";
import {
  LIFE_AREAS,
  MONTHS,
  type Mode,
  type Question,
  type Reflection,
} from "@/lib/types";

const DRAFT_KEY = "life-compass:guest:typed-draft-v1";
const DRAFT_STATE_KEY = "life-compass:guest:typed-draft-key-v1";

const answerValue = z.union([
  z.string(),
  z.array(z.string()),
  z.number(),
  z.record(z.string(), z.string()),
  z.record(z.string(), z.number()),
]);

const draftSchema = z.strictObject({
  version: z.literal(1),
  state: z.enum(["saved", "leaving"]),
  mode: z.enum(["quick", "ok", "deep"]),
  progress: z.number().int().nonnegative(),
  questionId: z.string(),
  year: z.number().int().min(1).max(9999),
  startedAt: z.iso.datetime(),
  responses: z.record(
    z.string(),
    z.strictObject({
      value: answerValue,
      updatedAt: z.iso.datetime(),
    }),
  ),
});

type StoredDraft = z.infer<typeof draftSchema>;
export type GuestDraft = Pick<
  Reflection,
  "mode" | "progress" | "year" | "startedAt" | "responses"
>;
export type SavedDraft = { saved: string; leaving: string };

export function guestDraftAvailable() {
  if (
    process.env.NODE_ENV !== "development" &&
    process.env.NODE_ENV !== "test"
  ) {
    return false;
  }
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function matchesQuestion(
  question: Question,
  value: z.infer<typeof answerValue>,
) {
  switch (question.type) {
    case "list":
      return Array.isArray(value);
    case "rating":
      return (
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([area, rating]) =>
            LIFE_AREAS.some(({ id }) => id === area) &&
            typeof rating === "number" &&
            Number.isInteger(rating) &&
            rating >= 1 &&
            rating <= 10,
        )
      );
    case "calendar":
      return (
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([month, answer]) =>
            MONTHS.some((name) => name === month) && typeof answer === "string",
        )
      );
    default:
      return typeof value === "string";
  }
}

function parseDraft(raw: string, mode: Mode) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = draftSchema.safeParse(parsed);
  if (!result.success || result.data.mode !== mode) return null;
  const draft = result.data;
  const questions = getQuestionsForMode(mode);
  if (questions[draft.progress]?.id !== draft.questionId) return null;
  for (const [id, { value }] of Object.entries(draft.responses)) {
    const question = questions.find((item) => item.id === id);
    if (!question || !matchesQuestion(question, value)) return null;
  }
  return draft;
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string) {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importDraftKey(encodedKey: string) {
  const rawKey = fromBase64(encodedKey);
  if (!rawKey || rawKey.length !== 32) return null;
  return crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptStoredDraft(key: CryptoKey, plaintext: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return JSON.stringify({ v: 2, iv: toBase64(iv), ct: toBase64(new Uint8Array(ciphertext)) });
}

function parseStoredWrapper(raw: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { v, iv, ct } = parsed as Record<string, unknown>;
  if (v !== 2 || typeof iv !== "string" || typeof ct !== "string") return null;
  const ivBytes = fromBase64(iv);
  const dataBytes = fromBase64(ct);
  if (!ivBytes || !dataBytes) return null;
  return { iv: ivBytes, data: dataBytes };
}

async function decryptStoredDraft(raw: string, encodedKey: string) {
  try {
    const wrapper = parseStoredWrapper(raw);
    const key = wrapper ? await importDraftKey(encodedKey) : null;
    if (!wrapper || !key) return null;
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: wrapper.iv },
      key,
      wrapper.data,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return null;
  }
}

function readStoredDraftKey() {
  const state: unknown = window.history.state;
  if (!state || typeof state !== "object") return null;
  const value = (state as Record<string, unknown>)[DRAFT_STATE_KEY];
  return typeof value === "string" ? value : null;
}

function rememberDraftKey(encodedKey: string) {
  const state = window.history.state;
  window.history.replaceState(
    {
      ...(state && typeof state === "object" ? state : {}),
      [DRAFT_STATE_KEY]: encodedKey,
    },
    "",
  );
}

function forgetDraftKey() {
  const state = window.history.state;
  if (!state || typeof state !== "object" || !(DRAFT_STATE_KEY in state)) return;
  const next: Record<string, unknown> = { ...state };
  delete next[DRAFT_STATE_KEY];
  try {
    window.history.replaceState(next, "");
  } catch {
    // A failed history write must not fail the draft take.
  }
}

export function forgetGuestDraftKey() {
  forgetDraftKey();
}

function isGuestDocumentReload() {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    if (entry?.type !== "reload" || window.opener !== null) return false;

    const documentUrl = new URL(entry.name);
    return (
      documentUrl.origin === window.location.origin &&
      documentUrl.pathname === window.location.pathname &&
      documentUrl.search === window.location.search
    );
  } catch {
    return false;
  }
}

export function clearStoredGuestDraft() {
  window.sessionStorage.removeItem(DRAFT_KEY);
  if (window.sessionStorage.getItem(DRAFT_KEY) !== null) {
    throw new Error("Guest draft still present after removal");
  }
}

export async function saveGuestDraft(reflection: Reflection): Promise<SavedDraft> {
  const { mode, progress, year, startedAt, responses } = reflection;
  const draft: StoredDraft = {
    version: 1,
    state: "saved",
    mode,
    progress,
    questionId: getQuestionsForMode(mode)[progress]?.id ?? "",
    year,
    startedAt: startedAt.toISOString(),
    responses: Object.fromEntries(
      Object.entries(responses).map(([id, response]) => [
        id,
        { value: response.value, updatedAt: response.updatedAt.toISOString() },
      ]),
    ),
  };
  const saved = JSON.stringify(draft);
  if (!parseDraft(saved, mode)) throw new Error("Invalid guest draft");
  const leaving = JSON.stringify({ ...draft, state: "leaving" });

  const encodedKey = toBase64(crypto.getRandomValues(new Uint8Array(32)));
  const key = await importDraftKey(encodedKey);
  if (!key) throw new Error("Guest draft key could not be created");
  const savedWrapper = await encryptStoredDraft(key, saved);
  const leavingWrapper = await encryptStoredDraft(key, leaving);

  window.sessionStorage.setItem(DRAFT_KEY, savedWrapper);
  try {
    rememberDraftKey(encodedKey);
  } catch (error) {
    // A failed rollback must not mask the key-write failure.
    try {
      clearStoredGuestDraft();
    } catch {
      // Leave the surfaced error untouched either way.
    }
    throw error;
  }
  return { saved: savedWrapper, leaving: leavingWrapper };
}

export function prepareGuestDraftForReload(draft: SavedDraft, cached: boolean) {
  if (window.sessionStorage.getItem(DRAFT_KEY) !== draft.saved) return;
  // Opener copies made while the source is active only receive the saved state.
  if (cached) {
    clearStoredGuestDraft();
    forgetDraftKey();
  } else {
    window.sessionStorage.setItem(DRAFT_KEY, draft.leaving);
  }
}

export async function takeGuestDraft(
  mode: Mode | null,
): Promise<GuestDraft | "discarded" | null> {
  const raw = window.sessionStorage.getItem(DRAFT_KEY);
  if (raw === null) return null;

  try {
    // Remove the stored copy before offering to reveal anything in the editor.
    clearStoredGuestDraft();
    if (!mode || !isGuestDocumentReload()) return "discarded";

    const encodedKey = readStoredDraftKey();
    const plaintext = encodedKey
      ? await decryptStoredDraft(raw, encodedKey)
      : null;
    const draft = plaintext ? parseDraft(plaintext, mode) : null;
    if (draft?.state !== "leaving") return "discarded";

    return {
      mode: draft.mode,
      progress: draft.progress,
      year: draft.year,
      startedAt: new Date(draft.startedAt),
      responses: Object.fromEntries(
        Object.entries(draft.responses).map(([questionId, response]) => [
          questionId,
          {
            questionId,
            value: response.value,
            updatedAt: new Date(response.updatedAt),
          },
        ]),
      ),
    };
  } finally {
    forgetDraftKey();
  }
}
