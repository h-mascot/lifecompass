import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
// UI contract assumptions: the loopback panel uses the quoted typed-draft
// actions below and restores the typed quick-mode fixture saved at opt-in;
// edits made after saving are lost on reload. Serialized keys stay opaque.
const fixture = Object.freeze({
  mode: "quick",
  question: "Three Words",
  answer: "SYNTHETIC_FIXED_SAMPLE_V1",
});
const unrelatedAnswer = "SYNTHETIC_UNRELATED_TYPED_SENTINEL_74A1";
const blockedAnswer = "SYNTHETIC_BLOCKED_WRITE_SENTINEL_58D3";
const sentinels = [fixture.answer, unrelatedAnswer, blockedAnswer];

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
    throw new Error("Guest recovery acceptance requires an HTTP loopback URL");
  }
  return url.origin;
}

function unsupported(detail) {
  return new Error(`Unsupported guest local-recovery UI: ${detail}`);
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
    await evidence.assertClean();
  } catch (error) {
    if (!hmr.sent) throw error;
    const summary = evidence.summary();
    assert.equal(summary.guestWebSocketFramesSent, hmr.sent);
    assert.equal(
      error.message,
      `Browser evidence violations: guest-websocket-frames=${hmr.sent}`,
    );
  }
}

async function journey(t) {
  const origin = loopbackOrigin(baseUrl);
  const browser = await chromium.launch({ headless: true });
  const { context, evidence } = await openGuestEvidence(browser, {
    contextOptions: {
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    },
    guestSentinels: sentinels,
    guestApiAllowlist: [],
  });
  const hmr = installHmrObserver(context);
  t.after(async () => {
    evidence.dispose();
    await context.close();
    await browser.close();
  });
  return { context, evidence, hmr, page: await context.newPage() };
}

async function quickAnswerField(page) {
  await requireVisible(
    page.getByRole("heading", { name: fixture.question, exact: true }),
    `quick-mode question heading ${JSON.stringify(fixture.question)}`,
  );
  return requireVisible(
    page.getByRole("textbox").first(),
    "quick-mode answer field",
  );
}

async function openQuickEditor(page) {
  let response;
  try {
    response = await page.goto(`/guest?mode=${fixture.mode}`, { waitUntil: "load" });
  } catch {
    throw unsupported("the loopback guest route did not load");
  }
  if (!response || response.status() >= 400)
    throw unsupported("expected a successful /guest?mode=quick response");
  return quickAnswerField(page);
}

async function clickHandlingDialogs(page, locator, acceptedTypes = []) {
  const observed = [];
  const handleDialog = async (dialog) => {
    const type = dialog.type();
    observed.push(type);
    if (acceptedTypes.includes(type)) await dialog.accept();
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
    `unsupported dialog during guest recovery action: ${observed.join(",") || "none"}`,
  );
}

async function completeReload(page, expectedDialogs = null) {
  const observed = [];
  const acceptDialog = async (dialog) => {
    observed.push(dialog.type());
    await dialog.accept();
  };
  page.on("dialog", acceptDialog);
  let reloadError;
  try {
    await page.reload({ waitUntil: "load", timeout: 10_000 });
  } catch (error) {
    reloadError = error;
  } finally {
    page.off("dialog", acceptDialog);
  }
  if (reloadError) throw reloadError;
  if (expectedDialogs) {
    assert.deepEqual(
      observed,
      expectedDialogs,
      "reload should complete with the expected dialog sequence",
    );
  }
}

async function enableRecovery(page) {
  await requireVisible(
    page.getByText(/shared[ -]device/i),
    "explicit shared-device warning",
  );
  const enable = await requireVisible(
    page.getByRole("button", { name: "Enable typed draft recovery", exact: true }),
    '"Enable typed draft recovery" action',
  );
  await clickHandlingDialogs(page, enable);
  return requireVisible(
    page.getByRole("button", { name: "Save typed draft for one reload", exact: true }),
    '"Save typed draft for one reload" action after opt-in',
  );
}

