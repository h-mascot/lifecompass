"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { QUESTIONS } from "@/lib/questions";
import type { JourneyResponse, Reflection } from "@/lib/types";
import styles from "./GuestCards.module.css";

type CardFormat = "story" | "square";
type CardTheme = "daybreak" | "tide" | "bloom";
type Highlight = { id: string; label: string; text: string };

const THEMES: { id: CardTheme; name: string; note: string }[] = [
  { id: "daybreak", name: "Daybreak", note: "Warm & open" },
  { id: "tide", name: "Stillwater", note: "Quiet & deep" },
  { id: "bloom", name: "Wildflower", note: "Soft & bright" },
];

const FORMATS: Record<CardFormat, { width: number; height: number }> = {
  story: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
};

function valueTexts(value: JourneyResponse["value"]): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value))
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  if (value && typeof value === "object")
    return Object.values(value)
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  return [];
}

function getHighlights(reflection: Reflection): Highlight[] {
  return Object.entries(reflection.responses).flatMap(([id, response]) => {
    const title =
      QUESTIONS.find((question) => question.id === id)?.title ??
      "Reflection highlight";
    const texts = valueTexts(response.value);
    return texts.map((text, index) => ({
      id: `${id}:${index}`,
      label: texts.length > 1 ? `${title} · ${index + 1}` : title,
      text,
    }));
  });
}

