"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import GuestCards from "@/components/GuestCards";
import GuestCompletion from "@/components/GuestCompletion";
import GuestEditor from "@/components/GuestEditor";
import { downloadData, downloadPdf } from "@/lib/guest-downloads";
import {
  readGuestIdentityEpoch,
  subscribeGuestIdentityChange,
} from "@/lib/guest-identity-signal";
import { MODE_INFO } from "@/lib/types";
import type { Mode, Reflection } from "@/lib/types";
import {
  clearStoredGuestDraft,
  forgetGuestDraftKey,
  guestDraftAvailable,
  prepareGuestDraftForReload,
  saveGuestDraft,
  takeGuestDraft,
  type GuestDraft,
  type SavedDraft,
} from "./guest-draft";
import styles from "./guest-flow.module.css";

type Phase = "choose" | "editing" | "complete" | "cards";
type DraftState = "off" | "enabled" | "saved" | "waiting" | "blocked";
type DraftNotice = { message: string; error?: true };

function isCompletedReflection(
  reflection: Reflection | null,
): reflection is Reflection {
  return Boolean(reflection?.completed && reflection.completedAt);
}

function hasMeaningfulInput(reflection: Reflection | null): boolean {
  return Object.values(reflection?.responses ?? {}).some((response) => {
    const { value } = response;
    if (typeof value === "string") return value.trim().length > 0;
    if (typeof value === "number") return Number.isFinite(value);

    return Object.values(value).some((item) =>
      typeof item === "string" ? item.trim().length > 0 : Number.isFinite(item),
    );
  });
}

function createReflection(mode: Mode): Reflection {
  return {
    id: "guest-" + crypto.randomUUID(),
    year: new Date().getFullYear(),
    period: "year_end",
    mode,
    responses: {},
    progress: 0,
    completed: false,
    startedAt: new Date(),
    localOnly: true,
  };
}

const PACE_ORDER: Mode[] = ["quick", "ok", "deep"];

// Realm-scoped memory for unsaved guest work. Browser Back/Forward inside one
// document cannot be cancelled or warned about (no unload happens and popstate
// traversals cannot be blocked), so the tab keeps the unsaved editor state in
// memory only: it never touches storage or the network and dies with the
// document on reload. Restoration is scoped to a genuine return to the exact
// history entry the user left: a fresh start in the same tab always begins
// blank, a confirmed exit clears the memory because the user consented, and an
// identity change (session cookie appears or disappears) invalidates it.
type GuestTabMemory = {
  phase: Phase;
  reflection: Reflection | null;
  draftState: DraftState;
  savedDraft: SavedDraft | null;
  token: string;
  workEpoch: number;
};

// Next can evaluate this client module more than once in one document realm
// (per-page chunk duplication), so every piece of traversal bookkeeping lives
// on one window-shared state object instead of module-scope bindings.
type GuestTraversalState = {
  memory: GuestTabMemory | null;
  suppressStash: boolean;
  realmTookDraft: boolean;
  identityWatched: boolean;
  identityGenerationBound: boolean;
  identityGeneration: string | null;
  identityGenerationKnown: boolean;
  identityUncertain: boolean;
  workEpoch: number;
  invalidateMounted: (() => void) | null;
};

type GuestWindow = Window & {
  __lcGuestState?: GuestTraversalState;
};

function guestState(): GuestTraversalState {
  const win = window as GuestWindow;
  if (!win.__lcGuestState)
    win.__lcGuestState = {
      memory: null,
      suppressStash: false,
      realmTookDraft: false,
      identityWatched: false,
      identityGenerationBound: false,
      identityGeneration: null,
      identityGenerationKnown: false,
      identityUncertain: false,
      workEpoch: 0,
      invalidateMounted: null,
    };
  return win.__lcGuestState;
}

