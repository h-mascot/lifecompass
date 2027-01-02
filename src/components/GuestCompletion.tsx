"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./GuestCompletion.module.css";
import { BrandMark } from "./GuestEditorHelpers";

export type GuestCompletionProps = {
  onPdf: () => Promise<void>;
  onData: () => Promise<void>;
  onCards: () => void;
  onKeep?: () => void;
  onCloud?: () => void;
  onEdit: () => void;
  showKeep?: boolean;
  showCloud?: boolean;
};

type AsyncAction = "pdf" | "data";

export default function GuestCompletion({
  onPdf,
  onData,
  onCards,
  onKeep,
  onCloud,
  onEdit,
  showKeep = false,
  showCloud = false,
}: GuestCompletionProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [busyAction, setBusyAction] = useState<AsyncAction | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const busy = busyAction !== null;

  useEffect(() => {
    headingRef.current?.scrollIntoView({ block: "start" });
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (busyAction) statusRef.current?.focus({ preventScroll: true });
  }, [busyAction]);

  useEffect(() => {
    if (error) errorRef.current?.focus({ preventScroll: true });
  }, [error]);

  async function runAsync(
    action: AsyncAction,
    task: () => Promise<void>,
    busyMessage: string,
    successMessage: string,
  ) {
    if (busy) return;
    setBusyAction(action);
    setError("");
    setStatus(busyMessage);

    try {
      await task();
      setStatus(successMessage);
    } catch {
      setStatus("");
      setError("That action couldn't be completed. Please try again.");
    } finally {
      setBusyAction(null);
    }
  }

  function runImmediate(task: () => void, successMessage: string) {
    if (busy) return;
    setError("");
    try {
      task();
      setStatus(successMessage);
    } catch {
      setStatus("");
      setError("That action couldn't be completed. Please try again.");
    }
  }

  return (
    <div className={styles.root}>
      <div aria-busy={busy}>
        <header className={styles.header}>
          <div className={styles.brand}>
            <BrandMark />
            <span>Life Compass</span>
          </div>
          <span className={styles.completeMark}>Reflection complete</span>
        </header>

        <section
          className={styles.completion}
          aria-labelledby="guest-completion-title"
        >
          <p className={styles.eyebrow}>A moment to keep</p>
          <h1 id="guest-completion-title" ref={headingRef} tabIndex={-1}>
            Your reflection is ready
          </h1>
          <p className={styles.intro}>
            Your answers stay in this tab. Use PDF or JSON to keep a copy of
            the completed reflection. A share card contains only
            the highlight you choose. For a print view, choose Print → Save as
            PDF.
          </p>

          <div className={styles.exportActions}>
            <button
              className={styles.primaryButton}
              type="button"
              disabled={busy}
              onClick={() =>
                void runAsync(
                  "pdf",
                  onPdf,
                  "Preparing your PDF…",
                  "Check your downloads or print view.",
                )
              }
            >
              Download my reflection (PDF)
            </button>
            <button
              className={styles.cardButton}
              type="button"
              disabled={busy}
              onClick={() =>
                runImmediate(onCards, "Share card options opened.")
              }
            >
              Create a share card (PNG)
            </button>
          </div>

          <button
            className={styles.dataButton}
            type="button"
            disabled={busy}
            onClick={() =>
              void runAsync(
                "data",
                onData,
                "Preparing your JSON…",
                "Your JSON is ready.",
              )
            }
          >
            Download my reflection (JSON)
          </button>
        </section>

        <div className={styles.options}>
          <section
            className={styles.optionCard}
            aria-labelledby="guest-edit-title"
          >
            <p className={styles.eyebrow}>
              {showKeep ? "Your choice" : "Still in this tab"}
            </p>
            <h2 id="guest-edit-title">
              {showKeep ? "Keep it close" : "Want to make a change?"}
            </h2>
            <p>
              {showKeep
                ? "Keep this reflection here, or return to make a change."
                : "Edit your answers before you leave or reload this preview."}
            </p>
            <div className={styles.localActions}>
              {showKeep && onKeep && (
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    runImmediate(onKeep, "Kept on this device.")
                  }
                >
                  Keep on this device
                </button>
              )}
              <button
                className={styles.textButton}
                type="button"
                disabled={busy}
                onClick={() =>
                  runImmediate(onEdit, "Returning to your reflection.")
                }
              >
                Edit reflection
              </button>
            </div>
          </section>

          {showCloud && onCloud && (
            <section
              className={styles.optionCard}
              aria-labelledby="guest-cloud-title"
            >
              <p className={styles.eyebrow}>Optional</p>
              <h2 id="guest-cloud-title">Cloud copy</h2>
              <p>Choose whether to sync a copy for access on another device.</p>
              <button
                className={styles.secondaryButton}
                type="button"
                disabled={busy}
                onClick={() =>
                  runImmediate(onCloud, "Cloud copy options opened.")
                }
              >
                Choose cloud copy
              </button>
            </section>
          )}
        </div>
      </div>

      <p
        ref={statusRef}
        className={styles.status}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        tabIndex={-1}
      >
        {status}
      </p>
      {error && (
        <p ref={errorRef} className={styles.error} role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}