function wrapText(
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
  maxLines: number,
): { lines: string[]; truncated: boolean } {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";

  for (const word of words) {
    if (context.measureText(word).width > width) {
      if (line) lines.push(line);
      line = "";
      for (const character of Array.from(word)) {
        if (line && context.measureText(line + character).width > width) {
          lines.push(line);
          line = character;
        } else {
          line += character;
        }
      }
      continue;
    }

    const candidate = line ? `${line} ${word}` : word;
    if (context.measureText(candidate).width <= width || !line)
      line = candidate;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return { lines, truncated: false };

  const visible = lines.slice(0, maxLines);
  let last = visible[maxLines - 1] ?? "";
  while (last && context.measureText(`${last}…`).width > width)
    last = last.slice(0, -1);
  visible[maxLines - 1] = `${last.trimEnd()}…`;
  return { lines: visible, truncated: true };
}

function drawBackdrop(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  theme: CardTheme,
): { ink: string; muted: string; accent: string } {
  const gradient = context.createLinearGradient(0, 0, width * 0.9, height);
  if (theme === "daybreak") {
    gradient.addColorStop(0, "#f7f1e8");
    gradient.addColorStop(1, "#f0c5a7");
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
    context.fillStyle = "rgba(238, 152, 109, .5)";
    context.beginPath();
    context.arc(width * 0.8, height * 0.22, width * 0.19, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "rgba(255, 249, 239, .56)";
    context.beginPath();
    context.moveTo(0, height * 0.69);
    context.bezierCurveTo(
      width * 0.31,
      height * 0.62,
      width * 0.66,
      height * 0.8,
      width,
      height * 0.68,
    );
    context.lineTo(width, height);
    context.lineTo(0, height);
    context.closePath();
    context.fill();
    return {
      ink: "#173a3a",
      muted: "#54716c",
      accent: "#a9523b",
    };
  }

  if (theme === "tide") {
    gradient.addColorStop(0, "#102b38");
    gradient.addColorStop(0.55, "#174958");
    gradient.addColorStop(1, "#286d70");
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
    const glow = context.createRadialGradient(
      width * 0.78,
      height * 0.25,
      8,
      width * 0.78,
      height * 0.25,
      width * 0.42,
    );
    glow.addColorStop(0, "rgba(154, 220, 206, .34)");
    glow.addColorStop(1, "rgba(154, 220, 206, 0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);
    context.strokeStyle = "rgba(224, 248, 232, .16)";
    context.lineWidth = 2;
    for (let ring = 0; ring < 4; ring += 1) {
      context.beginPath();
      context.arc(
        width * 0.78,
        height * 0.25,
        width * (0.16 + ring * 0.075),
        0,
        Math.PI * 2,
      );
      context.stroke();
    }
    return {
      ink: "#f3f6ea",
      muted: "#c5ded4",
      accent: "#a8d4be",
    };
  }

  gradient.addColorStop(0, "#f8e7df");
  gradient.addColorStop(1, "#f6c3ba");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.save();
  context.translate(width * 0.15, height * 0.8);
  context.rotate(-0.28);
  context.fillStyle = "rgba(255, 248, 237, .52)";
  for (let petal = 0; petal < 6; petal += 1) {
    context.save();
    context.rotate((Math.PI * 2 * petal) / 6);
    context.beginPath();
    context.ellipse(
      0,
      -width * 0.11,
      width * 0.055,
      width * 0.13,
      0,
      0,
      Math.PI * 2,
    );
    context.fill();
    context.restore();
  }
  context.beginPath();
  context.arc(0, 0, width * 0.052, 0, Math.PI * 2);
  context.fillStyle = "rgba(190, 96, 81, .25)";
  context.fill();
  context.restore();
  return {
    ink: "#4e3034",
    muted: "#896166",
    accent: "#a94643",
  };
}

function drawCard(
  canvas: HTMLCanvasElement,
  options: {
    text: string;
    label: string;
    year: number;
    format: CardFormat;
    theme: CardTheme;
  },
): boolean | null {
  const { width, height } = FORMATS[options.format];
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;

  const palette = drawBackdrop(context, width, height, options.theme);
  const center = width / 2;
  const story = options.format === "story";
  const scale = width / 1080;
  context.textAlign = "center";
  context.textBaseline = "middle";

  context.fillStyle = palette.ink;
  context.font = `700 ${21 * scale}px system-ui, -apple-system, sans-serif`;
  context.fillText("LIFE COMPASS", center, height * (story ? 0.095 : 0.11));
  context.fillStyle = palette.muted;
  context.font = `500 ${17 * scale}px system-ui, -apple-system, sans-serif`;
  context.fillText(
    "A small pause to notice how far you’ve come",
    center,
    height * (story ? 0.119 : 0.153),
  );

  context.fillStyle = palette.accent;
  context.font = `700 ${18 * scale}px system-ui, -apple-system, sans-serif`;
  context.fillText(
    `${options.year}  ·  A PERSONAL REFLECTION`,
    center,
    height * (story ? 0.277 : 0.305),
  );

  const maxWidth = width * 0.72;
  const fontSize = story ? 54 : 42;
  const lineHeight = story ? 72 : 56;
  context.fillStyle = palette.ink;
  context.font = `500 ${fontSize * scale}px Georgia, 'Times New Roman', serif`;
  const { lines, truncated } = wrapText(
    context,
    options.text || "Your words will appear here.",
    maxWidth,
    story ? 12 : 7,
  );
  const blockHeight = lines.length * lineHeight * scale;
  const blockCenter = height * (story ? 0.61 : 0.65);
  const startY = blockCenter - blockHeight / 2;

  context.fillStyle = palette.muted;
  context.font = `700 ${18 * scale}px system-ui, -apple-system, sans-serif`;
  context.fillText(
    options.label.toLocaleUpperCase(),
    center,
    height * (story ? 0.34 : 0.4),
  );
  context.fillStyle = palette.accent;
  context.font = `700 ${88 * scale}px Georgia, 'Times New Roman', serif`;
  context.fillText(
    "“",
    center - maxWidth / 2 - 42 * scale,
    startY + 10 * scale,
  );

  context.fillStyle = palette.ink;
  context.font = `500 ${fontSize * scale}px Georgia, 'Times New Roman', serif`;
  lines.forEach((line, index) => {
    context.fillText(
      line,
      center,
      startY + index * lineHeight * scale,
      maxWidth,
    );
  });

  const footerY = height * (story ? 0.91 : 0.89);
  context.fillStyle = palette.muted;
  context.font = `500 ${17 * scale}px system-ui, -apple-system, sans-serif`;
  context.fillText("KEEP WHAT MATTERS  ·  LIFE COMPASS", center, footerY);
  context.strokeStyle = `${palette.accent}55`;
  context.lineWidth = 2 * scale;
  context.beginPath();
  context.moveTo(center - width * 0.12, footerY + 28 * scale);
  context.lineTo(center + width * 0.12, footerY + 28 * scale);
  context.stroke();
  return truncated;
}

export default function GuestCards({
  reflection,
  onBack,
  confirmStillValid,
  workEpochProvider,
}: {
  reflection: Reflection;
  onBack: () => void;
  confirmStillValid: () => "fresh" | "stale" | "uncertain";
  workEpochProvider: () => number;
}) {
  // The work epoch at mount: the card's confirmed preview and download are
  // bound to it, so a discard or invalidation of this run (a bump) revokes
  // the pending PNG permanently, even after recovery.
  const workEpochRef = useRef(-1);
  if (workEpochRef.current < 0) workEpochRef.current = workEpochProvider();
  useEffect(() => {
    // A bumped epoch mid-flight revokes the confirmed preview: the download
    // stays gated from now on.
    if (workEpochRef.current !== workEpochProvider()) setPreviewedSignature("");
  });
  const highlights = useMemo(() => getHighlights(reflection), [reflection]);
  const [selectedId, setSelectedId] = useState("");
  const selected = highlights.find((highlight) => highlight.id === selectedId);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const text = selected ? (drafts[selected.id] ?? selected.text) : "";
  const [format, setFormat] = useState<CardFormat>("story");
  const [theme, setTheme] = useState<CardTheme>("daybreak");
  const [selectionAvailable, setSelectionAvailable] = useState(false);
  const [previewTrimmed, setPreviewTrimmed] = useState(false);
  const [rendered, setRendered] = useState<{
    canvas: HTMLCanvasElement;
    signature: string;
  } | null>(null);
  const [previewedSignature, setPreviewedSignature] = useState("");
  const [message, setMessage] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const dimensions = FORMATS[format];
  const canvasSignature = JSON.stringify([
    selected?.id,
    selected?.label,
    text,
    reflection.year,
    format,
    theme,
  ]);
  const canvasReady =
    Boolean(selected) &&
    text.trim().length > 0 &&
    rendered !== null &&
    rendered.canvas === canvasRef.current &&
    rendered.signature === canvasSignature;
  const downloadReady = canvasReady && previewedSignature === canvasSignature;

  useEffect(() => {
    setSelectedId((current) =>
      highlights.some((highlight) => highlight.id === current) ? current : "",
    );
  }, [highlights]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !selected) {
      setPreviewTrimmed(false);
      setRendered(null);
      return;
    }
    const truncated = drawCard(canvas, {
      text,
      label: selected?.label ?? "Your highlight",
      year: reflection.year,
      format,
      theme,
    });
    setPreviewTrimmed(truncated ?? false);
    setRendered(
      truncated === null ? null : { canvas, signature: canvasSignature },
    );
  }, [canvasSignature, format, reflection.year, selected, text, theme]);

  function redactSelection() {
    const textarea = textRef.current;
    if (!textarea || textarea.selectionStart === textarea.selectionEnd) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const replacement = "•••";
    if (!selected) return;
    setDrafts((current) => ({
      ...current,
      [selected.id]: `${text.slice(0, start)}${replacement}${text.slice(end)}`,
    }));
    invalidatePreview();
    setSelectionAvailable(false);
    setMessage("Selected words redacted in this local preview.");
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(
        start + replacement.length,
        start + replacement.length,
      );
    });
  }

  function invalidatePreview() {
    setPreviewedSignature("");
    setMessage("");
  }

  function downloadCard() {
    const canvas = canvasRef.current;
    if (!canvas || !downloadReady) return;
    // Continuity is re-proven at initiation and again at the async handoff:
    // encoding the PNG takes time, and the identity state can move in
    // between, so a stale or uncertain generation must never produce a file.
    const initiatedEpoch = workEpochRef.current;
    const stillValid = () =>
      confirmStillValid() === "fresh" &&
      workEpochProvider() === initiatedEpoch;
    if (!stillValid()) {
      setMessage("This reflection can no longer be exported from this tab.");
      return;
    }
    const snapshot = document.createElement("canvas");
    snapshot.width = canvas.width;
    snapshot.height = canvas.height;
    const snapshotContext = snapshot.getContext("2d");
    if (!snapshotContext) {
      setMessage(
        "This browser could not create the PNG. Try the download again.",
      );
      return;
    }
    snapshotContext.drawImage(canvas, 0, 0);
    snapshot.toBlob((blob) => {
      if (!stillValid()) {
        setMessage("This reflection can no longer be exported from this tab.");
        return;
      }
      if (!blob) {
        setMessage(
          "This browser could not create the PNG. Try the download again.",
        );
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `life-compass-${reflection.year}-${format}-${theme}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Your PNG is ready on this device.");
    }, "image/png");
  }

  function confirmPreview() {
    if (!canvasReady) return;
    // The confirmed preview is the ticket the download later redeems, so the
    // generation must still be fresh when it is issued.
    if (confirmStillValid() !== "fresh") {
      setMessage("This reflection can no longer be exported from this tab.");
      return;
    }
    setPreviewedSignature(canvasSignature);
    setMessage("Preview confirmed. The download will match the canvas above.");
  }

  return (
    <section className={styles.root} aria-labelledby="guest-cards-title">
      <div className={styles.intro}>
        <button
          className={styles.backButton}
          type="button"
          onClick={onBack}
        >
          Back to download options
        </button>
        <p className={styles.eyebrow}>A keepsake, on your terms</p>
        <h2 id="guest-cards-title">Make a reflection card</h2>
        <p>
          Choose one thought, shape it into your own words, and download a card
          to this device.
        </p>
      </div>

      {highlights.length ? (
        <div className={styles.editorLayout}>
          <div className={styles.controls}>
            <label className={styles.fieldLabel} htmlFor="guest-card-highlight">
              Choose a highlight
            </label>
            <select
              id="guest-card-highlight"
              className={styles.select}
              value={selectedId}
              onChange={(event) => {
                setSelectedId(event.target.value);
                invalidatePreview();
                setSelectionAvailable(false);
                setMessage("");
              }}
            >
              <option value="">Choose one highlight</option>
              {highlights.map((highlight) => (
                <option key={highlight.id} value={highlight.id}>
                  {highlight.label}
                </option>
              ))}
            </select>

            <div className={styles.fieldHeading}>
              <label className={styles.fieldLabel} htmlFor="guest-card-copy">
                Your card text
              </label>
              <button
                className={styles.quietButton}
                type="button"
                onClick={() => {
                  if (!selected) return;
                  setDrafts((current) => {
                    const next = { ...current };
                    delete next[selected.id];
                    return next;
                  });
                  invalidatePreview();
                  setMessage("Original answer restored in this local preview.");
                }}
                disabled={!selected || text === selected.text}
              >
                Reset
              </button>
            </div>
            <textarea
              ref={textRef}
              id="guest-card-copy"
              className={styles.textarea}
              value={text}
              disabled={!selected}
              onChange={(event) => {
                if (selected) {
                  setDrafts((current) => ({
                    ...current,
                    [selected.id]: event.target.value,
                  }));
                  invalidatePreview();
                }
              }}
              onSelect={(event) =>
                setSelectionAvailable(
                  event.currentTarget.selectionStart !==
                    event.currentTarget.selectionEnd,
                )
              }
              onKeyUp={(event) =>
                setSelectionAvailable(
                  event.currentTarget.selectionStart !==
                    event.currentTarget.selectionEnd,
                )
              }
              onMouseUp={(event) =>
                setSelectionAvailable(
                  event.currentTarget.selectionStart !==
                    event.currentTarget.selectionEnd,
                )
              }
            />
            <div className={styles.editActions}>
              <button
                className={styles.redactButton}
                type="button"
                onClick={redactSelection}
                disabled={!selectionAvailable}
              >
                Redact selection
              </button>
              <span>{text.length.toLocaleString()} characters</span>
            </div>
            <p className={styles.hint}>
              Select any words you want hidden, then redact them. Changes stay
              in this preview.
            </p>
            {text.length > 1200 && (
              <p className={styles.longTextNotice}>
                This answer is {text.length.toLocaleString()} characters. The
                canvas may shorten it to fit; edit down to the thought you want
                to share.
              </p>
            )}

            <fieldset className={styles.choiceGroup}>
              <legend>Canvas shape</legend>
              <div className={styles.formatChoices}>
                <button
                  type="button"
                  aria-pressed={format === "story"}
                  onClick={() => {
                    setFormat("story");
                    invalidatePreview();
                  }}
                >
                  <span className={styles.storyGlyph} aria-hidden="true" />
                  <span>
                    Story <small>9:16</small>
                  </span>
                </button>
                <button
                  type="button"
                  aria-pressed={format === "square"}
                  onClick={() => {
                    setFormat("square");
                    invalidatePreview();
                  }}
                >
                  <span className={styles.squareGlyph} aria-hidden="true" />
                  <span>
                    Square <small>1:1</small>
                  </span>
                </button>
              </div>
            </fieldset>

            <fieldset className={styles.choiceGroup}>
              <legend>Card style</legend>
              <div className={styles.themeChoices}>
                {THEMES.map((cardTheme) => (
                  <button
                    className={styles.themeChoice}
                    key={cardTheme.id}
                    type="button"
                    aria-pressed={theme === cardTheme.id}
                    onClick={() => {
                      setTheme(cardTheme.id);
                      invalidatePreview();
                    }}
                  >
                    <span
                      className={`${styles.swatch} ${styles[cardTheme.id]}`}
                      aria-hidden="true"
                    />
                    <span>
                      <strong>{cardTheme.name}</strong>
                      <small>{cardTheme.note}</small>
                    </span>
                  </button>
                ))}
              </div>
            </fieldset>

            <p className={styles.privacyNote}>
              The preview and PNG are made in your browser. This card editor
              does not save or send your text.
            </p>
          </div>

          <div className={styles.previewColumn}>
            <div className={styles.previewHeader}>
              <div>
                <p className={styles.eyebrow}>Live canvas</p>
                <h3>
                  {selected
                    ? "Exactly what you’ll download"
                    : "Your private preview"}
                </h3>
              </div>
              <span>
                {dimensions.width} × {dimensions.height}
              </span>
            </div>
            <div
              className={`${styles.canvasFrame} ${format === "square" ? styles.squareFrame : ""}`}
            >
              {selected ? (
                <canvas
                  ref={canvasRef}
                  width={dimensions.width}
                  height={dimensions.height}
                  aria-label={`${format} card preview for ${reflection.year}`}
                >
                  {text}
                </canvas>
              ) : (
                <p className={styles.emptyCanvas}>
                  Choose one highlight to create a private preview.
                </p>
              )}
            </div>
            {previewTrimmed && (
              <p className={styles.trimNotice}>
                The preview ends with an ellipsis to fit this canvas. Shorten
                the text above for the full thought.
              </p>
            )}
            {!text.trim() && (
              <p className={styles.trimNotice}>
                Add card text before downloading a PNG.
              </p>
            )}
            <button
              className={styles.previewButton}
              type="button"
              onClick={confirmPreview}
              disabled={!canvasReady}
            >
              {downloadReady ? "Preview confirmed" : "Confirm this preview"}
            </button>
            <button
              className={styles.downloadButton}
              type="button"
              onClick={downloadCard}
              disabled={!downloadReady}
            >
              <span aria-hidden="true">↓</span> Download PNG
            </button>
            <p className={styles.status} role="status" aria-live="polite">
              {message}
            </p>
          </div>
        </div>
      ) : (
        <div className={styles.emptyState}>
          <span aria-hidden="true">✳</span>
          <h3>Your first highlight is waiting</h3>
          <p>
            Answer a reflection prompt first, then come back to shape one
            thought into a card.
          </p>
        </div>
      )}
    </section>
  );
}
