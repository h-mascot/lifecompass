import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const mode = "ok";
const DRAFT_STORAGE_KEY = "life-compass:guest:typed-draft-v1";
const DRAFT_STATE_KEY = "life-compass:guest:typed-draft-key-v1";

// UI contract assumptions: /guest?mode=ok renders the current question as an
// h1 and its free-text answer as the first textbox. Recovery controls are
// buttons named "Enable typed draft recovery", "Save typed draft for one
// reload", and "Resume typed draft". The serialized storage format stays
// opaque to this test: it asserts marker absence in storage, the DOM, and the
// document-start probe of an opener-created copy.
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
    throw new Error("Opener-copy privacy acceptance requires an HTTP loopback URL");
  }
  return url.origin;
}

function unsupported(detail) {
  return new Error(`Unsupported guest opener-copy privacy UI: ${detail}`);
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
    throw unsupported('expected the explicit "Enable typed draft recovery" action');
  }
}

async function enableTypedRecovery(page) {
  const enable = await typedEnableAction(page);
  await requireVisible(page.getByText(/shared[ -]device/i), "shared-device privacy warning");
  await enable.click();
  return requireVisible(page.getByRole("button", {
    name: "Save typed draft for one reload",
    exact: true,
  }), '"Save typed draft for one reload" after explicit opt-in');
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
}

function storageScanFn(markers) {
  return (sentinels) => {
    const scan = (storage) => {
      const hits = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key === null) continue;
        const value = storage.getItem(key) ?? "";
        if (
          sentinels.some((marker) => key.includes(marker) || value.includes(marker))
        )
          hits.push(key);
      }
      return hits;
    };
    return {
      session: scan(window.sessionStorage),
      local: scan(window.localStorage),
    };
  };
}

async function storageSentinelKeys(page, markers) {
  return page.evaluate(storageScanFn(markers), markers);
}

function assertNoSentinels(report, detail) {
  assert.deepEqual(
    report.session,
    [],
    `${detail}: no sentinel may appear in any sessionStorage key name or value`,
  );
  assert.deepEqual(
    report.local,
    [],
    `${detail}: no sentinel may appear in any localStorage key name or value`,
  );
}

async function assertBodyAndFieldsClean(page, marker, detail) {
  const found = await page.locator("body").evaluate((body, sentinel) => {
    const fields = body.querySelectorAll("input, textarea");
    return (
      body.innerText.includes(sentinel) ||
      [...fields].some((field) => field.value.includes(sentinel))
    );
  }, marker);
  assert.equal(found, false, `${detail}: the sentinel must not appear in the DOM or field values`);
}

