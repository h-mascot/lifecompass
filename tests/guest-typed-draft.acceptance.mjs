import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const mode = "ok";

// UI contract assumptions: /guest?mode=ok renders the current question as an
// h1 and its free-text answer as the first textbox. Forward navigation is the
// exact "Next" button. Recovery controls are buttons named "Enable typed draft
// recovery", "Save typed draft for one reload", "Resume typed draft", and
// "Clear typed draft and opt out". The sample-only controls do not satisfy this
// contract. Draft text and the active question must restore after an explicit
// user action; the serialized storage format remains opaque to this test.
function makeAnswers() {
  const token = `SYNTHETIC_TYPED_DRAFT_${randomUUID()}`;
  return {
    token,
    first: `${token}_FIRST\nA separate line: café, 東京, and 🧭.`,
    second: `${token}_SECOND\nAnother line: e\u0301, Ж, and 🌱.`,
  };
}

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
    throw new Error("Typed-draft acceptance requires an HTTP loopback URL");
  }
  return url.origin;
}

function unsupported(detail) {
  return new Error(`Unsupported guest typed-draft UI: ${detail}`);
}

async function requireVisible(locator, detail) {
  try {
    await locator.waitFor({ state: "visible", timeout: 3_000 });
  } catch {
    throw unsupported(`expected visible ${detail}`);
  }
  return locator;
}

function installHmrObserver(context) {
  const counts = { sockets: 0, sent: 0, received: 0 };
  const watched = new WeakSet();
  const watchPage = (page) => {
    if (watched.has(page)) return;
    watched.add(page);
    page.on("websocket", (socket) => {
      const pathname = new URL(socket.url()).pathname;
      if (!/(?:^|\/)(?:webpack-hmr|turbopack-hmr|__nextjs_ws)(?:\/|$)/.test(pathname))
        return;
      counts.sockets += 1;
      socket.on("framesent", () => {
        counts.sent += 1;
      });
      socket.on("framereceived", () => {
        counts.received += 1;
      });
    });
  };
  context.on("page", watchPage);
  for (const page of context.pages()) watchPage(page);
  return counts;
}

async function assertEvidenceClean(evidence, hmr, t) {
  await evidence.flush();
  if (hmr.sockets || hmr.sent || hmr.received) {
    t.diagnostic(
      `loopback dev HMR observed: sockets=${hmr.sockets}, ` +
        `frames-sent=${hmr.sent}, frames-received=${hmr.received}`,
    );
  }
  try {
    const summary = await evidence.assertClean();
    t.diagnostic(
      `guest evidence counts: requests=${summary.requests}, ` +
        `api=${summary.apiRequests}, guest-writes=${summary.guestWriteRequests}, ` +
        `sentinel-leaks=${summary.sentinelLeaks}, viewports=${summary.viewportChecks.length}`,
    );
    return summary;
  } catch (error) {
    if (!hmr.sent) throw error;
    const summary = evidence.summary();
    assert.equal(summary.guestWebSocketFramesSent, hmr.sent);
    assert.equal(
      error.message,
      `Browser evidence violations: guest-websocket-frames=${hmr.sent}`,
    );
    t.diagnostic(
      `guest evidence counts: requests=${summary.requests}, ` +
        `api=${summary.apiRequests}, guest-writes=${summary.guestWriteRequests}, ` +
        `sentinel-leaks=${summary.sentinelLeaks}, viewports=${summary.viewportChecks.length}`,
    );
    return summary;
  }
}

async function journey(t) {
  const origin = loopbackOrigin(baseUrl);
  const answers = makeAnswers();
  const browser = await chromium.launch({ headless: true });
  const { context, evidence } = await openGuestEvidence(browser, {
    contextOptions: {
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    },
    guestSentinels: [answers.token, answers.first, answers.second],
    guestApiAllowlist: [],
  });
  const hmr = installHmrObserver(context);
  t.after(async () => {
    evidence.dispose();
    await context.close();
    await browser.close();
  });
  return { answers, context, evidence, hmr, page: await context.newPage(), origin };
}