// The retained copy must also die when the identity changes while this guest
// document is not mounted (the tab sits on home or another panel). This
// document-lifetime subscription runs for the whole realm, mounted or not;
// restoration can only pick memory this watcher has not already discarded.
// The realm binds its identity generation once, and only from a verified
// read: a read failure leaves the baseline unknown (never "absent"), because
// a transition whose marker write failed leaves no trace to compare against.
// Broadcasts can be missed (a frozen or delayed tab), so every reconciliation
// point re-reads the marker instead of trusting the events alone.
function ensureGuestIdentityWatch() {
  const state = guestState();
  if (!state.identityGenerationBound) {
    state.identityGenerationBound = true;
    try {
      state.identityGeneration = readGuestIdentityEpoch();
      state.identityGenerationKnown = true;
    } catch {
      state.identityUncertain = true;
      state.identityGeneration = null;
      state.identityGenerationKnown = false;
    }
  }
  if (state.identityWatched) return;
  state.identityWatched = true;
  subscribeGuestIdentityChange(() => {
    guestState().memory = null;
    // Revoke pending exports even when Guest is unmounted and the marker write failed.
    guestState().workEpoch += 1;
  });
}

// Compares the realm-bound generation with the current origin marker.
// "stale": a transition happened somewhere on this origin (the marker moved),
// or continuity cannot be proven from what the realm bound — the caller must
// invalidate mounted and retained work and pending exports.
// "uncertain": continuity cannot be read right now (storage unavailable) —
// the caller must withhold: restore and export nothing until a fresh read
// proves continuity. "fresh": the marker was read successfully and still
// matches a verified binding. An unreadable baseline (bind failed) is never
// "fresh": a later readable marker — even an absent one, since a transition's
// marker write can fail — cannot prove that no transition happened since an
// unknown baseline. The marker is a random nonce: no answers or account
// identifiers ever enter it, and the HttpOnly session cookie is never read.
function reconcileGuestIdentity(): "fresh" | "stale" | "uncertain" {
  const state = guestState();
  if (!state.identityGenerationBound) return "fresh";
  let value: string | null;
  try {
    value = readGuestIdentityEpoch();
  } catch {
    state.identityUncertain = true;
    return "uncertain";
  }
  state.identityUncertain = false;
  if (!state.identityGenerationKnown) {
    // A previously unreadable baseline cannot prove continuity from a bare
    // read: stay stale until the caller re-binds the verified generation.
    return "stale";
  }
  return value === state.identityGeneration ? "fresh" : "stale";
}

// Distinct same-URL history entries are isolated by a non-sensitive random
// token merged into the entry's history.state (Next's own state keys are
// preserved). The token is applied eagerly while the user edits, so the
// browser carries it with the entry across traversals; a fresh entry created
// by a new same-tab start carries no token and can never resurrect the
// retained work. The session cookie is HttpOnly and deliberately never read
// here: genuine identity transitions in this app (sign-in, sign-out, account
// replacement) all replace the document via location.replace, which destroys
// this realm-scoped memory; a landing on any entry this memory does not
// belong to discards it.
function guestEntryTag(): string | null {
  const state = history.state as { __lcGuestEntry?: string } | null;
  return state?.__lcGuestEntry ?? null;
}

function guestTagEntry(token: string) {
  history.replaceState(
    { ...((history.state as object) ?? {}), __lcGuestEntry: token },
    "",
  );
}

function guestMemoryApplicable(memory: GuestTabMemory, initialMode: Mode): boolean {
  if (!memory.reflection) return false;
  if (memory.reflection.mode !== initialMode) return false;
  if (
    !isCompletedReflection(memory.reflection) &&
    !hasMeaningfulInput(memory.reflection)
  )
    return false;
  if (guestEntryTag() !== memory.token) return false;
  return true;
}

