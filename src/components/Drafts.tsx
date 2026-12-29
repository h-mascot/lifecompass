"use client";

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// The owner already confirmed leaving. Keep protection through the logout
// request (it can fail), but don't prompt again after the session is gone.
export function exitAfterLogout() {
  window.removeEventListener("beforeunload", warn);
  location.replace("/auth");
}

type Registry = {
  register: (key: string) => () => void;
  pending: boolean;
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
  function mayLeave(
    scope = "",
    question = "Leave without saving your changes?",
  ) {
    return (
      !keys.some((key) => key.startsWith(scope)) || window.confirm(question)
    );
  }
  return (
    <Drafts.Provider value={{ register, pending, mayLeave }}>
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
  const fresh = { key, edits: initial, confirmed: false };
  const [state, set] = useState(fresh);
  // Reset before rendering the next record, even for in-place selectors.
  const record = state.key === key ? state : fresh;
  if (state.key !== key) set(fresh);
  const changes: Partial<T> = {};
  for (const field in record.edits) {
    if (!equal(record.edits[field], saved[field]))
      changes[field] = record.edits[field];
  }
  const dirty = Object.keys(changes).length > 0;
  useLayoutEffect(() => {
    if (dirty) return register(key);
  }, [dirty, key, register]);

  function edit(fields: Partial<T>) {
    const edits = { ...changes, ...fields };
    for (const field in fields)
      if (equal(fields[field], saved[field])) delete edits[field];
    set({ key, edits, confirmed: false });
  }
  // Call only after the write and authoritative readback both succeed.
  function commit() {
    set((old) => (old.key === key ? { key, edits: {}, confirmed: true } : old));
  }
  return {
    values: { ...saved, ...changes },
    changes,
    dirty,
    edit,
    commit,
    confirmed: !dirty && record.confirmed,
  };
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
