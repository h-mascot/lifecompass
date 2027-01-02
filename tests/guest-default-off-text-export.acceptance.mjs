import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const mode = "ok";
// Opt-in only for a local development server. Without this flag, all HMR
// frames remain strict guest evidence violations.
const allowLoopbackDevHmr = process.env.LIFECOMPASS_GUEST_ALLOW_LOOPBACK_DEV_HMR === "1";
// Matches the named, opt-in session key in 0a82a57. Only presence is observed;
// this test never reads or prints its value and never enables recovery.
const guestDraftKey = "life-compass:guest:typed-draft-v1";

function loopbackOrigin(value) {
  if (!value) throw new Error("LIFECOMPASS_GUEST_BASE_URL is required");
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "::1"].includes(hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error("Guest text-export acceptance requires an HTTP loopback URL");
  }
  return url.origin;
}

function observeLoopbackDevHmr(page, appOrigin) {
  const app = new URL(appOrigin);
  const expectedProtocol = app.protocol === "https:" ? "wss:" : "ws:";
  const counts = { sockets: 0, framesSent: 0 };
  page.on("websocket", (socket) => {
    const url = new URL(socket.url());
    if (
      url.protocol !== expectedProtocol ||
      url.hostname !== app.hostname ||
      url.port !== app.port ||
      url.pathname !== "/_next/webpack-hmr" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return;
    }
    counts.sockets += 1;
    socket.on("framesent", () => {
      counts.framesSent += 1;
    });
  });
  return counts;
}

async function requireVisible(locator, label) {
  await locator.waitFor({ state: "visible", timeout: 3_000 });
  return locator;
}

async function assertDraftKeyAbsent(page, stage) {
  const present = await page.evaluate((key) => {
    const storage = window.sessionStorage;
    for (let index = 0; index < storage.length; index += 1) {
      if (storage.key(index) === key) return true;
    }
    return false;
  }, guestDraftKey);
  const absent = !present;
  assert.equal(absent, true, `${stage}: default-off guest draft key should remain absent`);
}

async function assertNoUploadControls(page) {
  for (const role of ["button", "link"]) {
    const actions = page.getByRole(role, { name: /\bupload\b/i });
    for (let index = 0; index < (await actions.count()); index += 1) {
      assert.equal(
        await actions.nth(index).isVisible(),
        false,
        "guest flow should not offer upload controls",
      );
    }
  }
  assert.equal(
    await page.locator('input[type="file"]').count(),
    0,
    "guest flow should not expose a file upload input",
  );
}

async function currentQuestion(page) {
  const heading = await requireVisible(
    page.getByRole("heading", { level: 1 }).first(),
    "current question heading",
  );
  return (await heading.innerText()).trim();
}

async function waitForQuestion(page, title) {
  await requireVisible(
    page.getByRole("heading", { name: title, exact: true }),
    `question heading ${title}`,
  );
}

async function answerField(page) {
  return requireVisible(page.getByRole("textbox").first(), "first guest answer field");
}

async function assertTextAnswer(page, expected) {
  const field = await answerField(page);
  const matches = await field.evaluate(
    (element, value) => element.tagName === "TEXTAREA" && element.value === value,
    expected,
  );
  assert.equal(matches, true, "the multiline text answer should be preserved exactly");
}

async function saveDownload(download, directory, name, extension) {
  assert.equal(extname(download.suggestedFilename()).toLowerCase(), extension);
  const destination = join(directory, `${name}${extension}`);
  await download.saveAs(destination);
  const file = await readFile(destination);
  assert.ok((await stat(destination)).size > 100, "downloaded export should contain data");
  return { destination, file };
}

async function assertPdfText(pdfPath, textPath, expectedMarkers) {
  const result = spawnSync(
    "/usr/bin/python3",
    ["-m", "pymupdf", "gettext", pdfPath, "-output", textPath],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, "PDF text extraction should succeed");
  const text = (await readFile(textPath, "utf8")).replace(/\s+/g, " ");
  for (const marker of expectedMarkers) {
    assert.equal(
      text.includes(marker.replace(/\s+/g, " ")),
      true,
      "downloaded PDF should retain each complete answer line",
    );
  }
}