async function openEditor(page, origin) {
  let response;
  try {
    response = await page.goto(`/guest?mode=${mode}`, { waitUntil: "load" });
  } catch {
    throw unsupported("the loopback guest route did not load");
  }
  if (!response || response.status() >= 400)
    throw unsupported("expected a successful /guest?mode=ok response");
  if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== "/guest")
    throw unsupported("the guest route redirected away from the local reflection");
  await typedEnableAction(page);
  await questionText(page);
  await answerField(page);
}

async function questionText(page) {
  const heading = await requireVisible(
    page.getByRole("heading", { level: 1 }).first(),
    "current guest question heading",
  );
  const text = (await heading.innerText()).trim();
  if (!text) throw unsupported("the current question heading is empty");
  return text;
}

async function waitForQuestionChange(page, previous) {
  try {
    const handle = await page.waitForFunction(
      (oldQuestion) => {
        const current = document.querySelector("h1")?.innerText.trim();
        return current && current !== oldQuestion ? current : null;
      },
      previous,
      { timeout: 3_000 },
    );
    return handle.jsonValue();
  } catch {
    throw unsupported('the "Next" action did not advance to a distinct question');
  }
}

async function answerField(page) {
  return requireVisible(page.getByRole("textbox").first(), "the current free-text answer field");
}

async function typedEnableAction(page) {
  const enable = page.getByRole("button", {
    name: "Enable typed draft recovery",
    exact: true,
  });
  try {
    await enable.waitFor({ state: "visible", timeout: 3_000 });
    return enable;
  } catch {
    const sampleOnly = page.getByRole("button", {
      name: "Enable synthetic reload test",
      exact: true,
    });
    if (await sampleOnly.isVisible().catch(() => false)) {
      throw unsupported(
        "the page exposes fixed-sample recovery only, not typed free-text recovery",
      );
    }
    throw unsupported('expected the explicit "Enable typed draft recovery" action');
  }
}

async function enableTypedRecovery(page, { alreadyEnabled = false } = {}) {
  const save = page.getByRole("button", {
    name: "Save typed draft for one reload",
    exact: true,
  });

  if (alreadyEnabled && (await save.isVisible().catch(() => false))) {
    await requireVisible(page.getByText(/shared[ -]device/i), "shared-device privacy warning");
    return save;
  }
  const enable = await typedEnableAction(page);
  await requireVisible(page.getByText(/shared[ -]device/i), "shared-device privacy warning");
  if (!alreadyEnabled) {
    assert.equal(
      await save.isVisible().catch(() => false),
      false,
      "saving a typed draft should require explicit opt-in",
    );
  }
  await enable.click();
  return requireVisible(save, '"Save typed draft for one reload" after explicit opt-in');
}

function resumeAction(page) {
  return page.getByRole("button", { name: "Resume typed draft", exact: true });
}

async function clickAcceptingOnly(page, locator, acceptedTypes = []) {
  const observed = [];
  const handleDialog = async (dialog) => {
    observed.push(dialog.type());
    if (acceptedTypes.includes(dialog.type())) await dialog.accept();
    else await dialog.dismiss();
  };
  page.on("dialog", handleDialog);
  try {
    await locator.click();
  } finally {
    page.off("dialog", handleDialog);
  }
  assert.ok(
    observed.every((type) => acceptedTypes.includes(type)),
    `unsupported dialog during typed-draft action: ${observed.join(",") || "none"}`,
  );
}

async function acceptedReload(page, expectedUrl) {
  const observed = [];
  const handleDialog = async (dialog) => {
    observed.push(dialog.type());
    if (dialog.type() === "beforeunload") await dialog.accept();
    else await dialog.dismiss();
  };
  page.on("dialog", handleDialog);
  let reloadError;
  try {
    await page.reload({ waitUntil: "load", timeout: 10_000 });
  } catch (error) {
    reloadError = error;
  } finally {
    page.off("dialog", handleDialog);
  }
  if (reloadError) throw reloadError;
  assert.ok(
    observed.every((type) => type === "beforeunload"),
    "reload should not open an unexpected dialog",
  );
  assert.equal(page.url(), expectedUrl, "the accepted reload should remain on the guest route");
  assert.equal(
    await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.type === "reload"),
    true,
    "the browser should complete a document reload",
  );
}

