import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import Module, { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = process.cwd();
process.env.NODE_PATH = join(root, "node_modules");
Module._initPaths();
const buildDirectory = mkdtempSync(
  join(tmpdir(), "lifecompass-guest-downloads-"),
);
try {
  execFileSync(
    process.execPath,
    [
      resolve(root, "node_modules/typescript/bin/tsc"),
      "--target",
      "ES2022",
      "--module",
      "commonjs",
      "--moduleResolution",
      "node",
      "--esModuleInterop",
      "--skipLibCheck",
      "--strict",
      "--outDir",
      buildDirectory,
      "src/lib/guest-downloads.ts",
    ],
    { cwd: root, stdio: "pipe" },
  );
} catch (error) {
  rmSync(buildDirectory, { recursive: true, force: true });
  throw error;
}

assert.equal(typeof globalThis.window, "undefined");
assert.equal(typeof globalThis.document, "undefined");
const localRequire = createRequire(import.meta.url);
const { downloadData, downloadPdf } = localRequire(
  join(buildDirectory, "guest-downloads.js"),
);
const { QUESTIONS } = localRequire(join(buildDirectory, "questions.js"));

const blobs = new Map();
const anchors = [];
let nextUrl = 0;
let openWindow;
globalThis.self = globalThis;
globalThis.window = globalThis;
globalThis.document = {
  body: {
    appendChild(anchor) {
      anchor.attached = true;
    },
  },
  createElement() {
    const anchor = {
      click() {
        anchor.clicked = true;
      },
      remove() {
        anchor.attached = false;
      },
    };
    anchors.push(anchor);
    return anchor;
  },
};
globalThis.window.open = (...args) => openWindow?.(...args) ?? null;
URL.createObjectURL = (blob) => {
  const url = `blob:guest-download-${++nextUrl}`;
  blobs.set(url, blob);
  return url;
};
URL.revokeObjectURL = () => {};

function marker(mode, questionId, suffix) {
  return `${mode.toUpperCase()}_${questionId.toUpperCase()}_${suffix}`;
}

function createReflection(mode, { unsupported = false } = {}) {
  const responses = {};
  for (const question of QUESTIONS.filter((item) =>
    item.modes.includes(mode),
  )) {
    let value;
    if (question.type === "calendar") {
      value = {
        January: marker(mode, question.id, "JANUARY"),
        December: marker(mode, question.id, "DECEMBER_FINAL"),
      };
      if (unsupported) value.November = "東京 🌱";
    } else if (question.type === "rating") {
      value = {
        personal_growth: 1,
        work_career: 2,
        health_fitness: 3,
        relationships: 4,
        fun_recreation: 5,
        finances: 6,
        spirituality: 7,
      };
    } else if (question.type === "list") {
      const long = `${marker(mode, question.id, "UNBROKEN_")}${"X".repeat(1400)}_FINAL`;
      value = [long, marker(mode, question.id, "LIST_LAST_FINAL")];
    } else if (question.id === "gratitude") {
      value = "";
    } else {
      value = `${marker(mode, question.id, "FIRST")}\n${marker(mode, question.id, "FINAL_LINE")}`;
      if (unsupported && question.id === "best_moments")
        value += "\nCJK 東京 and emoji 🌱 🎉";
    }
    responses[question.id] = {
      questionId: question.id,
      value,
      updatedAt: new Date("2026-12-01T12:00:00.000Z"),
    };
  }

  return {
    id: `synthetic-${mode}`,
    userId: "synthetic-user",
    year: 2026,
    period: "year_end",
    mode,
    responses,
    progress: Object.keys(responses).length,
    completed: true,
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    completedAt: new Date("2026-12-31T23:59:00.000Z"),
    syncedAt: new Date("2026-12-31T23:59:30.000Z"),
    localOnly: true,
  };
}

function lastAnchor() {
  return anchors.at(-1);
}

async function anchorBlob(anchor) {
  return blobs.get(anchor.href);
}

test("loads the client module in an SSR runtime without DOM globals", () => {
  assert.equal(typeof downloadPdf, "function");
  assert.equal(typeof downloadData, "function");
});

test("exports full portable JSON for all modes", async () => {
  for (const mode of ["quick", "ok", "deep"]) {
    const reflection = createReflection(mode, { unsupported: mode === "deep" });
    const original = JSON.parse(JSON.stringify(reflection));
    await downloadData(reflection);

    const anchor = lastAnchor();
    assert.equal(anchor.download, `life-compass-2026-year_end.json`);
    assert.equal(anchor.clicked, true);
    assert.equal(anchor.attached, false);
    const json = JSON.parse(await (await anchorBlob(anchor)).text());
    assert.deepEqual(json, original);
    assert.equal(json.responses.gratitude.value, "");
    assert.equal(json.startedAt, "2026-01-01T00:00:00.000Z");
    if (mode === "deep")
      assert.equal(json.responses.calendar.value.November, "東京 🌱");
  }
});

test("downloads complete, paginated PDFs for Quick, Just Ok, and Deep Think", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("guest export attempted a network request");
  };
  try {
    for (const mode of ["quick", "ok", "deep"]) {
      await downloadPdf(createReflection(mode));
      const anchor = lastAnchor();
      assert.equal(anchor.download, "life-compass-2026-year_end.pdf");
      assert.equal(anchor.clicked, true);
      const bytes = Buffer.from(await (await anchorBlob(anchor)).arrayBuffer());
      const pdf = bytes.toString("latin1");
      assert.match(pdf, /^%PDF-/);
      assert.match(pdf, /\/ToUnicode\b/);
      assert.ok((pdf.match(/\/Type \/Page\b/g) ?? []).length > 1);
    }
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("uses a signposted, local device-font print view for unsupported glyphs", async () => {
  let writtenHtml = "";
  let printCalls = 0;
  let printHandler;
  const printButton = {
    addEventListener(_name, handler) {
      printHandler = handler;
    },
  };
  const printableWindow = {
    opener: {},
    document: {
      open() {},
      write(html) {
        writtenHtml = html;
      },
      close() {},
      getElementById(id) {
        return id === "print" ? printButton : null;
      },
    },
    focus() {},
    print() {
      printCalls += 1;
    },
  };
  openWindow = () => printableWindow;

  await downloadPdf(createReflection("deep", { unsupported: true }));

  assert.match(writtenHtml, /fonts installed on this device/);
  assert.match(writtenHtml, /Print \/ Save as PDF/);
  assert.match(writtenHtml, /東京/);
  assert.match(writtenHtml, /🌱/);
  assert.match(writtenHtml, /December: DEEP_CALENDAR_DECEMBER_FINAL/);
  assert.doesNotMatch(writtenHtml, /(?:src|href)="https?:/i);
  assert.equal(printableWindow.opener, null);
  assert.equal(typeof printHandler, "function");
  printHandler();
  assert.equal(printCalls, 1);
  openWindow = undefined;
});

test("downloads a printable HTML fallback when Chromium blocks a new window", async () => {
  openWindow = () => null;
  await downloadPdf(createReflection("deep", { unsupported: true }));
  const anchor = lastAnchor();
  const html = await (await anchorBlob(anchor)).text();
  assert.equal(anchor.download, "life-compass-2026-year_end.print.html");
  assert.match(html, /東京/);
  assert.match(html, /File → Print/);
  assert.match(html, /⌘P or Ctrl\+P/);
  assert.match(html, /select Save as PDF/);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(html, /id="print"/i);
  assert.doesNotMatch(html, /(?:src|href)="https?:/i);
  openWindow = undefined;
});

test.after(() => rmSync(buildDirectory, { recursive: true, force: true }));
