import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const ANSWER = "Bf7Res9Qm2Xk4Lw8Zn3Tp5Vc1Hj";
const ANSWER_ACCEPTED_EXIT = "Cd8Ghi3Rn5Ym6Oa9Pq2Rs4Tt7Uu";

function checkedLoopbackOrigin(value) {
  if (!value) throw new Error("LIFECOMPASS_GUEST_BASE_URL is required");
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const octets = hostname.split(".");
  const isIpv4Loopback =
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    (hostname !== "localhost" && hostname !== "::1" && !isIpv4Loopback) ||
    url.username ||
    url.password
  ) {
    throw new Error("Guest same-document navigation test requires an HTTP loopback URL");
  }
  return url.origin;
}

assert.equal(ANSWER.length, 27, "synthetic Back/Forward answer must be 27 chars");
assert.equal(ANSWER_ACCEPTED_EXIT.length, 27, "accepted-exit answer must be 27 chars");

async function storageValues(page) {
  return page.evaluate(() => {
    const out = [];
    for (const store of [window.sessionStorage, window.localStorage]) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index);
        out.push(`${key}=${String(store.getItem(key))}`);
      }
    }
    return out;
  });
}

async function assertStorageFreeOf(page, sentinel) {
  const entries = await storageValues(page);
  assert.equal(
    entries.some((entry) => entry.includes(sentinel)),
    false,
    `typed answer must never reach persistent storage (saw ${entries.length} entries)`,
  );
}

function watchDevHmr(page) {
  const devHmr = { sockets: 0, framesSent: 0, framesReceived: 0, guestPhaseActive: true };
  const watch = (target) => {
    target.on("websocket", (socket) => {
      const pathname = new URL(socket.url()).pathname;
      if (!/(?:^|\/)(?:webpack-hmr|__nextjs_ws)(?:\/|$)/.test(pathname)) return;
      devHmr.sockets += 1;
      socket.on("framesent", () => {
        if (!devHmr.guestPhaseActive) return;
        devHmr.framesSent += 1;
      });
      socket.on("framereceived", () => {
        if (!devHmr.guestPhaseActive) return;
        devHmr.framesReceived += 1;
      });
    });
  };
  watch(page);
  devHmr.watch = watch;
  // Frames sent by a document's HMR socket after the guest phase ended (for
  // example, on the replaced authenticated document) are not guest frames;
  // stop counting them so this page-level counter matches the evidence
  // harness's guest-phase-only accounting.
  devHmr.endGuestPhase = () => {
    devHmr.guestPhaseActive = false;
  };
  return devHmr;
}

async function assertTrafficClean(evidence, devHmr, t) {
  if (devHmr.sockets || devHmr.framesSent || devHmr.framesReceived) {
    t.diagnostic(
      `loopback dev HMR observed: sockets=${devHmr.sockets}, frames-sent=${devHmr.framesSent}, frames-received=${devHmr.framesReceived}`,
    );
  }
  try {
    await evidence.assertClean();
  } catch (error) {
    const snapshot = evidence.summary();
    const failed = (snapshot.requestTrace ?? []).filter((entry) => entry.kind === "failed");
    for (const entry of failed) {
      t.diagnostic(
        `failed request: method=${entry.method ?? "GET"} route=${entry.path} type=${entry.type} reason=${entry.cause ?? "unknown"}`,
      );
    }
    if (!devHmr.framesSent) throw error;
    await evidence.flush();
    const summary = evidence.summary();
    assert.equal(summary.guestWebSocketFramesSent, devHmr.framesSent);
    assert.equal(
      error.message,
      `Browser evidence violations: guest-websocket-frames=${devHmr.framesSent}`,
    );
  }
}

// Waits until the named button is enabled (or, with enabled=false, disabled)
// so a fixture never races a control that the app is still gating.
async function waitForButtonEnabled(page, label, enabled = true) {
  const button = page.getByRole("button", { name: label, exact: true });
  await button.waitFor();
  await page.waitForFunction(
    ([selector, expected]) => {
      const target = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent?.includes(selector),
      );
      return target instanceof HTMLButtonElement && target.disabled === !expected;
    },
    [label, enabled],
    { timeout: 10000 },
  );
}

// Tracks every HTTP request a page issues and resolves only when none is in
// flight. A navigation that starts while a request is still in flight aborts
// it, so a fixture that navigates away must drain first; a request that never
// completes surfaces here with its full identity instead of an abort later.
function trackInflight(page) {
  const pending = new Set();
  const done = (request) => pending.delete(request);
  page.on("request", (request) => pending.add(request));
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  return {
    async waitDrained(timeout = 15000) {
      const start = Date.now();
      while (pending.size > 0) {
        if (Date.now() - start > timeout) {
          throw new Error(
            `requests still in flight after ${timeout}ms: ${[...pending].map((request) => request.url()).join(", ")}`,
          );
        }
        await page.waitForTimeout(100);
      }
    },
  };
}

async function openGuestOnHome(browser, answer, initScript) {
  const origin = checkedLoopbackOrigin(baseUrl);
  const { context, evidence } = await openGuestEvidence(browser, {
    contextOptions: { baseURL: origin, viewport: { width: 390, height: 844 } },
    guestSentinels: Array.isArray(answer) ? answer : [answer],
    guestApiAllowlist: [],
  });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  const devHmr = watchDevHmr(page);
  await page.goto(origin + "/");
  // Let the home route's own idle prefetches finish so no speculative request
  // is still in flight when the guest entry navigation happens.
  await page.waitForTimeout(1200);
  const realmProbe = `realm-${Math.random().toString(36).slice(2)}`;
  await page.evaluate((probe) => {
    window.__guestRealmProbe = probe;
  }, realmProbe);
  return { context, evidence, page, realmProbe, origin, devHmr };
}

async function enterGuestEditMode(page) {
  await page.click(".homePrimary");
  await page.waitForURL("**/guest**");
  const editor = page.locator("textarea").first();
  await editor.waitFor();
  return editor;
}

async function assertRestoredAnswer(page, answer) {
  await page.waitForFunction(
    (expected) => document.querySelector("textarea")?.value === expected,
    answer,
    { timeout: 5000 },
  );
  assert.equal(await page.locator("textarea").first().inputValue(), answer,
    "Forward must restore only the current answer");
}

test(
  "same-document Back and Forward retain the unsaved guest answer without a dialog",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(browser, ANSWER);
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    const recordDialog = (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    };
    page.on("dialog", recordDialog);

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(ANSWER);
    assert.equal(await editor.inputValue(), ANSWER, "typed input should reach the editor");
    await assertStorageFreeOf(page, ANSWER);

    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    const editorAfter = page.locator("textarea").first();
    await editorAfter.waitFor();

    assert.equal(await editorAfter.inputValue(), ANSWER, "Back/Forward must retain the unsaved answer");
    assert.deepEqual(dialogs, [], "no dialog may fire during same-document Back/Forward");
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "Back/Forward must stay within the same document realm",
    );
    await assertStorageFreeOf(page, ANSWER);

    // With content restored, a real reload must still warn (safeguard intact);
    // accept the warning so the realm is replaced.
    page.off("dialog", recordDialog);
    const reloadPromise = page.reload();
    const warning = await page.waitForEvent("dialog", { timeout: 5000 });
    assert.equal(warning.type(), "beforeunload", "a reload with restored content must warn");
    await warning.accept();
    await reloadPromise;
    const editorAfterReload = page.locator("textarea").first();
    await editorAfterReload.waitFor();
    assert.equal(
      await editorAfterReload.inputValue(),
      "",
      "a real reload must start from an empty editor (memory is realm-scoped)",
    );
    assert.notEqual(
      await page.evaluate((probe) => window.__guestRealmProbe ?? null, realmProbe),
      realmProbe,
      "the reload must have replaced the document realm",
    );
    await assertStorageFreeOf(page, ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

async function assertFreshJsonExport(page) {
  await completeGuestRun(page, "", false, true);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my reflection (JSON)", exact: true }).click(),
  ]);
  const exported = JSON.stringify(JSON.parse(await readFile(await download.path(), "utf8")));
  assert.ok(exported.includes(ANSWER));
  assert.ok(!exported.includes(ANSWER_ACCEPTED_EXIT));
}