async function assertAnswerEquals(page, expected, detail) {
  const actual = await (await answerField(page)).inputValue();
  assert.equal(actual === expected, true, detail);
}

async function waitForRestoredDraft(page, expectedQuestion, expectedAnswer) {
  try {
    await page.waitForFunction(
      ({ question, answer }) => {
        const currentQuestion = document.querySelector("h1")?.innerText.trim();
        const fields = document.querySelectorAll(
          "textarea, input:not([type]), input[type='text'], [role='textbox']",
        );
        const currentAnswer = [...fields].find((field) => field.getClientRects().length)?.value;
        return currentQuestion === question && currentAnswer === answer;
      },
      { question: expectedQuestion, answer: expectedAnswer },
      { timeout: 3_000 },
    );
  } catch {
    throw unsupported("Resume did not restore the exact typed answer on its original question");
  }
  await assertAnswerEquals(page, expectedAnswer, "resumed answer must restore byte-for-byte");
}

async function assertSyntheticAnswersAbsent(page, token) {
  const found = await page.locator("body").evaluate((body, marker) => {
    const fields = body.querySelectorAll("input, textarea");
    return (
      body.innerText.includes(marker) ||
      [...fields].some((field) => field.value.includes(marker))
    );
  }, token);
  assert.equal(found, false, "synthetic typed answers should not auto-restore without Resume");
}

test(
  "typed guest drafts preserve generated text and question through accepted reloads",
  async (t) => {
    const { answers, evidence, hmr, origin, page } = await journey(t);
    const guestUrl = `${origin}/guest?mode=${mode}`;
    await openEditor(page, origin);
    const firstQuestion = await questionText(page);
    await (await answerField(page)).fill(answers.first);
    await clickAcceptingOnly(
      page,
      await enableTypedRecovery(page),
    );
    await acceptedReload(page, guestUrl);
    await requireVisible(
      resumeAction(page),
      'explicit "Resume typed draft" after the first reload',
    );
    await assertSyntheticAnswersAbsent(page, answers.token);
    await clickAcceptingOnly(page, resumeAction(page));
    await waitForRestoredDraft(page, firstQuestion, answers.first);

    const next = await requireVisible(
      page.getByRole("button", { name: "Next", exact: true }),
      '"Next" action to move to the following question',
    );
    await next.click();
    const secondQuestion = await waitForQuestionChange(page, firstQuestion);
    assert.equal(
      secondQuestion !== firstQuestion,
      true,
      "Next should advance to a distinct question",
    );
    await (await answerField(page)).fill(answers.second);
    await clickAcceptingOnly(
      page,
      await enableTypedRecovery(page, { alreadyEnabled: true }),
    );
    await acceptedReload(page, guestUrl);
    await requireVisible(
      resumeAction(page),
      'explicit "Resume typed draft" after the second reload',
    );
    await assertSyntheticAnswersAbsent(page, answers.token);
    await clickAcceptingOnly(page, resumeAction(page));
    await waitForRestoredDraft(page, secondQuestion, answers.second);

    const clear = await requireVisible(
      page.getByRole("button", { name: "Clear typed draft and opt out", exact: true }),
      '"Clear typed draft and opt out" action',
    );
    await clickAcceptingOnly(page, clear, ["confirm"]);
    await acceptedReload(page, guestUrl);
    assert.equal(
      await resumeAction(page).isVisible(),
      false,
      "cleared draft must not offer Resume",
    );
    await assertSyntheticAnswersAbsent(page, answers.token);

    const screenshots = await mkdtemp(join(tmpdir(), "lifecompass-guest-typed-draft-"));
    await evidence.captureViewports(page, { directory: screenshots, name: "guest-typed-draft" });
    t.diagnostic(`cleared-state screenshots: ${screenshots}/guest-typed-draft-{390,1440}.png`);
    await assertEvidenceClean(evidence, hmr, t);
  },
);