export default function GuestFlow({
  initialMode,
}: {
  initialMode: Mode | null;
}) {
  const [phase, setPhase] = useState<Phase>(initialMode ? "editing" : "choose");
  const [reflection, setReflection] = useState<Reflection | null>(() =>
    initialMode ? createReflection(initialMode) : null,
  );
  const [draftAvailable, setDraftAvailable] = useState(false);
  const [draftState, setDraftState] = useState<DraftState>("off");
  const [draftNotice, setDraftNotice] = useState<DraftNotice | null>(null);
  const savedDraft = useRef<SavedDraft | null>(null);
  const waitingDraft = useRef<GuestDraft | null>(null);
  const guestMemoryRef = useRef<GuestTabMemory | null>(null);
  const guestEntryTokenRef = useRef<string | null>(null);
  const hasAnswers = hasMeaningfulInput(reflection);
  const hasDraft =
    draftState === "saved" ||
    draftState === "waiting" ||
    draftState === "blocked";

  useEffect(() => {
    if (!guestDraftAvailable()) return;
    setDraftAvailable(true);

    // The stored draft is evaluated once per document realm, on the first guest
    // mount (a fresh load or a reload). Same-document remounts — Back/Forward
    // traversals and in-guest pace switches — must not consume a wrapper the
    // user saved for a later reload.
    if (guestState().realmTookDraft) return;
    guestState().realmTookDraft = true;

    (async () => {
      try {
        const draft = await takeGuestDraft(initialMode);
        if (draft === "discarded") {
          setDraftNotice({
            message:
              "The stored draft was cleared. Only a valid draft from a reload of its original tab can be resumed.",
          });
        } else if (draft) {
          waitingDraft.current = draft;
          setDraftState("waiting");
          setDraftNotice({
            message: "A draft is ready. Choose Resume typed draft to open it.",
          });
        }
      } catch {
        setDraftState("blocked");
        setDraftNotice({
          error: true,
          message:
            "The browser could not read or clear the draft. No answers were opened.",
        });
      }
    })();
  }, [initialMode]);

  useEffect(() => {
    guestMemoryRef.current = {
      phase,
      reflection,
      draftState,
      savedDraft: savedDraft.current,
      token: guestEntryTokenRef.current ?? "",
      workEpoch: guestState().workEpoch,
    };
  });

  useEffect(() => {
    const previouslyBound = guestState().identityGenerationBound;
    ensureGuestIdentityWatch();
    // While this guest panel is mounted, an identity transition in any tab
    // discards the visible and retained work right away: the HttpOnly session
    // cannot be compared, so continuity is uncertain and the work is dropped
    // before it can be shown or exported again.
    const invalidate = () => {
      // The old work is revoked permanently: the epoch bump makes any
      // pending export bound to it refuse from now on, even after recovery,
      // so a cleared or invalidated run can never hand off later.
      guestState().workEpoch += 1;
      guestState().memory = null;
      setReflection(initialMode ? createReflection(initialMode) : null);
      setPhase(initialMode ? "editing" : "choose");
      savedDraft.current = null;
      waitingDraft.current = null;
      setDraftState("off");
      try {
        clearStoredGuestDraft();
        forgetGuestDraftKey();
      } catch {
        setDraftState("blocked");
        setDraftNotice({
          error: true,
          message:
            "The browser could not clear the stored draft. No answers were opened.",
        });
      }
      // Revoke the old work permanently (pending exports bound to it refuse
      // from now on, even after recovery), then bind a verified generation
      // for the clean work typed next: a readable marker re-binds; an
      // unreadable one keeps the baseline unknown, so nothing is accepted as
      // fresh until a fresh read proves continuity.
      guestState().workEpoch += 1;
      try {
        guestState().identityGeneration = readGuestIdentityEpoch();
        guestState().identityGenerationKnown = true;
      } catch {
        guestState().identityUncertain = true;
        guestState().identityGenerationKnown = false;
      }
    };
    guestState().invalidateMounted = invalidate;
    // Broadcasts can be missed while this tab is frozen or delayed, so
    // returning to the tab (focus, becoming visible, a pageshow — including
    // a bfcache restore) re-reads the generation marker instead of trusting
    // the events alone; a moved marker (or an unreadable one) invalidates
    // everything bound to the older generation, then re-binds a verified
    // generation so the clean work typed next can be accepted.
    const reconcileOnReturn = () => {
      if (reconcileGuestIdentity() === "fresh") return;
      invalidate();
      try {
        guestState().identityGeneration = readGuestIdentityEpoch();
        guestState().identityGenerationKnown = true;
      } catch {
        guestState().identityUncertain = true;
        guestState().identityGenerationKnown = false;
      }
    };
    // The lifetime watcher can clear memory while Guest is unmounted.
    // Even when restoration had nothing to check, revoke stale work and
    // bind the clean editor before its first edit.
    if (previouslyBound) reconcileOnReturn();
    window.addEventListener("focus", reconcileOnReturn);
    window.addEventListener("visibilitychange", reconcileOnReturn);
    window.addEventListener("pageshow", reconcileOnReturn);
    const unsubscribe = subscribeGuestIdentityChange(() => {
      invalidate();
      // A broadcast carries the fact of the transition itself: bind it, so
      // the work typed after this invalidation belongs to the new identity
      // even though the marker re-read may still fail.
      try {
        guestState().identityGeneration = readGuestIdentityEpoch();
        guestState().identityGenerationKnown = true;
      } catch {
        guestState().identityUncertain = true;
        guestState().identityGenerationKnown = false;
      }
    });
    return () => {
      guestState().invalidateMounted = null;
      unsubscribe();
      window.removeEventListener("focus", reconcileOnReturn);
      window.removeEventListener("visibilitychange", reconcileOnReturn);
      window.removeEventListener("pageshow", reconcileOnReturn);
    };
  }, [initialMode]);

  useEffect(() => {
    // Tag this history entry as soon as the work on it becomes meaningful, so
    // the browser carries the non-sensitive token across traversals and a
    // later landing can prove it returned to this exact entry.
    const meaningful = hasAnswers || isCompletedReflection(reflection);
    if (!meaningful) return;
    if (guestEntryTokenRef.current !== null && guestEntryTag() === guestEntryTokenRef.current)
      return;
    const token = crypto.randomUUID();
    guestTagEntry(token);
    guestEntryTokenRef.current = token;
    if (guestMemoryRef.current) guestMemoryRef.current.token = token;
  }, [hasAnswers, reflection]);

  useLayoutEffect(() => {
    const state = guestState();
    // A landing restores the retained work only when the arrival is on the
    // exact tagged history entry it belongs to. Any other arrival — above all
    // a fresh same-tab start — discards it: when identity cannot be
    // established for an entry, the retained copy is thrown away.
    const tryRestore = () => {
      const memory = state.memory;
      if (!memory || !memory.reflection) return false;
      // A retained copy from an earlier work generation was revoked at its
      // discard/invalidation: it never restores, even after recovery.
      if (memory.workEpoch !== state.workEpoch) {
        state.memory = null;
        return false;
      }
      // Reconcile before displaying anything: a moved generation marker
      // invalidates the retained copy, and an unreadable one withholds it.
      const verdict = reconcileGuestIdentity();
      if (verdict === "stale") {
        state.memory = null;
        state.invalidateMounted?.();
        return false;
      }
      // Uncertain continuity fails closed: nothing retained is shown, and the
      // mounted view drops to a blank guest start until a fresh read proves
      // continuity again. The mounted subscription re-reconciles on every
      // foreground return, so recovery is automatic once the signal is
      // readable and still matches.
      if (verdict === "uncertain") {
        state.invalidateMounted?.();
        return false;
      }
      if (!guestMemoryApplicable(memory, initialMode as Mode)) return false;
      setPhase(memory.phase);
      setReflection(memory.reflection);
      if (memory.draftState === "enabled" || memory.draftState === "saved") {
        setDraftState(memory.draftState);
        savedDraft.current = memory.savedDraft;
        guestEntryTokenRef.current = memory.token;
      }
      state.memory = null;
      return true;
    };
    tryRestore();
    return () => {
      const cleanupState = guestState();
      if (cleanupState.suppressStash) {
        cleanupState.suppressStash = false;
        cleanupState.memory = null;
        return;
      }
      const snapshot = guestMemoryRef.current;
      const snapshotMeaningful =
        Boolean(
          snapshot?.reflection &&
            snapshot.token &&
            (isCompletedReflection(snapshot.reflection) ||
              hasMeaningfulInput(snapshot.reflection)),
        ) ?? false;
      // A snapshot from a revoked work generation is never stashed.
      if (snapshotMeaningful && snapshot?.workEpoch === cleanupState.workEpoch) {
        cleanupState.memory = snapshot;
      }
      // An empty snapshot never erases a retained copy: the copy is bound to
      // its own tagged entry and can only resurface on a genuine return to
      // that entry, so transitional remounts and idle pass-through entries
      // leave it intact for the real landing.
    };
  }, [initialMode]);

  useEffect(() => {
    if (!draftAvailable) return;

    function onPageHide(event: PageTransitionEvent) {
      if (!savedDraft.current) return;
      try {
        prepareGuestDraftForReload(savedDraft.current, event.persisted);
      } catch {
        // A failed handoff cannot make the saved record eligible for resume.
      }
    }

    function onPageShow(event: PageTransitionEvent) {
      if (!event.persisted || (!savedDraft.current && !waitingDraft.current))
        return;
      savedDraft.current = null;
      waitingDraft.current = null;
      try {
        clearStoredGuestDraft();
        forgetGuestDraftKey();
        setDraftState("off");
        setDraftNotice({
          message:
            "The saved draft expired when you left this page. Your current edit is still open.",
        });
      } catch {
        setDraftState("blocked");
        setDraftNotice({
          error: true,
          message:
            "The browser could not clear the expired draft. Your current edit is unchanged.",
        });
      }
    }

    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [draftAvailable]);

  useEffect(() => {
    if (!hasAnswers) return;

    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasAnswers]);

  function enableDraftRecovery() {
    if (window.opener !== null) {
      setDraftNotice({
        error: true,
        message:
          "Open Life Compass in a fresh tab to use draft recovery. This tab has an opener.",
      });
      return;
    }
    setDraftState("enabled");
    setDraftNotice(null);
  }

  async function saveDraft() {
    if (!reflection || draftState !== "enabled") return;
    try {
      savedDraft.current = await saveGuestDraft(reflection);
      setDraftState("saved");
      setDraftNotice({
        message:
          "Draft saved. Reload this tab once to resume it. Any edits you make after saving will be lost on reload.",
      });
    } catch {
      setDraftNotice({
        error: true,
        message:
          "The browser could not save the draft. Your current edit is unchanged.",
      });
    }
  }

  function clearDraft() {
    // A failed deletion must not allow this document to resume or hand off the draft.
    // Discard is full: the retained same-entry copy is thrown away too, so a
    // cleared session's answers cannot come back through Back/Forward.
    guestState().memory = null;
    guestState().suppressStash = true;
    guestState().workEpoch += 1;
    savedDraft.current = null;
    waitingDraft.current = null;
    try {
      clearStoredGuestDraft();
      forgetGuestDraftKey();
      setDraftState("off");
      setDraftNotice({
        message:
          "Saved draft cleared. Recovery is off, and your current edit stays open.",
      });
    } catch {
      setDraftState("blocked");
      setDraftNotice({
        error: true,
        message:
          "Recovery is off, but the browser could not delete the stored draft. Try clearing it again before leaving this tab.",
      });
    }
  }

  function resumeDraft() {
    const draft = waitingDraft.current;
    if (!draft) return;
    const hasCurrentEdit =
      hasAnswers ||
      Boolean(
        reflection &&
        (reflection.progress !== 0 ||
          Object.keys(reflection.responses).length > 0 ||
          phase !== "editing"),
      );
    if (
      hasCurrentEdit &&
      !window.confirm("Replace your current edit with the saved draft?")
    )
      return;

    waitingDraft.current = null;
    setReflection({ ...createReflection(draft.mode), ...draft });
    setDraftState("enabled");
    setDraftNotice({
      message:
        "Draft restored. Save again to keep your current answers through another reload.",
    });
    setPhase("editing");
  }

  function protectGuestNavigation(event: MouseEvent<HTMLAnchorElement>) {
    const target = event.currentTarget.target;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (target && target.toLowerCase() !== "_self")
    )
      return;

    if (!hasAnswers && !hasDraft) return;
    const message = hasDraft
      ? "Leaving this page will clear your guest draft and any answers in this editor. Continue?"
      : "Leaving this page will clear any answers in this editor. Continue?";
    if (!window.confirm(message)) {
      event.preventDefault();
      return;
    }

    // Discard is permanent: the accepted leave revokes the old work (pending
    // exports bound to it refuse from now on, even after recovery), then
    // binds a verified generation for any clean work typed next.
    guestState().memory = null;
    guestState().suppressStash = true;
    guestState().workEpoch += 1;
    try {
      guestState().identityGeneration = readGuestIdentityEpoch();
      guestState().identityGenerationKnown = true;
    } catch {
      guestState().identityUncertain = true;
      guestState().identityGenerationKnown = false;
    }

    if (hasDraft) {
      try {
        clearStoredGuestDraft();
        forgetGuestDraftKey();
        savedDraft.current = null;
        waitingDraft.current = null;
        setDraftState("off");
        setDraftNotice(null);
      } catch {
        event.preventDefault();
        setDraftNotice({
          error: true,
          message:
            "The browser could not clear the draft before leaving. You are still on this page and your current edit is unchanged.",
        });
      }
    }
  }

  function finishReflection() {
    setReflection((current) =>
      current
        ? {
            ...current,
            completed: true,
            completedAt: new Date(),
          }
        : current,
    );
    setPhase("complete");
  }

  function editReflection() {
    setReflection((current) =>
      current
        ? { ...current, completed: false, completedAt: undefined }
        : current,
    );
    setPhase("editing");
  }

  // An export binds to both the active work and the generation: the handoff
  // refuses when the marker no longer matches the generation bound at
  // initiation, when continuity has become unreadable, or when the work the
  // export was started from has been discarded or invalidated (a bump
  // revokes it permanently, even after recovery).
  function stillExportable(initiatedEpoch: number): boolean {
    const state = guestState();
    return (
      reconcileGuestIdentity() === "fresh" && initiatedEpoch === state.workEpoch
    );
  }

  async function exportPdf() {
    if (!isCompletedReflection(reflection)) {
      throw new Error("Finish the reflection before exporting it.");
    }
    const initiatedEpoch = guestState().workEpoch;
    if (!stillExportable(initiatedEpoch)) {
      throw new Error("This reflection can no longer be exported from this tab.");
    }
    await downloadPdf(reflection, {
      confirmStillValid: () => stillExportable(initiatedEpoch),
    });
  }

  async function exportData() {
    if (!isCompletedReflection(reflection)) {
      throw new Error("Finish the reflection before exporting it.");
    }
    const initiatedEpoch = guestState().workEpoch;
    if (!stillExportable(initiatedEpoch)) {
      throw new Error("This reflection can no longer be exported from this tab.");
    }
    await downloadData(reflection, {
      confirmStillValid: () => stillExportable(initiatedEpoch),
    });
  }

  function openCards() {
    if (!isCompletedReflection(reflection)) return;
    setPhase("cards");
  }

  const showTabNotice =
    phase === "editing" || phase === "complete" || phase === "cards";

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link
          className={styles.brand}
          prefetch={false}
          href="/"
          aria-label="Life Compass home"
          onClick={protectGuestNavigation}
        >
          <svg viewBox="0 0 44 44" aria-hidden="true">
            <circle cx="22" cy="22" r="19" />
            <path d="M22 1v6m21 15h-6M22 43v-6M1 22h6" />
            <path d="M11 33l6-16 10 10z" />
            <path className={styles.brandAccent} d="M33 11L17 17l10 10z" />
          </svg>
          <span>Life Compass</span>
        </Link>
        <Link
          className={styles.signIn}
          prefetch={false}
          href="/auth"
          onClick={protectGuestNavigation}
        >
          Sign in
        </Link>
      </header>

      {phase === "choose" && (
        <section className={styles.chooser} aria-labelledby="guest-title">
          <p className={styles.eyebrow}>A private year reflection</p>
          <h1 id="guest-title">Choose a pace that feels right.</h1>
          <p className={styles.lead}>
            Start with a few focused prompts, take a balanced look back, or
            spend longer with the details.
          </p>
          <div className={styles.modeGrid}>
            {PACE_ORDER.map((pace) => (
              <Link
                key={pace}
                className={styles.modeCard}
                prefetch={false}
                href={"/guest?mode=" + pace}
              >
                <span className={styles.modeTime}>
                  {MODE_INFO[pace].time} · GUEST PREVIEW
                </span>
                <strong>{MODE_INFO[pace].name}</strong>
                <span>{MODE_INFO[pace].description}</span>
                <span className={styles.modeAction}>Choose this pace →</span>
              </Link>
            ))}
          </div>
          <p className={styles.chooserNote}>
            Your answers stay in this tab. Reloading clears unsaved
            answers.
          </p>
        </section>
      )}

      {showTabNotice && (
        <p className={styles.tabNotice} role="note">
          Answers stay in this tab. Reloading clears unsaved answers.
        </p>
      )}

      {draftAvailable &&
        ((phase === "editing" && reflection) || hasDraft || draftNotice) && (
          <section
            className={styles.draftPanel}
            aria-labelledby="guest-draft-title"
          >
            <div className={styles.draftCopy}>
              <h2 id="guest-draft-title">Recover after a reload</h2>
              <p>
                Off by default. On a shared device, leave recovery off. Saving
                keeps a copy of your answers and current question in this
                browser tab for one reload. Anyone with access to this tab could
                open that draft.
              </p>
            </div>
            <div className={styles.draftActions}>
              {draftState === "off" && phase === "editing" && (
                <button
                  className={styles.draftButton}
                  type="button"
                  onClick={enableDraftRecovery}
                >
                  Enable typed draft recovery
                </button>
              )}
              {draftState === "enabled" && phase === "editing" && (
                <button
                  className={styles.draftButton}
                  type="button"
                  onClick={saveDraft}
                >
                  Save typed draft for one reload
                </button>
              )}
              {draftState === "waiting" && (
                <button
                  className={styles.draftButton}
                  type="button"
                  onClick={resumeDraft}
                >
                  Resume typed draft
                </button>
              )}
              {(hasDraft || draftState === "enabled") && (
                <button
                  className={styles.draftSecondaryButton}
                  type="button"
                  onClick={clearDraft}
                >
                  Clear typed draft and opt out
                </button>
              )}
            </div>
            {draftNotice && (
              <p
                className={styles.draftStatus}
                role={draftNotice.error ? "alert" : "status"}
              >
                {draftNotice.message}
              </p>
            )}
          </section>
        )}

      {phase === "editing" && reflection && (
        <div className={styles.workArea}>
          <GuestEditor
            key={reflection.id}
            reflection={reflection}
            onChange={setReflection}
            onFinish={finishReflection}
          />
        </div>
      )}

      {phase === "complete" && isCompletedReflection(reflection) && (
        <div className={styles.workArea}>
          <GuestCompletion
            onPdf={exportPdf}
            onData={exportData}
            onCards={openCards}
            onEdit={editReflection}
            showKeep={false}
            showCloud={false}
          />
        </div>
      )}

      {phase === "cards" && isCompletedReflection(reflection) && (
        <div className={styles.workArea}>
          <GuestCards
            reflection={reflection}
            onBack={() => setPhase("complete")}
            confirmStillValid={reconcileGuestIdentity}
            workEpochProvider={() => guestState().workEpoch}
          />
        </div>
      )}

      <footer className={styles.footer}>
        <Link href="/" prefetch={false} onClick={protectGuestNavigation}>
          Life Compass home
        </Link>
        <span>Take a breath. Begin where you are.</span>
      </footer>
    </div>
  );
}