test(
  "one insertion survives Back/Forward on initial Start and after a confirmed Home discard",
  { skip: baseUrl ? false : "set LIFECOMPASS_GUEST_BASE_URL to a running loopback guest route" },
  async (t) => {
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(
      browser,
      [ANSWER_ACCEPTED_EXIT, ANSWER],
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    async function checkSingleInsertion(answer) {
      const editor = await enterGuestEditMode(page);
      assert.equal(await editor.inputValue(), "", "Start must open a blank editor");
      await editor.focus();
      await page.keyboard.insertText(answer);
      assert.equal(await editor.inputValue(), answer);
      await page.goBack();
      await page.waitForURL((url) => url.pathname === "/");
      await page.locator(".homePrimary").first().waitFor();
      await page.goForward();
      await page.waitForURL("**/guest**");
      await assertRestoredAnswer(page, answer);
      assert.equal(await page.evaluate(() => window.__guestRealmProbe), realmProbe);
      await assertStorageFreeOf(page, answer);
    }

    await checkSingleInsertion(ANSWER_ACCEPTED_EXIT);
    const confirm = page.waitForEvent("dialog", { timeout: 5000 });
    const leave = page.getByRole("link", { name: "Life Compass home" }).first().click();
    const dialog = await confirm;
    assert.equal(dialog.type(), "confirm");
    await dialog.accept();
    await leave;
    await page.waitForURL((url) => url.pathname === "/");
    await checkSingleInsertion(ANSWER);

    await assertFreshJsonExport(page);
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "an accepted guest exit keeps the tab memory cleared across Back and Forward",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(
      browser,
      ANSWER_ACCEPTED_EXIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    const recordDialog = (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    };

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(ANSWER_ACCEPTED_EXIT);
    assert.equal(await editor.inputValue(), ANSWER_ACCEPTED_EXIT);

    const confirmPromise = page.waitForEvent("dialog", { timeout: 5000 });
    const exitClick = page
      .getByRole("link", { name: "Life Compass home" })
      .first()
      .click();
    const dialog = await confirmPromise;
    assert.equal(dialog.type(), "confirm", "the guarded guest exit must still confirm");
    await dialog.accept();
    await exitClick;
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    page.on("dialog", recordDialog);

    await page.goBack();
    await page.waitForURL("**/guest**");
    const editorAfterBack = page.locator("textarea").first();
    await editorAfterBack.waitFor();
    assert.equal(
      await editorAfterBack.inputValue(),
      "",
      "content the user consented to clear must not come back on Back",
    );
    assert.deepEqual(
      dialogs,
      [],
      "Back must not warn after an accepted exit; only the accepted confirm fired",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the accepted exit and Back stay in the same document realm",
    );
    await assertStorageFreeOf(page, ANSWER_ACCEPTED_EXIT);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a saved guest draft survives same-document Back and Forward sealed and single-use",
  {
    skip:
      baseUrl && process.env.LIFECOMPASS_GUEST_ALLOW_LOOPBACK_DEV_HMR === "1"
        ? false
        : "set LIFECOMPASS_GUEST_BASE_URL and LIFECOMPASS_GUEST_ALLOW_LOOPBACK_DEV_HMR to an explicitly running loopback guest route",
  },
  async (t) => {
    const SAVED_ANSWER = "Ef9Jkl4Sm7Zn2Qa5Rb8Tc1Vd3Wg";
    assert.equal(SAVED_ANSWER.length, 27, "saved-draft answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(browser, SAVED_ANSWER);
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    const recordDialog = (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    };

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(SAVED_ANSWER);

    await page.getByRole("button", { name: "Enable typed draft recovery", exact: true }).click();
    await page.getByRole("button", { name: "Save typed draft for one reload", exact: true }).click();
    await page.getByRole("button", { name: "Clear typed draft and opt out", exact: true }).waitFor();

    const wrapperBefore = await page.evaluate(() =>
      window.sessionStorage.getItem("life-compass:guest:typed-draft-v1"),
    );
    assert.ok(wrapperBefore, "saving must store the sealed draft wrapper");
    assert.equal(
      wrapperBefore.includes(SAVED_ANSWER),
      false,
      "the stored draft must stay sealed (no plaintext)",
    );
    await assertStorageFreeOf(page, SAVED_ANSWER);

    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    const editorAfter = page.locator("textarea").first();
    await editorAfter.waitFor();

    assert.equal(await editorAfter.inputValue(), SAVED_ANSWER, "Back/Forward must retain the answer");
    assert.deepEqual(dialogs, [], "no dialog may fire during same-document Back/Forward");
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "Back/Forward must stay within the same document realm",
    );
    const wrapperAfter = await page.evaluate(() =>
      window.sessionStorage.getItem("life-compass:guest:typed-draft-v1"),
    );
    assert.equal(wrapperAfter, wrapperBefore, "Back/Forward must not consume or alter the saved draft");
    assert.equal(wrapperAfter.includes(SAVED_ANSWER), false, "the wrapper must remain sealed");

    page.off("dialog", recordDialog);
    const reloadPromise = page.reload();
    const warning = await page.waitForEvent("dialog", { timeout: 5000 });
    assert.equal(warning.type(), "beforeunload", "a reload with a saved draft must warn");
    await warning.accept();
    await reloadPromise;

    const resume = page.getByRole("button", { name: "Resume typed draft", exact: true });
    await resume.waitFor();
    await resume.click();
    const editorRestored = page.locator("textarea").first();
    await editorRestored.waitFor();
    assert.equal(
      await editorRestored.inputValue(),
      SAVED_ANSWER,
      "the reload-after-traversal must still resume the exact saved answer once",
    );
    const wrapperConsumed = await page.evaluate(() =>
      window.sessionStorage.getItem("life-compass:guest:typed-draft-v1"),
    );
    assert.equal(wrapperConsumed, null, "the saved draft must be single-use after resume");
    await assertStorageFreeOf(page, SAVED_ANSWER);

    // Discard is full: the retained same-entry copy is thrown away with the
    // saved draft, so the cleared session's answers cannot come back through
    // Back/Forward.
    await page.getByRole("button", { name: "Clear typed draft and opt out", exact: true }).click();
    await page
      .getByText("Saved draft cleared. Recovery is off, and your current edit stays open.")
      .waitFor();
    await assertStorageFreeOf(page, SAVED_ANSWER);
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    const editorAfterDiscardRoundTrip = page.locator("textarea").first();
    await editorAfterDiscardRoundTrip.waitFor();
    assert.equal(
      await editorAfterDiscardRoundTrip.inputValue(),
      "",
      "a fully discarded session's answers must not return through Back/Forward",
    );

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);


test(
  "a fresh guest start in the same tab begins blank after Back (paired run A)",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const FRESH_ANSWER = "Gh2Mno5Tp8Aq3Rb6Sc9Ud1Ve4Wf";
    assert.equal(FRESH_ANSWER.length, 27, "fresh-start answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(
      browser,
      FRESH_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(FRESH_ANSWER);
    assert.equal(await editor.inputValue(), FRESH_ANSWER);

    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);

    // A fresh same-tab start must begin blank: no resurrection of the
    // abandoned unsaved answer, zero dialogs, same document realm.
    await enterGuestEditMode(page);
    const editorFresh = page.locator("textarea").first();
    assert.equal(
      await editorFresh.inputValue(),
      "",
      "a fresh start in the same tab must be blank after Back",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the paired fresh-start run");
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the fresh start stays in the same document realm",
    );
    await assertStorageFreeOf(page, FRESH_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "completed results stay isolated from fresh starts and return only on the same entry",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const DONE_ANSWER = "Jk4Pqr7Vs1Bt5Cw8Xd2Yz6Ae3Ff";
    assert.equal(DONE_ANSWER.length, 27, "completed-run answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(
      browser,
      DONE_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(DONE_ANSWER);
    // Walk the wizard to a completed result, mirroring the export journey.
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();

    // Genuine return to the same entry restores the completed result screen.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();
    assert.deepEqual(dialogs, [], "no dialog may fire in the completed traversal");
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the completed traversal stays in the same document realm",
    );

    // A fresh same-tab start must not expose the completed results or exports.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await enterGuestEditMode(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "a fresh start must not expose the completed answers",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "a fresh start must not expose the completed export actions",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire across the isolation run");
    await assertStorageFreeOf(page, DONE_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a synthetic sign-in transition discards retained answers in UI and exports",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const SIGNIN_ANSWER = "Mm6Stu9Xv3Dw7Ey1Fz4Ga8Ch5Bi";
    assert.equal(SIGNIN_ANSWER.length, 27, "sign-in answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      SIGNIN_ANSWER,
    );
    const inflight = trackInflight(page);
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("requestfailed", (request) => {
      const url = new URL(request.url());
      console.log(
        `FAILED-REQ method=${request.method()} route=${url.pathname}${url.search} type=${request.resourceType()} reason=${request.failure()?.errorText ?? "unknown"}`,
      );
    });

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(SIGNIN_ANSWER);
    assert.equal(await editor.inputValue(), SIGNIN_ANSWER);

    // Leave the guest entry intentionally (the typed document warns; the user
    // is going to sign in, so the warning is accepted), then start the
    // genuine sign-in route from home: the sign-in link navigates to /auth
    // inside this document, and the app completes sign-in by replacing the
    // document (location.replace).
    const backWarning = page.waitForEvent("dialog", { timeout: 5000 }).catch(() => null);
    const backRun = page.goBack().catch((error) => String(error).split("\n")[0]);
    const warning = await backWarning;
    if (warning) {
      assert.equal(warning.type(), "beforeunload");
      await warning.accept();
    }
    await backRun;
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    dialogs.push("accepted-beforeunload");
    await page.click(".homeSignIn");
    await page.waitForURL("**/auth**");
    // The first auth document must finish its own loads before the fixture
    // replaces it, or the replace aborts them.
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await inflight.waitDrained();
    await page
      .waitForFunction(
        () =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("/sound.svg")),
        undefined,
        { timeout: 15000 },
      )
      .catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    // The guest phase ended when the user left to sign in; the app completes
    // sign-in by replacing the document (location.replace), which destroys
    // the realm-scoped memory.
    devHmr.endGuestPhase();
    evidence.enterAuthenticatedPhase();
    await page.evaluate(() => location.replace(origin + "/auth?post-signin"));
    await page.waitForURL("**/auth?post-signin**", { timeout: 15000 }).catch(() => {});
    // Let the replaced landing page finish every load it started so the
    // original-tab navigation below cannot abort any of them: wait for
    // networkidle, drain every in-flight request, then wait until a
    // hydration-painted background has a completed resource entry (CSS loads
    // it once per document, so once the entry exists nothing is left to
    // abort), and drain once more.
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await inflight.waitDrained();
    await page
      .waitForFunction(
        () =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("/sound.svg")),
        undefined,
        { timeout: 15000 },
      )
      .catch(() => {});
    await page.waitForTimeout(500);
    await inflight.waitDrained();

    // The document was replaced, so the realm-scoped memory is gone; the
    // original tab now loads a fresh guest start.
    await page.goto(origin + "/guest?mode=quick");
    const editorAfter = page.locator("textarea").first();
    await editorAfter.waitFor();
    assert.equal(
      await editorAfter.inputValue(),
      "",
      "retained answers must not return after a sign-in transition",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not surface after a sign-in transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      false,
      "the sign-in transition must have replaced the document realm",
    );
    assert.deepEqual(
      dialogs,
      ["accepted-beforeunload"],
      "exactly the accepted leave warning may fire in the sign-in fixture",
    );
    await assertStorageFreeOf(page, SIGNIN_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "synthetic sign-out and account replacement shapes leave nothing to return to",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const SIGNOUT_ANSWER = "Nn7Wvx2Yw5Fx9Gz3Ha6Ib9Dj2Ek";
    assert.equal(SIGNOUT_ANSWER.length, 27, "sign-out answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      SIGNOUT_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    const recordDialog = (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    };

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(SIGNOUT_ANSWER);
    assert.equal(await editor.inputValue(), SIGNOUT_ANSWER);

    // Sign-out (exitAfterLogout) and account replacement both replace the
    // document from the current entry, so the retained copy's entry no longer
    // exists to traverse back to. The typed guest document warns on the
    // replacement; the identity transition proceeds (warning accepted), which
    // is the app's own behavior after the owner confirmed the transition.
    const replaceWarning = page.waitForEvent("dialog", { timeout: 5000 }).catch(() => null);
    const replaceRun = page
      .evaluate(() => location.replace("/auth"))
      .catch(() => {});
    const warning = await replaceWarning;
    if (warning) {
      assert.equal(warning.type(), "beforeunload");
      await warning.accept();
    }
    await replaceRun;
    await page.waitForURL("**/auth**", { timeout: 15000 }).catch(() => {});
    page.on("dialog", recordDialog);
    await page.waitForTimeout(500);
    await page.goBack().catch(() => {});
    await page.waitForTimeout(500);
    if (page.url().startsWith(origin + "/guest")) {
      const editorMaybe = page.locator("textarea").first();
      await editorMaybe.waitFor({ timeout: 5000 }).catch(() => {});
      assert.equal(
        await editorMaybe.inputValue().catch(() => ""),
        "",
        "retained answers must not return when traversing after a sign-out shape",
      );
    }
    await page.goto(origin + "/guest?mode=quick");
    const editorAfter = page.locator("textarea").first();
    await editorAfter.waitFor();
    assert.equal(
      await editorAfter.inputValue(),
      "",
      "a fresh guest start after the sign-out shape must be empty",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not surface after the sign-out shape",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the sign-out fixture");
    await assertStorageFreeOf(page, SIGNOUT_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);


test(
  "Back then blank fresh Start then Back then Forward stays blank end to end",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const TAIL_ANSWER = "Oo8Xyz3Aa6Bb1Cc5Dd8Ee4Ff7Gg";
    assert.equal(TAIL_ANSWER.length, 27, "tail answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(
      browser,
      TAIL_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(TAIL_ANSWER);
    assert.equal(await editor.inputValue(), TAIL_ANSWER);

    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);

    // Blank fresh start.
    await enterGuestEditMode(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the fresh start must be blank",
    );

    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    await page.locator("textarea").first().waitFor({ timeout: 8000 });
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "Back and Forward around the fresh entry must stay blank",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the tail sequence");
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the tail sequence stays in the same document realm",
    );
    await assertStorageFreeOf(page, TAIL_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "abandoned work does not resurrect through a same-URL push after a genuine visit",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const CARD_ANSWER = "Pp1Qrs4Tt7Uu2Vv5Ww8Xx1Yy4Zz";
    assert.equal(CARD_ANSWER.length, 27, "mode-card answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      CARD_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    // Reach the ok entry by push, type, and leave it retained.
    await page.click(".homeResume");
    await page.waitForURL("**/guest**");
    const okUrl = origin + "/guest?mode=ok";
    await page.locator("a[href*='mode=ok']").first().click();
    await page.waitForURL((url) => url.href === okUrl);
    const editor = page.locator("textarea").first();
    await editor.waitFor();
    await editor.focus();
    await page.keyboard.type(CARD_ANSWER);
    assert.equal(await editor.inputValue(), CARD_ANSWER);

    // Positive control: a genuine return to the same entry retains it.
    await page.goBack();
    await page.waitForURL((url) => url.href !== okUrl);
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL((url) => url.href === okUrl);
    const editorControl = page.locator("textarea").first();
    await editorControl.waitFor();
    assert.equal(await editorControl.inputValue(), CARD_ANSWER, "positive control: genuine return retains");

    await page.goBack();
    await page.waitForURL((url) => url.href !== okUrl);
    await page.waitForTimeout(1200);

    // A fresh same-URL push (mode card from the chooser) starts blank.
    await page.locator("a[href*='mode=ok']").first().click();
    await page.waitForURL((url) => url.href === okUrl);
    const editorFresh = page.locator("textarea").first();
    await editorFresh.waitFor();
    assert.equal(
      await editorFresh.inputValue(),
      "",
      "a fresh same-URL push entry must not resurrect abandoned work",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the same-URL push sequence");
    await assertStorageFreeOf(page, CARD_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a sibling tab identity transition discards mounted and retained guest work",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const SIBLING_ANSWER = "Qq5Wrt8Ym2Nv6Bx4Zc7Kp3Js9Hd";
    assert.equal(SIBLING_ANSWER.length, 27, "sibling-transition answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      SIBLING_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    // Mount real retained work: type it, leave to home (retained), and return
    // to the same entry (restored) before any identity transition happens.
    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(SIBLING_ANSWER);
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      SIBLING_ANSWER,
      "the retained answer must be restored before the sibling transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the pre-transition traversal must stay in the same document realm",
    );

    // A sibling tab on the same origin raises the identity transition exactly
    // the way the app does when a session is established or ended (the auth
    // sign-in success path and exitAfterLogout both call
    // broadcastGuestIdentityChange in src/lib/guest-identity-signal.ts; the
    // channel name and key below mirror that module). Driving the real UI
    // transition needs a database-backed session, which is the explicitly
    // reported fixture gap owned by the sole executor.
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await sibling.evaluate(() => {
      localStorage.setItem(
        "life-compass:guest-identity-epoch",
        JSON.stringify({ n: crypto.randomUUID() }),
      );
      const channel = new BroadcastChannel("life-compass:guest-identity");
      channel.postMessage(JSON.stringify({ n: crypto.randomUUID() }));
      channel.close();
    });
    await page
      .waitForFunction(
        () => {
          const field = document.querySelector("textarea");
          return !field || field.value === "";
        },
        undefined,
        { timeout: 5000 },
      )
      .catch(() => {});

    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the mounted answer must be discarded when a sibling tab changes identity",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "no export actions may surface after a sibling identity transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the sibling transition must not replace the guest document",
    );

    // Traversal must not resurrect: the retained copy died with the signal.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "retained answers must not return through traversal after a sibling identity transition",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "no export actions may surface through traversal after a sibling identity transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the post-transition traversal must stay in the same document realm",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the sibling transition fixture");
    await assertStorageFreeOf(page, SIBLING_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a sibling tab identity transition clears retained completed results and export actions",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const DONE_SIBLING_ANSWER = "Zz8Knf3Vw6Rt2Px9Qm4Lb7Cy5Hs";
    assert.equal(DONE_SIBLING_ANSWER.length, 27, "sibling completed answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      DONE_SIBLING_ANSWER,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    // Complete the flow, proving first that the completed result returns on a
    // genuine same-entry traversal before any transition.
    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(DONE_SIBLING_ANSWER);
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();
    assert.deepEqual(dialogs, [], "no dialog may fire before the sibling transition");

    // Leave again so the completed result is retained while this tab sits on
    // home, then raise the sibling identity transition while it is unmounted.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await sibling.evaluate(() => {
      localStorage.setItem(
        "life-compass:guest-identity-epoch",
        JSON.stringify({ n: crypto.randomUUID() }),
      );
      const channel = new BroadcastChannel("life-compass:guest-identity");
      channel.postMessage(JSON.stringify({ n: crypto.randomUUID() }));
      channel.close();
    });

    // Refocus on the completed entry: the retained result must be gone.
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not surface after a sibling identity transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not surface after a sibling identity transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the post-transition return must stay in the same document realm",
    );

    // A further traversal round must not resurrect anything either.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not return through traversal after a sibling identity transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not return through traversal after a sibling identity transition",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the sibling completed fixture");
    await assertStorageFreeOf(page, DONE_SIBLING_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

// Harness-level simulation of a tab that slept through an identity
// transition: storage events are swallowed before any app listener can see
// them and BroadcastChannel never delivers, so only the generation marker
// itself tells the app the transition happened. No application code is
// instrumented; the app source is untouched.
const MISSED_EVENT_INIT = `
  window.addEventListener("storage", (event) => {
    event.stopImmediatePropagation();
  }, true);
  window.BroadcastChannel = class {
    constructor() {}
    postMessage() {}
    close() {}
    addEventListener() {}
    set onmessage(_handler) {}
    get onmessage() {
      return null;
    }
  };
`;

// Harness-level simulation of an unavailable identity signal: the epoch
// marker cannot even be read, on top of the missed-event conditions. The
// original getItem is kept on the window so the fixture can restore it and
// prove the app recovers continuity when the signal becomes readable again.
const UNAVAILABLE_SIGNAL_INIT = `
  window.addEventListener("storage", (event) => {
    event.stopImmediatePropagation();
  }, true);
  // Identity control first (never let a trace block abort this init): the
  // epoch-key read is broken by default and the break state survives
  // document navigations through sessionStorage, so restore/break/fix work
  // across the fixture's gotos. Flags only; no private values.
  const epochKey = "life-compass:guest-identity-epoch";
  const originalGetItem = Storage.prototype.getItem;
  const shouldThrow = () => {
    try {
      return sessionStorage.getItem("life-compass:diag:break-epoch") !== "off";
    } catch {
      return true;
    }
  };
  if (shouldThrow()) {
    Storage.prototype.getItem = function (key) {
      if (key === epochKey) throw new Error("identity signal unavailable");
      return originalGetItem.call(this, key);
    };
  }
  window.__restoreEpochGetItem = () => {
    try {
      sessionStorage.setItem("life-compass:diag:break-epoch", "off");
    } catch {
      // The restore must still remove the thrower in this document.
    }
    Storage.prototype.getItem = originalGetItem;
  };
  window.__breakEpochReads = () => {
    try {
      sessionStorage.setItem("life-compass:diag:break-epoch", "on");
    } catch {
      // The break must still install the thrower in this document.
    }
    Storage.prototype.getItem = function (key) {
      if (key === epochKey) throw new Error("identity signal unavailable");
      return originalGetItem.call(this, key);
    };
  };
  window.__fixEpochReads = () => {
    try {
      sessionStorage.setItem("life-compass:diag:break-epoch", "off");
    } catch {
      // The fix must still remove the thrower in this document.
    }
    Storage.prototype.getItem = originalGetItem;
  };
  // Trace (after control, best effort): event order, a first long-value
  // editor clear, and init crashes — flags only, never private values.
  window.__trace = { events: [], cleared: null, order: 0, errors: [] };
  window.addEventListener("error", (event) => {
    window.__trace.errors.push("init:" + String(event.message ?? "").slice(0, 80));
  }, true);
  for (const eventName of ["focus", "visibilitychange", "pageshow", "storage"]) {
    window.addEventListener(eventName, () => {
      window.__trace.events.push(window.__trace.order++ + ":" + eventName);
    }, true);
  }
  window.addEventListener("pageshow", (event) => {
    window.__trace.events.push(window.__trace.order++ + ":pageshow-persisted=" + event.persisted);
  }, true);
  const markCleared = (label) => {
    if (window.__trace.cleared) return;
    window.__trace.cleared = {
      label,
      events: [...window.__trace.events],
      url: window.location.pathname,
    };
  };
  const startObserver = () => {
    const observer = new MutationObserver(() => {
      const textarea = document.querySelector("textarea");
      if (!textarea || textarea.__traceWatched) return;
      textarea.__traceWatched = true;
      let last = textarea.value;
      const check = () => {
        const now = textarea.value;
        if (
          now === "" &&
          last &&
          last.length > 8 &&
          !window.__trace.cleared &&
          window.location.pathname.startsWith("/guest")
        ) {
          markCleared("value-shrunk-long-to-empty");
        }
        last = now;
      };
      textarea.addEventListener("input", check);
      new MutationObserver(check).observe(textarea, { attributes: true });
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) {
    startObserver();
  } else {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  }
  window.BroadcastChannel = class {
    constructor() {}
    postMessage() {}
    close() {}
    addEventListener() {}
    set onmessage(_handler) {}
    get onmessage() {
      return null;
    }
  };
`;

// A frozen tab misses the events; the app must still reconcile when the tab
// returns to the foreground. This dispatches exactly the reconciliation
// triggers the app listens for.
async function returnTabToForeground(page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
  });
}

async function writeIdentityEpochFrom(sibling) {
  await sibling.evaluate(() => {
    localStorage.setItem(
      "life-compass:guest-identity-epoch",
      JSON.stringify({ n: crypto.randomUUID() }),
    );
  });
}

test(
  "Forward after a sibling identity change on Home keeps only new work across refocus and export",
  { skip: baseUrl ? false : "set LIFECOMPASS_GUEST_BASE_URL to a running loopback guest route" },
  async (t) => {
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      [ANSWER_ACCEPTED_EXIT, ANSWER],
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.insertText(ANSWER_ACCEPTED_EXIT);
    assert.equal(await editor.inputValue(), ANSWER_ACCEPTED_EXIT);
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/");
    await page.locator(".homePrimary").first().waitFor();
    await editor.waitFor({ state: "detached" });

    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await page.evaluate(() => {
      window.addEventListener("storage", (event) => {
        if (event.key === "life-compass:guest-identity-epoch") window.__epochObserved = true;
      });
    });
    await writeIdentityEpochFrom(sibling);
    await page.waitForFunction(() => window.__epochObserved, null, { timeout: 5000 });
    await page.bringToFront();
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(await page.evaluate(() => window.__guestRealmProbe), realmProbe);
    assert.equal(await editor.inputValue(), "", "the previous identity's edit must be gone");

    await editor.focus();
    await page.keyboard.insertText(ANSWER);
    assert.equal(await editor.inputValue(), ANSWER);
    await sibling.bringToFront();
    await page.bringToFront();
    await returnTabToForeground(page);
    await assertRestoredAnswer(page, ANSWER);
    await assertFreshJsonExport(page);
    await assertStorageFreeOf(page, ANSWER_ACCEPTED_EXIT);
    await assertStorageFreeOf(page, ANSWER);
    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a missed identity transition reconciles on focus and traversal for typed edits",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const MISSED_ANSWER = "Ff4Rkt7Xn3Qw6Vy1Bs8Mj5Gd2Hp";
    assert.equal(MISSED_ANSWER.length, 27, "missed-transition answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      MISSED_ANSWER,
      MISSED_EVENT_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });

    // Positive retention control: with no transition, the same-entry return
    // still restores the typed answer.
    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(MISSED_ANSWER);
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      MISSED_ANSWER,
      "the typed answer must be restored before the missed transition",
    );

    // The transition happens in a sibling tab while this tab is asleep: the
    // marker moves but no event reaches this realm.
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await writeIdentityEpochFrom(sibling);

    // Returning to the foreground must reconcile against the marker.
    await returnTabToForeground(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the mounted answer must be discarded on foreground return after a missed transition",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "no export actions may surface after a missed transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the missed-transition reconciliation must not replace the document",
    );

    // Traversal must not resurrect the retained copy either.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "retained answers must not return through traversal after a missed transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the post-missed-transition traversal must stay in the same document realm",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the missed-transition fixture");
    await assertStorageFreeOf(page, MISSED_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a missed identity transition discards completed results and export actions",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const MISSED_DONE_ANSWER = "Ww6Gns2Cq9Rv3Tz8Km4Pb7Jx5Lf";
    assert.equal(MISSED_DONE_ANSWER.length, 27, "missed completed answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      MISSED_DONE_ANSWER,
      MISSED_EVENT_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });
    const downloads = [];
    page.on("download", (download) => downloads.push(download));

    // Complete the flow and prove the completed result returns on a genuine
    // same-entry traversal before any transition.
    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(MISSED_DONE_ANSWER);
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).waitFor();
    assert.deepEqual(downloads, [], "no download may start before the missed transition");

    // The transition happens while this tab is asleep; only the marker moves.
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await writeIdentityEpochFrom(sibling);

    // Foreground return reconciles: completed results and export actions go.
    await returnTabToForeground(page);
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not surface after a missed transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not surface after a missed transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the missed-transition reconciliation must not replace the document",
    );

    // Traversal must not resurrect the completed results either.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not return through traversal after a missed transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not return through traversal after a missed transition",
    );
    assert.deepEqual(downloads, [], "no download may start after a missed transition");
    assert.deepEqual(dialogs, [], "no dialog may fire in the missed completed fixture");
    await assertStorageFreeOf(page, MISSED_DONE_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "an unavailable identity signal withholds edits and exports until continuity is proven",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const UNAVAILABLE_ANSWER = "Hh3Wqz6Dt4Nk8Rc2Vm7Yp5Sb9Gj";
    assert.equal(UNAVAILABLE_ANSWER.length, 27, "unavailable-signal answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      UNAVAILABLE_ANSWER,
      UNAVAILABLE_SIGNAL_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });
    const downloads = [];
    page.on("download", (download) => downloads.push(download));

    // Type real work, leave, and return to the same entry: with the signal
    // unavailable, restoration must be withheld — the editor stays empty.
    const editor = await enterGuestEditMode(page);
    await editor.focus();
    await page.keyboard.type(UNAVAILABLE_ANSWER);
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "retained answers must be withheld while the identity signal is unavailable",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the withheld restoration must stay in the same document realm",
    );

    // Build a completed run in the same realm and try to export while the
    // signal is still unavailable: the export must be gated.
    const editorAgain = page.locator("textarea").first();
    await editorAgain.focus();
    await page.keyboard.type(UNAVAILABLE_ANSWER);
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    const pdfButton = page.getByRole("button", { name: "Download my reflection (PDF)", exact: true });
    await pdfButton.waitFor();
    await pdfButton.click();
    await page
      .getByText("That action couldn't be completed", { exact: false })
      .waitFor({ timeout: 8000 });
    assert.deepEqual(downloads, [], "no download may start while the signal is unavailable");

    // Recovery: when the signal becomes readable again and continuity is
    // proven, the transient uncertainty has permanently revoked the mounted
    // run — its export actions are gone and can never hand off. A clean new
    // run in the same document exports normally.
    await page.evaluate(() => window.__restoreEpochGetItem());
    await returnTabToForeground(page);
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not survive a transient unreadable return",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the revoked run must not reappear after recovery",
    );
    // Clean restart in the same document (client-side, no reload) exports.
    const editorNew = page.locator("textarea").first();
    await editorNew.focus();
    await page.keyboard.type(UNAVAILABLE_ANSWER);
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    const pdfRecovered = page.getByRole("button", { name: "Download my reflection (PDF)", exact: true });
    await pdfRecovered.waitFor();
    await Promise.all([
      page.waitForEvent("download", { timeout: 20000 }),
      pdfRecovered.click(),
    ]);
    assert.equal(downloads.length, 1, "recovered continuity must export new work");

    // A transition that happened during the outage is caught up the moment
    // the signal is readable again: the marker moved, so the tab invalidates.
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await writeIdentityEpochFrom(sibling);
    await returnTabToForeground(page);
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not survive a caught-up transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not survive a caught-up transition",
    );

    // And traversal must not resurrect anything after the catch-up.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not return through traversal after a caught-up transition",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the completed run's answers must not return through traversal after a caught-up transition",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the caught-up catch must stay in the same document realm",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the unavailable-signal fixture");
    await assertStorageFreeOf(page, UNAVAILABLE_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

// Harness-level control over the identity signal's readability: storage
// events are swallowed and BroadcastChannel is inert (so only the generation
// marker itself can inform the app), and the epoch-key read can be broken
// and fixed mid-flight. No application code is instrumented.
const SIGNAL_CONTROL_INIT = `
  window.addEventListener("storage", (event) => {
    event.stopImmediatePropagation();
  }, true);
  window.BroadcastChannel = class {
    constructor() {}
    postMessage() {}
    close() {}
    addEventListener() {}
    set onmessage(_handler) {}
    get onmessage() {
      return null;
    }
  };
  const epochKey = "life-compass:guest-identity-epoch";
  const originalGetItem = Storage.prototype.getItem;
  window.__breakEpochReads = () => {
    Storage.prototype.getItem = function (key) {
      if (key === epochKey) throw new Error("identity signal unavailable");
      return originalGetItem.call(this, key);
    };
  };
  window.__fixEpochReads = () => {
    Storage.prototype.getItem = originalGetItem;
  };
`;

// Walks a typed answer through the wizard to the completed result screen.
// With requireBlank (default false) the fresh editor must be blank BEFORE
// the deliberate typing, so a persisting previous run fails here and not
// downstream.
async function completeGuestRun(page, answer, requireBlank = false, alreadyOnGuest = false) {
  // alreadyOnGuest continues from a verified blank guest editor that the
  // caller has already reached and checked; the default still enters
  // through the app's own Home entry.
  const editor = alreadyOnGuest
    ? page.locator("textarea").first()
    : await enterGuestEditMode(page);
  if (requireBlank) {
    assert.equal(
      await editor.inputValue(),
      "",
      "the fresh editor must begin blank before the deliberate typing",
    );
  }
  await editor.focus();
  await page.keyboard.type(answer);
  while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
    if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
      await page.getByRole("button", { name: "Skip", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Next", exact: true }).click();
    }
  }
  await page.getByRole("button", { name: "Review answers", exact: true }).click();
  await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
  await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
  return page.getByRole("button", { name: "Download my reflection (PDF)", exact: true });
}

test(
  "delayed PDF and PNG handoffs stay gated across identity change and signal uncertainty",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const DELAYED_ANSWER = "Kk7Bvt4Xq2Rn9Wc5Zm3Jp8Ld6Fs";
    assert.equal(DELAYED_ANSWER.length, 27, "delayed-handoff answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      DELAYED_ANSWER,
      SIGNAL_CONTROL_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });
    const downloads = [];
    context.on("download", (download) => downloads.push(download));

    // Before any transition the marker is readable and absent: continuity is
    // verifiable, not just assumed.
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem("life-compass:guest-identity-epoch")),
      null,
      "the epoch marker must be verifiably absent before the positive controls",
    );

    // Positive controls: with a fresh generation, PDF, JSON, and PNG all
    // export.
    const pdfButton = await completeGuestRun(page, DELAYED_ANSWER);
    await Promise.all([page.waitForEvent("download"), pdfButton.click()]);
    await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download my reflection (JSON)", exact: true }).click(),
    ]);
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(page, "Download PNG");
    await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download PNG", exact: true }).click(),
    ]);
    assert.equal(downloads.length, 3, "the positive controls must export three files");
    const afterControls = downloads.length;
    await page.getByRole("button", { name: "Back to download options", exact: true }).click();

    // Delayed PNG across an identity change, in the still-fresh first realm:
    // the marker moves between the click (initiation passes) and the async
    // PNG handoff — same evaluate, so the ordering is deterministic — and
    // the handoff must refuse with the app's own message.
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(page, "Download PNG");
    await page.evaluate(() => {
      const buttons = [...document.querySelectorAll("button")];
      buttons.find((button) => button.textContent?.includes("Download PNG"))?.click();
      localStorage.setItem(
        "life-compass:guest-identity-epoch",
        JSON.stringify({ n: crypto.randomUUID() }),
      );
    });
    await page
      .getByText("This reflection can no longer be exported from this tab.", { exact: true })
      .waitFor({ timeout: 8000 });
    await page.waitForTimeout(1500);
    assert.equal(downloads.length, afterControls, "a delayed PNG handoff must not download across a transition");

    // A fresh realm binds the marker as it is now; a delayed PDF across the
    // next transition must be refused at its handoff, not at initiation.
    const pageTwo = await context.newPage();
    devHmr.watch(pageTwo);
    await pageTwo.goto(origin + "/");
    await pageTwo.evaluate((probe) => {
      window.__guestRealmProbe = probe;
    }, realmProbe);
    const pdfTwo = await completeGuestRun(pageTwo, DELAYED_ANSWER);
    await pageTwo.evaluate((task) => {
      const buttons = [...document.querySelectorAll("button")];
      buttons
        .find((button) => button.textContent?.trim() === task)
        ?.click();
      localStorage.setItem(
        "life-compass:guest-identity-epoch",
        JSON.stringify({ n: crypto.randomUUID() }),
      );
    }, "Download my reflection (PDF)");
    await pageTwo
      .getByText("That action couldn't be completed", { exact: false })
      .waitFor({ timeout: 15000 });
    await pageTwo.waitForTimeout(1500);
    assert.equal(downloads.length, afterControls, "a delayed PDF handoff must not download across a transition");

    // Uncertainty at PDF initiation: the unreadable marker blocks outright.
    await pageTwo.evaluate(() => window.__breakEpochReads());
    await pdfTwo.click();
    await pageTwo
      .getByText("That action couldn't be completed", { exact: false })
      .waitFor({ timeout: 15000 });
    assert.equal(downloads.length, afterControls, "an unreadable marker must block the PDF at initiation");

    // Uncertainty at PDF handoff: a fresh realm binds the current marker, the
    // click passes initiation, and the marker becomes unreadable before the
    // handoff — same evaluate, deterministic ordering.
    const pageThree = await context.newPage();
    devHmr.watch(pageThree);
    await pageThree.goto(origin + "/");
    await pageThree.evaluate((probe) => {
      window.__guestRealmProbe = probe;
    }, realmProbe);
    const pdfThree = await completeGuestRun(pageThree, DELAYED_ANSWER);
    await pageThree.evaluate((task) => {
      const buttons = [...document.querySelectorAll("button")];
      buttons
        .find((button) => button.textContent?.trim() === task)
        ?.click();
      window.__breakEpochReads();
    }, "Download my reflection (PDF)");
    await pageThree
      .getByText("That action couldn't be completed", { exact: false })
      .waitFor({ timeout: 15000 });
    await pageThree.waitForTimeout(1500);
    assert.equal(downloads.length, afterControls, "an unreadable marker must block the PDF at handoff");

    // Uncertainty at the PNG handoff: the preview is armed while fresh, then
    // the marker becomes unreadable before the blob callback.
    await pageThree.evaluate(() => window.__fixEpochReads());
    await pageThree.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await pageThree.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await pageThree.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(pageThree, "Download PNG");
    await pageThree.evaluate(() => {
      const buttons = [...document.querySelectorAll("button")];
      buttons.find((button) => button.textContent?.includes("Download PNG"))?.click();
      window.__breakEpochReads();
    });
    await pageThree
      .getByText("This reflection can no longer be exported from this tab.", { exact: true })
      .waitFor({ timeout: 8000 });
    await pageThree.waitForTimeout(1500);
    assert.equal(downloads.length, afterControls, "an unreadable marker must block the PNG at handoff");
    // With the marker unreadable, the preview cannot be re-armed either:
    // editing the card copy invalidates the preview, and the fresh
    // confirmation refuses, so the download never re-opens through it.
    await pageThree.locator("#guest-card-copy").fill("Reworded while the signal is unreadable.");
    await waitForButtonEnabled(pageThree, "Confirm this preview");
    await pageThree.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await pageThree
      .getByText("This reflection can no longer be exported from this tab.", { exact: true })
      .waitFor({ timeout: 8000 });
    assert.equal(
      await pageThree.getByRole("button", { name: "Download PNG", exact: true }).isDisabled(),
      true,
      "the PNG download must stay gated while the marker is unreadable",
    );

    // An uncertain foreground return withholds the mounted run: the tab
    // drops to a blank guest start until continuity is proven again.
    await returnTabToForeground(pageThree);
    assert.equal(
      await pageThree.locator("textarea").first().inputValue(),
      "",
      "mounted answers must be withheld when the signal is unreadable at return",
    );
    assert.equal(
      await pageThree.getByRole("heading", { name: "Make a reflection card", exact: true }).count(),
      0,
      "the cards view must not survive an unreadable-signal return",
    );
    assert.equal(
      await pageThree.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not survive an unreadable-signal return",
    );

    // Recovery: with the signal readable again and the marker unchanged, the
    // same tab proves continuity and exports normally.
    await pageThree.evaluate(() => window.__fixEpochReads());
    await returnTabToForeground(pageThree);
    await pageThree.goto(origin + "/");
    const pdfRecovered = await completeGuestRun(pageThree, DELAYED_ANSWER);
    await Promise.all([pageThree.waitForEvent("download"), pdfRecovered.click()]);
    await Promise.all([
      pageThree.waitForEvent("download"),
      pageThree
        .getByRole("button", { name: "Download my reflection (JSON)", exact: true })
        .click(),
    ]);
    assert.equal(downloads.length, afterControls + 2, "recovered continuity must export again");

    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the delayed-handoff fixture must stay in the same document realm",
    );
    assert.deepEqual(dialogs, [], "no dialog may fire in the delayed-handoff fixture");
    await assertStorageFreeOf(page, DELAYED_ANSWER);
    await assertStorageFreeOf(pageThree, DELAYED_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "an unreadable signal withholds mounted edits, results, and cards on foreground return",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const WITHHOLD_ANSWER = "Pp4Mze8Rk3Qv6Nt1Bw9Xc5Hy2Ld";
    assert.equal(WITHHOLD_ANSWER.length, 27, "withhold answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      WITHHOLD_ANSWER,
      UNAVAILABLE_SIGNAL_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      dialog.dismiss().catch(() => {});
    });
    const downloads = [];
    page.on("download", (download) => downloads.push(download));

    // The baseline is unreadable from the initial mount.
    assert.equal(
      await page.evaluate(() => {
        try {
          window.localStorage.getItem("life-compass:guest-identity-epoch");
          return "readable";
        } catch {
          return "unreadable";
        }
      }),
      "unreadable",
      "the fixture must run with an unreadable identity signal",
    );

    // Build real work: a typed run completed through to the cards phase.
    await completeGuestRun(page, WITHHOLD_ANSWER);
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("heading", { name: "Make a reflection card", exact: true }).waitFor();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    const preview = page.locator('canvas[aria-label*="card preview for"]');
    await preview.waitFor();
    assert.equal(await preview.isVisible(), true, "the card preview must be live before the return");

    // Foreground return with an unreadable signal: mounted edits, completed
    // results, and cards are all withheld. No transition is even known to
    // have happened — the app withholds because continuity cannot be read.
    await returnTabToForeground(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "mounted answers must be withheld when the signal is unreadable at return",
    );
    assert.equal(
      await page.getByRole("heading", { name: "Make a reflection card", exact: true }).count(),
      0,
      "the cards view must not survive an unreadable-signal return",
    );
    assert.equal(
      await page.getByRole("button", { name: "Download my reflection (PDF)", exact: true }).count(),
      0,
      "completed export actions must not survive an unreadable-signal return",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the withheld return must stay in the same document realm",
    );

    // Traversal must not resurrect anything that was withheld.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "withheld work must not return through traversal",
    );

    // Clean recovery: with the signal readable again and unchanged (the
    // marker was never written), continuity is proven and the same tab works
    // and exports normally. The restore must happen after the goto: the init
    // script re-installs the throwing reader in every new document.
    await page.goto(origin + "/");
    await page.evaluate(() => window.__restoreEpochGetItem());
    await returnTabToForeground(page);
    const pdfButton = await completeGuestRun(page, WITHHOLD_ANSWER);
    await Promise.all([page.waitForEvent("download"), pdfButton.click()]);
    assert.equal(downloads.length, 1, "recovered continuity must export again");

    // A clean restart in the same tab starts blank and works.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    await page.waitForTimeout(1200);
    await enterGuestEditMode(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "a fresh start after recovery must begin blank",
    );

    assert.deepEqual(dialogs, [], "no dialog may fire in the withhold fixture");
    await assertStorageFreeOf(page, WITHHOLD_ANSWER);

    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "a broadcast alone revokes a pending PNG after browser Back to Home",
  { skip: baseUrl ? false : "set LIFECOMPASS_GUEST_BASE_URL to a running loopback guest route" },
  async (t) => {
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr } = await openGuestOnHome(browser, ANSWER);
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });
    const downloads = [];
    page.on("download", (download) => downloads.push(download));
    const marker = () => page.evaluate(() => localStorage.getItem("life-compass:guest-identity-epoch"));
    const baseline = await marker();
    const pdf = await completeGuestRun(page, ANSWER);
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(page, "Download PNG");
    await page.evaluate(() => {
      const native = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
        HTMLCanvasElement.prototype.toBlob = native;
        native.call(this, (blob) => {
          if (blob?.size && blob.type === "image/png") window.__releasePng = () => callback(blob);
        }, ...args);
      };
    });
    await page.getByRole("button", { name: "Download PNG", exact: true }).click();
    await page.waitForFunction(() => typeof window.__releasePng === "function", null, { timeout: 10000 });
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/");
    await page.locator(".homePrimary").first().waitFor();
    await pdf.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__guestRealmProbe), realmProbe);

    // A separate channel observes actual delivery without writing the storage marker.
    await page.evaluate(() => {
      const observer = new BroadcastChannel("life-compass:guest-identity");
      const sender = new BroadcastChannel("life-compass:guest-identity");
      const payload = JSON.stringify({ n: crypto.randomUUID() });
      observer.onmessage = (event) => {
        window.__fallbackDelivered = event.data === payload;
        observer.close();
      };
      sender.postMessage(payload);
      sender.close();
    });
    await page.waitForFunction(() => window.__fallbackDelivered, null, { timeout: 5000 });
    assert.equal(await marker(), baseline);
    assert.equal(downloads.length, 0);
    await page.evaluate(() => window.__releasePng());
    await page.waitForTimeout(1200);
    assert.equal(downloads.length, 0, "the old PNG must not download after the broadcast");
    await assertStorageFreeOf(page, ANSWER);
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);