async function assertEvidenceClean(evidence, hmr, t) {
  await evidence.flush();
  const summary = evidence.summary();
  t.diagnostic(
    `guest evidence counts: requests=${summary.requests}, ` +
      `api=${summary.apiRequests}, guest-writes=${summary.guestWriteRequests}, ` +
      `sentinel-leaks=${summary.sentinelLeaks}, ` +
      `guest-websocket-frames=${summary.guestWebSocketFramesSent}, ` +
      `viewports=${summary.viewportChecks.length}`,
  );

  try {
    return await evidence.assertClean({ viewportWidths: [390, 1440] });
  } catch (error) {
    if (!allowLoopbackDevHmr || !hmr.framesSent) throw error;
    assert.equal(summary.guestWebSocketFramesSent, hmr.framesSent);
    assert.equal(
      error.message,
      `Browser evidence violations: guest-websocket-frames=${hmr.framesSent}`,
    );
    t.diagnostic(
      `accepted explicitly opted-in loopback dev HMR: ` +
        `sockets=${hmr.sockets}, frames-sent=${hmr.framesSent}`,
    );
    return summary;
  }
}

test("Just Ok text export stays local with typed draft recovery off", async (t) => {
  const origin = loopbackOrigin(baseUrl);
  const runId = randomUUID().replaceAll("-", "");
  const firstLine = `SYNTHETIC_EXPORT_LINE_ONE_${runId} — café; Καλημέρα.`;
  const secondLine = `SYNTHETIC_EXPORT_LINE_TWO_${runId} — naïve; Привет, мир.`;
  const multilineAnswer = `${firstLine}\n${secondLine}`;
  const artifactDirectory = join(tmpdir(), "lifecompass-guest-default-off-export", runId);
  await mkdir(artifactDirectory, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  let setup;
  try {
    setup = await openGuestEvidence(browser, {
      contextOptions: {
        baseURL: origin,
        viewport: { width: 390, height: 844 },
        acceptDownloads: true,
      },
      guestSentinels: [firstLine, secondLine, runId],
      guestApiAllowlist: [],
    });
  } catch (error) {
    await browser.close();
    throw error;
  }
  const { context, evidence } = setup;
  t.after(async () => {
    evidence.dispose();
    await context.close();
    await browser.close();
  });

  const page = await context.newPage();
  const hmr = allowLoopbackDevHmr
    ? observeLoopbackDevHmr(page, origin)
    : { sockets: 0, framesSent: 0 };
  const response = await page.goto(`/guest?mode=${mode}`, { waitUntil: "load" });
  assert.ok(response && response.status() < 400, "Just Ok guest route should load locally");
  assert.equal(new URL(page.url()).origin, origin, "guest route should remain on loopback");
  assert.equal(new URL(page.url()).pathname, "/guest");
  await assertNoUploadControls(page);

  const enableRecovery = await requireVisible(
    page.getByRole("button", { name: "Enable typed draft recovery", exact: true }),
    "off-by-default typed draft recovery control",
  );
  assert.equal(await enableRecovery.isVisible(), true);
  assert.equal(
    await page
      .getByRole("button", { name: "Save typed draft for one reload", exact: true })
      .isVisible(),
    false,
    "draft saving should remain unavailable until the user opts in",
  );
  await assertDraftKeyAbsent(page, "initial editor state");

  assert.equal(await currentQuestion(page), "Title Your Year");
  const titleAnswer = await answerField(page);
  assert.equal(
    await titleAnswer.evaluate((element) => element.tagName === "TEXTAREA"),
    true,
    "the edited text question should use a multiline field",
  );
  await titleAnswer.fill(multilineAnswer);
  await assertDraftKeyAbsent(page, "after typing the multiline answer");

  await page.getByRole("button", { name: "Next", exact: true }).click();
  await waitForQuestion(page, "Three Words");
  await assertDraftKeyAbsent(page, "after moving forward");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await waitForQuestion(page, "Title Your Year");
  await assertTextAnswer(page, multilineAnswer);
  await assertDraftKeyAbsent(page, "after moving back");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await waitForQuestion(page, "Three Words");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector("h1")?.innerText.trim() !== "Three Words",
    undefined,
    { timeout: 3_000 },
  );
  await assertDraftKeyAbsent(page, "after skipping the next question");

  for (let index = 0; index < 40; index += 1) {
    const review = page.getByRole("button", { name: "Review answers", exact: true });
    if (await review.isVisible().catch(() => false)) break;
    const previous = await currentQuestion(page);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.waitForFunction(
      (title) => {
        const next = document.querySelector("h1")?.innerText.trim();
        return Boolean(next && next !== title);
      },
      previous,
      { timeout: 3_000 },
    );
    await assertDraftKeyAbsent(page, "while advancing through the editor");
    if (index === 39) throw new Error("Just Ok editor did not reach Review answers");
  }

  await page.getByRole("button", { name: "Review answers", exact: true }).click();
  await requireVisible(
    page.getByRole("heading", { name: "Take a look back", exact: true }),
    "review heading",
  );
  const reviewContainsBothLines = await page.locator("body").evaluate(
    (body, markers) => markers.every((marker) => body.innerText.includes(marker)),
    [firstLine, secondLine],
  );
  assert.equal(reviewContainsBothLines, true, "review should show both synthetic answer lines");
  await assertDraftKeyAbsent(page, "on the review screen");

  await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
  await requireVisible(
    page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }),
    "local PDF export action",
  );
  await requireVisible(
    page.getByRole("button", { name: "Download my reflection (JSON)", exact: true }),
    "local JSON export action",
  );
  await assertDraftKeyAbsent(page, "after finishing the reflection");
  await evidence.captureViewports(page, {
    directory: artifactDirectory,
    name: "just-ok-complete",
  });
  await page.setViewportSize({ width: 390, height: 844 });

  const [jsonDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my reflection (JSON)", exact: true }).click(),
  ]);
  const json = await saveDownload(jsonDownload, artifactDirectory, "just-ok-reflection", ".json");
  const portable = JSON.parse(json.file.toString("utf8"));
  assert.equal(portable.completed, true, "JSON export should be a completed reflection");
  assert.equal(
    portable.responses.year_title.value === multilineAnswer,
    true,
    "JSON export should preserve both answer lines and their newline",
  );
  await assertDraftKeyAbsent(page, "after JSON export");

  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).click(),
  ]);
  const pdf = await saveDownload(pdfDownload, artifactDirectory, "just-ok-reflection", ".pdf");
  assert.equal(pdf.file.subarray(0, 5).toString("ascii"), "%PDF-");
  await assertPdfText(
    pdf.destination,
    join(artifactDirectory, "just-ok-reflection.txt"),
    [firstLine, secondLine],
  );
  await assertDraftKeyAbsent(page, "after PDF export");

  await evidence.flush();
  const counts = evidence.summary();
  t.diagnostic(
    `Just Ok export safe counts: ${JSON.stringify({
      requests: counts.requests,
      nonLoopbackRequests: counts.nonLoopbackRequests,
      apiRequests: counts.apiRequests,
      guestWriteRequests: counts.guestWriteRequests,
      sentinelLeaks: counts.sentinelLeaks,
      consoleErrors: counts.consoleErrors,
      pageErrors: counts.pageErrors,
      failedRequests: counts.failedRequests,
      http5xxResponses: counts.http5xxResponses,
      webSocketFramesSent: counts.webSocketFramesSent,
      viewportChecks: counts.viewportChecks,
    })}`,
  );
  const summary = await assertEvidenceClean(evidence, hmr, t);
  assert.equal(summary.apiRequests, 0, "guest export should not call an API");
  assert.equal(summary.guestWriteRequests, 0, "guest export should not issue a write");
  t.diagnostic(`synthetic JSON, PDF, extracted text and screenshots: ${artifactDirectory}`);
});
