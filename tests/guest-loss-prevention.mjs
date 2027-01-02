import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

const baseUrl = process.env.LIFECOMPASS_GUEST_BASE_URL;
const answer = "SYNTHETIC_GUEST_LOSS_PREVENTION_91C2";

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
    throw new Error("Guest loss-prevention test requires an HTTP loopback URL");
  }
  return url.origin;
}

function isCancelledReloadError(error) {
  const message = String(error?.message ?? error);
  return /net::ERR_ABORTED|navigation interrupted|(?:cancelled|canceled) by the user/i.test(
    message,
  ) || (
    error?.name === "TimeoutError" &&
    /page\.reload: Timeout \d+ms exceeded/.test(message) &&
    /waiting for navigation until "load"/.test(message)
  );
}

async function cancelDialog(page, action, expectedType, { allowCancelledReload = false } = {}) {
  const dialogPromise = page.waitForEvent("dialog", { timeout: 5_000 });
  const actionPromise = Promise.resolve().then(action).then(
    () => ({ error: undefined }),
    (error) => ({ error }),
  );
  const dialog = await dialogPromise;
  const actualType = dialog.type();
  await dialog.dismiss();
  const { error } = await actionPromise;
  assert.equal(actualType, expectedType, `expected ${expectedType} dialog`);
  if (error && !(allowCancelledReload && isCancelledReloadError(error))) throw error;
}

async function assertAnswerPreserved(page, answerInput, guestUrl) {
  assert.equal(await answerInput.inputValue(), answer);
  assert.equal(page.url(), guestUrl);
}

async function assertGuestTrafficClean(evidence, devHmr, t) {
  if (devHmr.sockets || devHmr.framesSent || devHmr.framesReceived) {
    t.diagnostic(
      `loopback dev HMR observed: sockets=${devHmr.sockets}, frames-sent=${devHmr.framesSent}, frames-received=${devHmr.framesReceived}`,
    );
  }
  try {
    await evidence.assertClean();
  } catch (error) {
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

test(
  "guest draft warns before reload and cancellable exits preserve the answer",
  {
    skip: baseUrl
      ? false
      : "set LIFECOMPASS_GUEST_BASE_URL to an explicitly running loopback guest route",
  },
  async (t) => {
    const origin = checkedLoopbackOrigin(baseUrl);
    const browser = await chromium.launch({ headless: true });
    const { context, evidence } = await openGuestEvidence(browser, {
      contextOptions: {
        baseURL: origin,
        viewport: { width: 390, height: 844 },
      },
      guestSentinels: [answer],
      guestApiAllowlist: [],
    });
    t.after(async () => {
      evidence.dispose();
      await context.close();
      await browser.close();
    });

    const page = await context.newPage();
    const devHmr = { sockets: 0, framesSent: 0, framesReceived: 0 };
    page.on("websocket", (socket) => {
      const pathname = new URL(socket.url()).pathname;
      if (!/(?:^|\/)(?:webpack-hmr|__nextjs_ws)(?:\/|$)/.test(pathname)) return;
      devHmr.sockets += 1;
      socket.on("framesent", () => {
        devHmr.framesSent += 1;
      });
      socket.on("framereceived", () => {
        devHmr.framesReceived += 1;
      });
    });
    await page.goto("/guest?mode=quick");
    await page.getByRole("heading", { level: 1 }).waitFor();
    const guestUrl = page.url();

    const pristineDialogs = [];
    const dismissUnexpectedDialog = async (dialog) => {
      pristineDialogs.push(dialog.type());
      await dialog.dismiss();
    };
    page.on("dialog", dismissUnexpectedDialog);
    let pristineReloadError;
    try {
      await page.reload();
    } catch (error) {
      pristineReloadError = error;
    } finally {
      page.off("dialog", dismissUnexpectedDialog);
    }
    assert.deepEqual(pristineDialogs, [], "a pristine guest page must not warn on reload");
    if (pristineReloadError) throw pristineReloadError;

    const answerInput = page.getByRole("textbox").first();
    await answerInput.focus();
    await page.keyboard.type(answer);
    assert.equal(await answerInput.inputValue(), answer, "typed input should reach the hydrated editor");
    await cancelDialog(page, () => page.reload({ timeout: 2_000 }), "beforeunload", {
      allowCancelledReload: true,
    });
    await assertAnswerPreserved(page, answerInput, guestUrl);

    const homeLink = page.getByRole("link", { name: /home|life compass/i }).first();
    assert.ok(await homeLink.isVisible(), "ordinary home link should be available");
    await homeLink.focus();
    await cancelDialog(page, () => page.keyboard.press("Enter"), "confirm");
    await assertAnswerPreserved(page, answerInput, guestUrl);

    const signInLink = page.getByRole("link", { name: /sign in/i }).first();
    assert.ok(await signInLink.isVisible(), "optional sign-in link should be available");
    await signInLink.focus();
    await cancelDialog(page, () => page.keyboard.press("Enter"), "confirm");
    await assertAnswerPreserved(page, answerInput, guestUrl);

    await evidence.flush();
    await assertGuestTrafficClean(evidence, devHmr, t);
  },
);