function resumeAction(page) {
  return page.getByRole("button", { name: /resume typed draft/i });
}

async function assertNoResume(page) {
  assert.equal(
    await resumeAction(page).isVisible(),
    false,
    "single-use sample must not remain resumable",
  );
}

async function assertAnswerBlank(page) {
  const answer = await requireVisible(
    page.getByRole("textbox").first(),
    "quick-mode answer field after reload",
  );
  assert.equal(await answer.inputValue(), "");
}

async function assertNoUnrelatedAnswer(page) {
  const values = await page.locator("input, textarea").evaluateAll((fields) =>
    fields.map((field) => field.value),
  );
  assert.equal(
    values.includes(unrelatedAnswer),
    false,
    "unrelated typed answer must not be restored",
  );
  assert.equal(values.includes(blockedAnswer), false, "blocked-write answer must not be restored");
}

function testOptions() {
  return {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  };
}

test(
  "guest recovery defaults off after an accepted full reload",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    const guestUrl = `${loopbackOrigin(baseUrl)}/guest?mode=${fixture.mode}`;
    const answer = await openQuickEditor(page);
    await requireVisible(
      page.getByText(/shared[ -]device/i),
      "explicit shared-device warning",
    );
    await requireVisible(
      page.getByRole("button", { name: "Enable typed draft recovery", exact: true }),
      '"Enable typed draft recovery" action, left off by default',
    );
    await answer.fill(unrelatedAnswer);
    await completeReload(page, ["beforeunload"]);
    assert.equal(page.url(), guestUrl);
    await assertAnswerBlank(page);
    await assertNoResume(page);
    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "opt-in restores only the saved typed draft once after an explicit resume",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    const guestUrl = `${loopbackOrigin(baseUrl)}/guest?mode=${fixture.mode}`;
    const answer = await openQuickEditor(page);
    const saveSample = await enableRecovery(page);
    await answer.fill(fixture.answer);
    await clickHandlingDialogs(page, saveSample);
    await answer.fill(unrelatedAnswer);
    await completeReload(page, ["beforeunload"]);
    assert.equal(page.url(), guestUrl);
    const resume = await requireVisible(
      resumeAction(page),
      'explicit "Resume typed draft" action',
    );
    await assertAnswerBlank(page);
    await assertNoUnrelatedAnswer(page);
    await clickHandlingDialogs(page, resume);
    const restoredAnswer = await quickAnswerField(page);
    assert.equal(
      await page
        .getByRole("heading", { name: fixture.question, exact: true })
        .innerText(),
      fixture.question,
    );
    assert.equal(await restoredAnswer.inputValue(), fixture.answer);
    await assertNoResume(page);
    await assertNoUnrelatedAnswer(page);
    await completeReload(page, ["beforeunload"]);
    await assertNoResume(page);
    await assertAnswerBlank(page);
    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "an unresumed sample offer expires on the next completed reload",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    await openQuickEditor(page);
    const saveDraft = await enableRecovery(page);
    const answer = await quickAnswerField(page);
    await answer.fill(fixture.answer);
    await clickHandlingDialogs(page, saveDraft);
    // The typed answer stays in the editor, so the accepted reload warns.
    await completeReload(page, ["beforeunload"]);
    await requireVisible(
      resumeAction(page),
      'first-reload "Resume typed draft" action',
    );
    await assertAnswerBlank(page);
    await completeReload(page, []);
    await assertNoResume(page);
    await assertAnswerBlank(page);
    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "clearing a pending sample remains cleared after reload",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    await openQuickEditor(page);
    const saveDraft = await enableRecovery(page);
    const answer = await quickAnswerField(page);
    await answer.fill(fixture.answer);
    await clickHandlingDialogs(page, saveDraft);
    await completeReload(page, ["beforeunload"]);
    await requireVisible(
      resumeAction(page),
      'explicit "Resume typed draft" action before clearing',
    );
    const clear = await requireVisible(
      page.getByRole("button", {
        name: /clear.*(?:sample|recovery|saved)|opt.?out/i,
      }),
      "a visible clear or opt-out action",
    );
    await clickHandlingDialogs(page, clear, ["confirm"]);
    // Clearing removes the stored recovery immediately; it does not touch the
    // active editor, so this assertion is about the stored-recovery state.
    await assertNoResume(page);
    // The reload itself is silent: the earlier accepted reload already blanked
    // the editor, so no unsaved-answer warning can fire here.
    await completeReload(page, []);
    // Post-reload, the cleared recovery stays cleared and the editor is blank.
    await assertNoResume(page);
    await assertAnswerBlank(page);
    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "blocked sample writes show an error and retain the current edit",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    const answer = await openQuickEditor(page);
    const saveSample = await enableRecovery(page);
    await answer.fill(blockedAnswer);
    await page.evaluate(() => {
      const nativeSetItem = Storage.prototype.setItem;
      const session = window.sessionStorage;
      Storage.prototype.setItem = function (key, value) {
        if (this === session)
          throw new DOMException(
            "Synthetic session write blocked",
            "QuotaExceededError",
          );
        return nativeSetItem.call(this, key, value);
      };
    });
    await clickHandlingDialogs(page, saveSample);
    const writeError = page
      .locator('[role="alert"], [role="status"]')
      .filter({ hasText: /storage|save|recovery|device/i })
      .first();
    await requireVisible(writeError, "accessible storage-write failure message");
    assert.equal(await answer.inputValue(), blockedAnswer);
    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "an opener-created same-origin copy starts fresh and stays fresh after its source closes",
  testOptions(),
  async (t) => {
    const { page, evidence, hmr } = await journey(t);
    await openQuickEditor(page);
    const saveDraft = await enableRecovery(page);
    const answer = await quickAnswerField(page);
    await answer.fill(fixture.answer);
    await clickHandlingDialogs(page, saveDraft);
    await completeReload(page, ["beforeunload"]);
    await requireVisible(resumeAction(page), 'source tab "Resume typed draft" action');

    // This is an opener-created same-origin copy, not the browser's Duplicate Tab command.
    await page.evaluate(() => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Open same-origin synthetic copy";
      button.addEventListener("click", () =>
        window.open(window.location.href, "guest-synthetic-copy"),
      );
      document.body.append(button);
    });
    const [copy] = await Promise.all([
      page.waitForEvent("popup", { timeout: 5_000 }).catch(() => null),
      clickHandlingDialogs(
        page,
        page.getByRole("button", {
          name: "Open same-origin synthetic copy",
          exact: true,
        }),
      ),
    ]);
    if (!copy) throw unsupported("Chromium did not create the same-origin opener copy");
    assert.ok(await copy.opener(), "copy must retain an opener for this synthetic scenario");
    await copy.waitForLoadState("load");
    assert.equal(new URL(copy.url()).origin, new URL(page.url()).origin);
    await quickAnswerField(copy);
    // The typed journey refuses to arm draft recovery inside an
    // opener-created copy: the enable action stays, but it must not reach the
    // save control and must never offer the source draft (an opener-created
    // copy starts fresh). This is distinct from the simulated duplicate-tab
    // case, which clones history state; a copy has no cloned history.
    await clickHandlingDialogs(
      copy,
      copy.getByRole("button", { name: "Enable typed draft recovery", exact: true }),
    );
    await requireVisible(
      copy.getByText(/has an opener/i),
      "opener refusal notice in the copy",
    );
    assert.equal(
      await copy
        .getByRole("button", { name: "Save typed draft for one reload", exact: true })
        .isVisible()
        .catch(() => false),
      false,
      "opener copy must not reach the typed-draft save control",
    );
    await assertNoResume(copy);
    await page.close();
    await completeReload(copy, []);
    // With the source closed the copy is an opener-free fresh tab: typed
    // recovery may arm, and there is still nothing to resume.
    await enableRecovery(copy);
    await assertNoResume(copy);
    await assertEvidenceClean(evidence, hmr, t);
  },
);