test(
  "opener-created copies never observe the typed draft and only its own reload resumes it",
  async (t) => {
    const { answers, context, evidence, hmr, origin, page } = await journey(t);
    const guestUrl = `${origin}/guest?mode=${mode}`;
    const sentinels = [answers.token, answers.first, answers.second];

    // Case 1: explicit opt-in plus save must leave only an opaque draft value.
    await openEditor(page, origin);
    const firstQuestion = await questionText(page);
    await (await answerField(page)).fill(answers.first);
    await clickAcceptingOnly(page, await enableTypedRecovery(page));
    try {
      await page.waitForFunction(
        (key) => {
          const value = window.sessionStorage.getItem(key);
          return typeof value === "string" && value.length > 0;
        },
        DRAFT_STORAGE_KEY,
        { timeout: 3_000 },
      );
    } catch {
      throw unsupported("the saved draft wrapper did not appear in sessionStorage");
    }
    const stored = await page.evaluate(
      (key) => window.sessionStorage.getItem(key),
      DRAFT_STORAGE_KEY,
    );
    assert.equal(
      typeof stored === "string" && stored.length > 0,
      true,
      "saving must place an opaque draft value in sessionStorage",
    );
    assertNoSentinels(
      await storageSentinelKeys(page, sentinels),
      "after saving in the source tab",
    );

    // Case 2: an opener-created copy is probed at document start and after load.
    await context.addInitScript((markers) => {
      // Popup placeholders start as about:blank, where storage access is
      // denied and which Chromium may promote into the first real document,
      // so a single document-start run can land too early. Scan once in the
      // first real document instead; the app clears the draft only after
      // hydration, so this capture still precedes any app activity.
      let captured = false;
      const record = () => {
        if (captured) return;
        if (location.protocol !== "http:" && location.protocol !== "https:")
          return;
        const scan = (storage) => {
          const hits = [];
          for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key === null) continue;
            const value = storage.getItem(key) ?? "";
            if (
              markers.some((marker) => key.includes(marker) || value.includes(marker))
            )
              hits.push(key);
          }
          return hits;
        };
        try {
          window.__lcPrivacyProbe = {
            session: scan(window.sessionStorage),
            local: scan(window.localStorage),
          };
          captured = true;
        } catch {
          // Storage still denied: keep waiting for the real document.
        }
      };
      record();
      if (!captured) {
        const poll = setInterval(record, 0);
        setTimeout(() => clearInterval(poll), 5_000);
      }
    }, sentinels);
    const [copy] = await Promise.all([
      context.waitForEvent("page"),
      page.evaluate(() => window.open("/guest?mode=ok", "_blank")),
    ]);
    await copy.waitForFunction(
      () => window.__lcPrivacyProbe !== undefined,
      undefined,
      { timeout: 3_000 },
    ).catch(() => {
      throw unsupported("document-start privacy probe missing in the opener-created copy");
    });
    const startScan = await copy.evaluate(
      () => window.__lcPrivacyProbe,
    );
    assertNoSentinels(startScan, "opener-created copy at document start");
    await copy.waitForLoadState("load");
    await requireVisible(
      copy.getByRole("heading", { name: "Recover after a reload" }),
      "the draft panel heading in the opener-created copy",
    );
    assertNoSentinels(
      await storageSentinelKeys(copy, sentinels),
      "opener-created copy after load",
    );
    await assertBodyAndFieldsClean(copy, answers.token, "opener-created copy after load");
    assert.equal(
      await resumeAction(copy).isVisible().catch(() => false),
      false,
      "the opener-created copy must not offer Resume typed draft",
    );

    // Case 3: only the source tab's own accepted reload can resume the draft.
    await acceptedReload(page, guestUrl);
    await requireVisible(
      resumeAction(page),
      'explicit "Resume typed draft" after the accepted reload',
    );
    assert.equal(
      await (await answerField(page)).inputValue(),
      "",
      "the answer field must stay blank before Resume",
    );
    assertNoSentinels(
      await storageSentinelKeys(page, sentinels),
      "source tab after reload, before resume",
    );
    await clickAcceptingOnly(page, resumeAction(page));
    await waitForRestoredDraft(page, firstQuestion, answers.first);

    // Case 4: a fresh independent tab sees neither the draft nor its offer.
    const fresh = await context.newPage();
    let freshResponse;
    try {
      freshResponse = await fresh.goto(`/guest?mode=${mode}`, { waitUntil: "load" });
    } catch {
      throw unsupported("the loopback guest route did not load in a fresh tab");
    }
    if (!freshResponse || freshResponse.status() >= 400)
      throw unsupported("expected a successful /guest?mode=ok response in a fresh tab");
    await requireVisible(
      fresh.getByRole("heading", { name: "Recover after a reload" }),
      "the draft panel heading in a fresh tab",
    );
    assertNoSentinels(
      await storageSentinelKeys(fresh, sentinels),
      "fresh independent tab",
    );
    await assertBodyAndFieldsClean(fresh, answers.token, "fresh independent tab");
    assert.equal(
      await resumeAction(fresh).isVisible().catch(() => false),
      false,
      "a fresh independent tab must not offer Resume typed draft",
    );

    await assertEvidenceClean(evidence, hmr, t);
  },
);

