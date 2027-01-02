"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { broadcastGuestIdentityChange } from "@/lib/guest-identity-signal";

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// The owner already confirmed leaving. Keep protection through the logout
// request (it can fail), but don't prompt again after the session is gone.
export function exitAfterLogout() {
  window.removeEventListener("beforeunload", warn);
  broadcastGuestIdentityChange();
  location.replace("/auth");
}

type Registry = {
  register: (key: string) => () => void;
  pending: boolean;
  hasDraft: (scope: string) => boolean;
  mayLeave: (scope?: string, question?: string) => boolean;
};
const Drafts = createContext<Registry | null>(null);
export function useDrafts() {
  const registry = useContext(Drafts);
  if (!registry) throw Error("DraftProvider is missing");
  return registry;
}

// Multiple editors can be open on the same screen. Saving one must never
// remove another editor's navigation or reload protection.
export function DraftProvider({ children }: { children: ReactNode }) {
  const [keys, setKeys] = useState<string[]>([]);
  const register = useCallback((key: string) => {
    setKeys((old) => [...old, key]);
    return () => setKeys((old) => old.filter((k) => k !== key));
  }, []);
  const pending = keys.length > 0;
  useLayoutEffect(() => {
    if (!pending) return;
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);
  const hasDraft = (scope: string) => keys.some((key) => key.startsWith(scope));
  function mayLeave(
    scope = "",
    question = "Leave without saving your changes?",
  ) {
    return !hasDraft(scope) || window.confirm(question);
  }
  return (
    <Drafts.Provider value={{ register, pending, hasDraft, mayLeave }}>
      {children}
    </Drafts.Provider>
  );
}

// Journal fields include lists, calendars and rating maps. Map order is
// immaterial, list order is significant. Normalize sets at the form boundary.
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const fields = Object.keys(left);
  return (
    fields.length === Object.keys(b).length &&
    fields.every((k) => Object.hasOwn(b, k) && equal(left[k], right[k]))
  );
}

export function useDraft<T extends Record<string, unknown>>(
  key: string,
  saved: T,
  initial: Partial<T> = {},
) {
  const { register } = useDrafts();
  const fresh = { key, edits: initial, baseline: saved, confirmed: false };
  const [state, set] = useState(fresh);
  // Reset before rendering the next record, even for in-place selectors.
  const record = state.key === key ? state : fresh;
  if (state.key !== key) set(fresh);
  // A sibling save or assessment refresh can bring in newer data. Retain
  // the original for each edit until the writer explicitly resolves it.
  const changes: Partial<T> = {};
  const conflicts: Conflict[] = [];
  for (const field in record.edits) {
    const mine = record.edits[field];
    if (equal(mine, saved[field])) continue;
    changes[field] = mine;
    if (!equal(record.baseline[field], saved[field]))
      conflicts.push({ field, mine, latest: saved[field] });
  }
  // Once a refresh confirms a matching edit, do not resurrect it if
  // another writer changes that control again.
  if (
    state.key === key &&
    Object.keys(changes).length !== Object.keys(record.edits).length
  )
    set({ ...record, edits: changes });
  const dirty = Object.keys(changes).length > 0;
  useLayoutEffect(() => {
    if (dirty) return register(key);
  }, [dirty, key, register]);

  function edit(fields: Partial<T>) {
    const edits = { ...changes, ...fields };
    const baseline = { ...record.baseline };
    for (const field in fields) {
      if (!Object.hasOwn(changes, field)) baseline[field] = saved[field];
      if (equal(fields[field], saved[field])) delete edits[field];
    }
    set({ key, edits, baseline, confirmed: false });
  }
  function resolve(field: string, keepMine: boolean) {
    const edits = { ...changes };
    if (!keepMine) delete edits[field];
    const baseline = { ...record.baseline, [field]: saved[field] };
    set({ key, edits, baseline, confirmed: false });
  }
  // Call only after the write and authoritative readback both succeed.
  function clear(confirmed: boolean, nextKey = key) {
    set((old) =>
      old.key === key ? { ...old, key: nextKey, edits: {}, confirmed } : old,
    );
  }
  return {
    values: { ...saved, ...changes },
    changes,
    conflicts,
    resolve,
    dirty,
    edit,
    commit: (nextKey?: string) => clear(true, nextKey),
    // Moving to a successor preserves both the edits and their originals.
    // Its current values can then surface ordinary field conflicts.
    retarget: (nextKey: string) => set({ ...record, key: nextKey }),
    discard: () => clear(false),
    confirmed: !dirty && record.confirmed,
  };
}

type Conflict = { field: string; mine: unknown; latest: unknown };
export type ConflictState = {
  conflicts: Conflict[];
  resolve: (field: string, keepMine: boolean) => void;
};
export function DraftConflicts({
  draft,
  label,
  format,
  busy,
}: {
  draft: ConflictState;
  label: (field: string) => string;
  format?: (field: string, value: unknown) => string | undefined;
  busy: boolean;
}) {
  const first = draft.conflicts[0]?.field;
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!first) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "center" });
  }, [first]);
  if (!first) return null;
  const describe = (field: string, v: unknown) =>
    format?.(field, v) ||
    (Array.isArray(v) ? v.join("\n") : String(v ?? "")) ||
    "Empty";
  return (
    <section className="draftConflict" role="alert" tabIndex={-1} ref={panel}>
      <h2>Changed elsewhere</h2>
      <p>Choose which version to keep. Save when you’re ready.</p>
      {draft.conflicts.map(({ field, latest, mine }) => (
        <div
          key={field}
          className="rule"
          role="group"
          aria-label={label(field)}
        >
          <strong>{label(field)}</strong>
          <div className="grid pair">
            <div>
              <small>Saved elsewhere</small>
              <p>{describe(field, latest)}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => draft.resolve(field, false)}
              >
                Use saved
              </button>
            </div>
            <div>
              <small>Your draft</small>
              <p>{describe(field, mine)}</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => draft.resolve(field, true)}
              >
                Keep my edit
              </button>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

export function DraftStatus({
  draft,
  exists,
  success,
  idle = "",
}: {
  draft: { dirty: boolean; confirmed: boolean };
  exists?: boolean;
  success?: string;
  idle?: string;
}) {
  return (
    <span role="status" className={draft.dirty ? "draftStatus" : "muted"}>
      {draft.dirty
        ? "Unsaved changes"
        : draft.confirmed && success
          ? success
          : exists
            ? "Saved · editable"
            : idle}
    </span>
  );
}