test(
  "accepted home discard revokes pending exports; restarted work survives unchanged focus",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const DISCARD_ANSWER = "Rr6Yhj3Wk8Tm5Vb2Nq7Zc4Fx1Ps";
    assert.equal(DISCARD_ANSWER.length, 27, "home-discard answer must be 27 chars");
    const NEW_ANSWER = "Ss9Gtr4Mn1Qw6Kb8Vd3Yh5Jz7Cf";
    assert.equal(NEW_ANSWER.length, 27, "restarted answer must be 27 chars");
    const browser = await chromium.launch({ headless: true });
    const { context, evidence, page, realmProbe, devHmr, origin } = await openGuestOnHome(
      browser,
      [DISCARD_ANSWER, NEW_ANSWER],
      UNAVAILABLE_SIGNAL_INIT,
    );
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const dialogs = [];
    const confirms = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      if (dialog.type() === "confirm" || dialog.type() === "beforeunload") {
        // Accept explicit Home discards and record their prompts.
        if (dialog.type() === "confirm") confirms.push(dialog.message());
        dialog.accept().catch(() => {});
        return;
      }
      dialog.dismiss().catch(() => {});
    });
    const downloads = [];
    page.on("download", (download) => downloads.push(download));

    // The baseline is unreadable at this realm's first guest mount: verified
    // below, and distinguished from verified absence later in the fixture.
    const baselineState = await page.evaluate(() => {
      try {
        window.localStorage.getItem("life-compass:guest-identity-epoch");
        return "readable";
      } catch {
        return "unreadable";
      }
    });
    assert.equal(
      baselineState,
      "unreadable",
      "the fixture must start with an unreadable identity signal",
    );

    // Build a completed run while the signal is unreadable.
    await completeGuestRun(page, DISCARD_ANSWER);
    const pdfFirst = page.getByRole("button", { name: "Download my reflection (PDF)", exact: true });
    await pdfFirst.waitFor();

    // Start a pending PDF (initiation is gated while unreadable, so first
    // restore the read, prove continuity, and arm the pending export).
    await page.evaluate(() => window.__restoreEpochGetItem());
    await returnTabToForeground(page);
    // The unreadable-return invalidation revoked this run; a clean run is
    // built now, and its marker baseline is verified as absent.
    assert.equal(
      await page.evaluate(() => window.localStorage.getItem("life-compass:guest-identity-epoch")),
      null,
      "the recovered marker must be verifiably absent (not just readable)",
    );
    await page.getByRole("button", { name: "Back to download options", exact: true }).click().catch(() => {});
    const editorClean = page.locator("textarea").first();
    await editorClean.focus();
    await page.keyboard.type(DISCARD_ANSWER);
    while (!(await page.getByRole("button", { name: "Review answers", exact: true }).count())) {
      if (await page.getByRole("button", { name: "Skip", exact: true }).count()) {
        await page.getByRole("button", { name: "Skip", exact: true }).click();
      } else {
        await page.getByRole("button", { name: "Next", exact: true }).click();
      }
    }
    await page.getByRole("button", { name: "Review answers", exact: true }).click();
    await page.getByRole("heading", { name: "Take a look back", exact: true }).waitFor();
    await page.getByRole("button", { name: "Finish reflection", exact: true }).click();
    const pdfPending = page.getByRole("button", { name: "Download my reflection (PDF)", exact: true });
    await pdfPending.waitFor();

    // Positive control: with a fresh generation a PDF exports.
    await Promise.all([page.waitForEvent("download"), pdfPending.click()]);
    assert.equal(downloads.length, 1, "the fresh-generation control must export");

    // A pending PNG: confirm the preview while fresh, and leave the click
    // queued together with the accepted Home discard in one evaluate, so the
    // PNG callback fires after the discard bumped the work epoch.
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(page, "Download PNG");

    // The accepted Home discard: the brand link asks to confirm leaving and
    // the handler accepts, so the discard proceeds (the executor's trigger).
    // The queue also asserts the post-discard reality on the page the
    // navigation lands on, so a silently swallowed navigation cannot pass.
    await page.evaluate(() => {
      // Hold the native toBlob callback behind a swallowed request so no
      // download can land until this fixture releases it; the queued click
      // is deterministic because the callback is not running at all yet.
      window.__nativeToBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
        window.__heldBlobCallback = () => window.__nativeToBlob.call(this, callback, ...rest);
      };
      const buttons = [...document.querySelectorAll("button")];
      buttons.find((button) => button.textContent?.includes("Download PNG"))?.click();
    });
    await page.waitForFunction(
      () => typeof window.__heldBlobCallback === "function",
      undefined,
      { timeout: 10000 },
    );
    assert.equal(downloads.length, 1, "no output may land while the PNG callback is held");

    // The accepted Home discard, in the same document: the brand link asks
    // to confirm leaving and the fixture accepts.
    await page.evaluate(() => {
      document.querySelector('a[aria-label="Life Compass home"]')?.click();
    });
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"), { timeout: 15000 });
    assert.equal(
      confirms.length >= 1 && confirms[0].includes("clear"),
      true,
      "the accepted Home discard must have raised the leave confirm",
    );
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/",
      "the accepted Home discard must have completed the navigation",
    );
    // Release the held PNG callback now: the discard has verifiably bumped
    // the work epoch in the still-alive realm, so the callback must refuse.
    await page.evaluate(() => {
      // The discard ran before the navigation, so the epoch bump already
      // happened; release the held callback against the restored native.
      window.__heldBlobCallback?.();
      delete window.__heldBlobCallback;
      HTMLCanvasElement.prototype.toBlob = window.__nativeToBlob;
      delete window.__nativeToBlob;
    });
    await page.waitForTimeout(2000);
    assert.equal(downloads.length, 1, "the pending PNG must be cancelled by the accepted Home discard");

    // The discarded run is revoked: re-entry goes through the app's own
    // Home entry, never an assumed Forward step. Observe the traversal
    // state where the browser exposes it, then enter in this document.
    const afterLeave = await page.evaluate(() => ({
      path: window.location.pathname,
      historyLength: window.history.length,
      stateKeys: window.history.state ? Object.keys(window.history.state) : [],
    }));
    assert.equal(
      afterLeave.path,
      "/",
      "the accepted leave must have landed on home before the re-entry",
    );
    const editorRestart = await enterGuestEditMode(page);
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the re-entry must stay in the same document realm",
    );
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/guest",
      "the re-entry must sit on the guest path",
    );
    assert.equal(
      await editorRestart.inputValue(),
      "",
      "the discarded run must not return through a fresh guest start",
    );
    // Restore the readable signal before the transition: the fixture
    // re-broke it after the accepted discard for the restart-isolation
    // check, and the operator's lost-edit case needs a verified bound
    // generation across the transition.
    await page.evaluate(() => window.__restoreEpochGetItem());

    // Sibling identity transition while this tab sits on guest.
    const sibling = await context.newPage();
    devHmr.watch(sibling);
    await sibling.goto(origin + "/");
    await writeIdentityEpochFrom(sibling);
    await returnTabToForeground(page);
    // The invalidation drops the run to a clean editor start: an editor must
    // be visible here, and results must not be. If a results view were
    // showing instead, the fixture would fail rather than guess.
    const editorAfter = page.locator("textarea").first();
    await editorAfter.waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Edit reflection", exact: true }).count(),
      0,
      "the transition must have returned the tab to a clean editor, not results",
    );
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "",
      "the transition must have dropped the old run to a blank editor",
    );
    await editorAfter.waitFor();
    await editorAfter.focus();
    await page.keyboard.insertText(NEW_ANSWER);
    await returnTabToForeground(page);
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      NEW_ANSWER,
      "work typed after the re-bind must survive an unchanged focus",
    );

    // Only the edit made under the verified new identity may return.
    await page.goBack();
    await page.waitForURL((url) => url.pathname === "/");
    await page.locator(".homePrimary").first().waitFor();
    await page.goForward();
    await page.waitForURL("**/guest**");
    await assertRestoredAnswer(page, NEW_ANSWER);
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the lifecycle fixture must stay in the same document realm",
    );

    // Explicitly discard the restored edit before starting the blank export run.
    const beforeDiscard = confirms.length;
    await page.getByRole("link", { name: "Life Compass home" }).first().click();
    await page.waitForURL((url) => url.pathname === "/");
    assert.equal(confirms.length, beforeDiscard + 1, "Home must confirm the second discard");
    assert.match(confirms[beforeDiscard], /clear/);
    await enterGuestEditMode(page);
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/guest",
      "the restart must already sit on the guest path before typing",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the restart must still run in the original document realm before typing",
    );
    const pdfNew = await completeGuestRun(page, NEW_ANSWER, true, true);
    // completeGuestRun returns the PDF button only; await the download
    // explicitly so the count below reflects a finished handoff.
    await Promise.all([page.waitForEvent("download"), pdfNew.click()]);
    assert.equal(downloads.length, 2, "the re-bound run must export its PDF");
    await page.getByRole("button", { name: "Create a share card (PNG)", exact: true }).click();
    await page.getByRole("combobox", { name: "Choose a highlight", exact: true }).selectOption({ index: 1 });
    await page.getByRole("button", { name: "Confirm this preview", exact: true }).click();
    await waitForButtonEnabled(page, "Download PNG");
    await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download PNG", exact: true }).click(),
    ]);
    assert.equal(downloads.length, 3, "the re-bound run must export its PNG");
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/guest",
      "the exports must leave the tab on the guest path",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the exports must leave the run in the original document realm",
    );

    // Traverse the completed run and verify the realm and storage boundaries.
    await page.goBack();
    await page.waitForURL((url) => !url.pathname.startsWith("/guest"));
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/",
      "the Back step must land on the actual home path",
    );
    await page.waitForTimeout(1200);
    await page.goForward();
    await page.waitForURL("**/guest**");
    assert.equal(
      await page.evaluate(() => window.location.pathname),
      "/guest",
      "the Forward step must land on the actual guest path",
    );
    assert.equal(
      await page.evaluate((probe) => window.__guestRealmProbe === probe, realmProbe),
      true,
      "the Forward step must stay in the original document realm",
    );
    await assertStorageFreeOf(page, DISCARD_ANSWER);
    await assertStorageFreeOf(page, NEW_ANSWER);

    await sibling.close();
    await evidence.flush();
    await assertTrafficClean(evidence, devHmr, t);
  },
);