test(
  "a browser-duplicated tab consumes its cloned handoff once and never resumes it",
  async (t) => {
    const { answers, context, evidence, hmr, origin, page } = await journey(t);
    const guestUrl = `${origin}/guest?mode=${mode}`;
    const sentinels = [answers.token, answers.first, answers.second];

    // Source: opt in, type the draft, save. The handoff is sealed at rest.
    await openEditor(page, origin);
    const sourceQuestion = await questionText(page);
    await (await answerField(page)).fill(answers.first);
    await clickAcceptingOnly(page, await enableTypedRecovery(page));
    try {
      await page.waitForFunction(
        (key) => {
          const value = window.sessionStorage.getItem(key);
          return typeof value === "string" && value.length > 0;
        },
        DRAFT_STORAGE_KEY,
        { timeout: 10_000 },
      );
    } catch {
      throw unsupported("the saved draft wrapper did not appear in sessionStorage");
    }

    // Native Duplicate Tab cannot be driven from automation (no browser-menu
    // control in this environment), so the clone is simulated faithfully:
    // exactly once, from before the application starts, cloning per-tab
    // sessionStorage and the history entry state, then never re-injected.
    const sourceState = await page.evaluate(() =>
      JSON.parse(JSON.stringify(window.history.state)),
    );
    const sourceEntries = await page.evaluate(() => {
      const entries = [];
      for (let index = 0; index < window.sessionStorage.length; index += 1) {
        const key = window.sessionStorage.key(index);
        if (key === null) continue;
        entries.push([key, window.sessionStorage.getItem(key)]);
      }
      return entries;
    });

    const duplicate = await context.newPage();
    await duplicate.addInitScript(
      ({ entries, state, storageKey, historyKey }) => {
        // Simulated native Duplicate Tab (labeled): a browser-native duplicate
        // clones the tab's sessionStorage and its history entry state exactly
        // once, before any page script of the duplicated tab runs, and never
        // re-clones on a later reload of the duplicate.
        const initialNavigation =
          performance.getEntriesByType("navigation")[0]?.type === "navigate";
        if (!initialNavigation) {
          window.__lcCloneProbe = {
            initialNavigation: false,
            wrapperSealedAtStart: null,
            keyPresentAtStart: null,
          };
          return;
        }
        for (const [key, value] of entries)
          window.sessionStorage.setItem(key, value);
        window.history.replaceState(state, "");
        const wrapper = window.sessionStorage.getItem(storageKey);
        window.__lcCloneProbe = {
          initialNavigation: true,
          wrapperSealedAtStart:
            typeof wrapper === "string" &&
            wrapper.length > 0 &&
            !wrapper.includes("SYNTHETIC"),
          keyPresentAtStart:
            !!window.history.state &&
            typeof window.history.state === "object" &&
            typeof window.history.state[historyKey] === "string",
        };
      },
      {
        entries: sourceEntries,
        state: sourceState,
        storageKey: DRAFT_STORAGE_KEY,
        historyKey: DRAFT_STATE_KEY,
      },
    );
    await duplicate.goto(guestUrl, { waitUntil: "load" });

    // Positive setup proof is required before any absence-of-resume verdict.
    assert.deepEqual(
      await duplicate.evaluate(() => window.__lcCloneProbe),
      { initialNavigation: true, wrapperSealedAtStart: true, keyPresentAtStart: true },
      "clone setup must be proven inside the guarded init before app code runs",
    );
    assertNoSentinels(
      await storageSentinelKeys(duplicate, sentinels),
      "duplicated tab at document start",
    );
    assert.equal(
      await resumeAction(duplicate).isVisible().catch(() => false),
      false,
      "the duplicate's first load must discard the cloned handoff, never offer it",
    );

    // A later reload of the duplicate must not re-clone or resume anything.
    await duplicate.reload({ waitUntil: "load", timeout: 10_000 });
    assert.equal(
      await resumeAction(duplicate).isVisible().catch(() => false),
      false,
      "the duplicated tab must never resume after its first-load discard",
    );
    assertNoSentinels(
      await storageSentinelKeys(duplicate, sentinels),
      "duplicated tab after reload",
    );
    await assertBodyAndFieldsClean(duplicate, answers.token, "duplicated tab after reload");

    // The source tab still owns its handoff and resumes exactly once.
    await acceptedReload(page, guestUrl);
    await requireVisible(resumeAction(page), 'explicit "Resume typed draft" in the source tab');
    await clickAcceptingOnly(page, resumeAction(page));
    await waitForRestoredDraft(page, sourceQuestion, answers.first);

    await assertEvidenceClean(evidence, hmr, t);
  },
);
