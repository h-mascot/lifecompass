import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { openGuestEvidence } from "./guest-evidence.mjs";

class SyntheticContext extends EventEmitter {
  constructor() {
    super();
    this.openPages = [];
    this.options = undefined;
  }

  async route(_matcher, handler) {
    this.httpGuard = handler;
  }

  async routeWebSocket(_matcher, handler) {
    this.webSocketGuard = handler;
  }

  pages() {
    return this.openPages;
  }
}

class SyntheticPage extends EventEmitter {
  constructor(overflowByWidth = {}) {
    super();
    this.viewport = { width: 1440, height: 900 };
    this.overflowByWidth = overflowByWidth;
    this.screenshots = [];
  }

  async setViewportSize(viewport) {
    this.viewport = { ...viewport };
  }

  async evaluate() {
    return this.overflowByWidth[this.viewport.width] ?? 0;
  }

  async screenshot(options) {
    this.screenshots.push(options);
  }
}

class SyntheticWebSocket extends EventEmitter {
  constructor(url) {
    super();
    this.socketUrl = url;
  }

  url() {
    return this.socketUrl;
  }
}

class SyntheticWebSocketRoute {
  constructor(url) {
    this.socketUrl = url;
    this.closed = false;
    this.connected = false;
  }

  url() {
    return this.socketUrl;
  }

  async close() {
    this.closed = true;
  }

  async connectToServer() {
    this.connected = true;
  }
}

function syntheticRequest({ url, method = "GET", body = null, headers = {} }) {
  return {
    url: () => url,
    method: () => method,
    postDataBuffer: () => (body === null ? null : Buffer.from(body)),
    postData: () => body,
    allHeaders: async () => headers,
  };
}

async function harness(options = {}) {
  const context = new SyntheticContext();
  const browser = {
    async newContext(contextOptions) {
      context.options = contextOptions;
      return context;
    },
  };
  const opened = await openGuestEvidence(browser, options);
  return { context, ...opened };
}

test("opens an empty guest storage state and captures clean 390 and 1440 viewports", async (t) => {
  const { context, evidence } = await harness({
    contextOptions: { baseURL: "http://127.0.0.1:35198", storageState: "ignored.json" },
    guestSentinels: ["synthetic-guest-answer"],
  });
  t.after(() => evidence.dispose());

  assert.deepEqual(context.options.storageState, { cookies: [], origins: [] });
  assert.equal(context.options.serviceWorkers, "block");
  assert.equal(typeof context.httpGuard, "function");
  assert.equal(typeof context.webSocketGuard, "function");
  context.emit(
    "request",
    syntheticRequest({ url: "http://127.0.0.1:35198/", headers: { accept: "text/html" } }),
  );

  const page = new SyntheticPage();
  context.emit("page", page);
  const directory = await mkdtemp(join(tmpdir(), "lifecompass-guest-evidence-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const checks = await evidence.captureViewports(page, { directory, name: "synthetic" });

  assert.deepEqual(
    checks.map(({ width, height, horizontalOverflowPx }) => ({
      width,
      height,
      horizontalOverflowPx,
    })),
    [
      { width: 390, height: 844, horizontalOverflowPx: 0 },
      { width: 1440, height: 900, horizontalOverflowPx: 0 },
    ],
  );
  assert.deepEqual(
    page.screenshots.map((shot) => [basename(shot.path), shot.fullPage]),
    [
      ["synthetic-390.png", true],
      ["synthetic-1440.png", true],
    ],
  );
  const summary = await evidence.assertClean();
  assert.equal(summary.requests, 1);
  assert.equal(summary.nonLoopbackRequests, 0);
  assert.equal(summary.viewportChecks.length, 2);
});

test("rejects non-loopback traffic, guest API and writes, sentinels, and browser errors without values", async (t) => {
  const sentinel = "synthetic private answer 9472";
  const { context, evidence } = await harness({ guestSentinels: [sentinel] });
  t.after(() => evidence.dispose());
  const page = new SyntheticPage();
  context.emit("page", page);

  const outside = syntheticRequest({
    url: `https://example.invalid/reflection?answer=${encodeURIComponent(sentinel)}`,
  });
  const api = syntheticRequest({ url: "http://localhost:35198/api/reflect" });
  const write = syntheticRequest({
    url: "http://127.0.0.1:35198/guest-draft",
    method: "POST",
    body: JSON.stringify({ answer: sentinel }),
  });
  const headerLeak = syntheticRequest({
    url: "http://127.0.0.1:35198/asset",
    headers: { "x-synthetic": sentinel },
  });
  context.emit("request", outside);
  context.emit("request", api);
  context.emit("request", write);
  context.emit("request", headerLeak);
  context.emit("requestfailed", write);
  context.emit("response", { status: () => 503 });
  page.emit("console", { type: () => "error", text: () => `error ${sentinel}` });
  page.emit("console", { type: () => "warning", text: () => `warning ${sentinel}` });
  page.emit("pageerror", new Error(`failure ${sentinel}`));

  await assert.rejects(evidence.assertClean(), (error) => {
    assert.doesNotMatch(error.message, new RegExp(sentinel));
    assert.match(error.message, /non-loopback=1/);
    assert.match(error.message, /unexpected-guest-api=1/);
    assert.match(error.message, /guest-writes=1/);
    assert.match(error.message, /sentinel-leaks=6/);
    assert.match(error.message, /console-errors=1/);
    assert.match(error.message, /page-errors=1/);
    assert.match(error.message, /failed-requests=1/);
    assert.match(error.message, /http-5xx=1/);
    return true;
  });

  const summary = evidence.summary();
  assert.equal(summary.sentinelLeaksBySurface.url, 1);
  assert.equal(summary.sentinelLeaksBySurface.body, 1);
  assert.equal(summary.sentinelLeaksBySurface.headers, 1);
  assert.equal(summary.sentinelLeaksBySurface.console, 2);
  assert.equal(summary.sentinelLeaksBySurface.pageerror, 1);
});

test("authenticated phase permits local API writes and checks its separate sentinel set", async (t) => {
  const { context, evidence } = await harness({
    guestSentinels: ["synthetic-guest-only-value"],
  });
  t.after(() => evidence.dispose());
  evidence.enterAuthenticatedPhase({ forbiddenSentinels: ["synthetic-auth-private-value"] });

  context.emit(
    "request",
    syntheticRequest({
      url: "http://127.0.0.1:35198/api/save",
      method: "POST",
      body: "synthetic authenticated write",
    }),
  );
  context.emit(
    "request",
    syntheticRequest({
      url: "http://127.0.0.1:35198/api/export",
      method: "POST",
      body: "synthetic-auth-private-value",
    }),
  );

  await assert.rejects(evidence.assertClean(), /sentinel-leaks=1/);
  const summary = evidence.summary();
  assert.equal(summary.phase, "authenticated");
  assert.deepEqual(summary.requestsByPhase, { guest: 0, authenticated: 2 });
  assert.equal(summary.apiRequests, 2);
  assert.equal(summary.guestWriteRequests, 0);
  assert.deepEqual(summary.sentinelLeaksByPhase, { guest: 0, authenticated: 1 });
});

test("fails on horizontal overflow at either captured viewport", async (t) => {
  const { context, evidence } = await harness();
  t.after(() => evidence.dispose());
  const page = new SyntheticPage({ 390: 12 });
  context.emit("page", page);
  const directory = await mkdtemp(join(tmpdir(), "lifecompass-guest-overflow-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  await evidence.captureViewports(page, { directory, name: "overflow" });
  await assert.rejects(evidence.assertClean(), /horizontal-overflow=1/);
  assert.deepEqual(
    evidence.summary().viewportChecks.map((check) => check.horizontalOverflowPx),
    [12, 0],
  );
});

test("scopes overflow assertions to the requested journey viewport", async (t) => {
  const { context, evidence } = await harness();
  t.after(() => evidence.dispose());
  const page = new SyntheticPage({ 390: 24 });
  context.emit("page", page);
  const directory = await mkdtemp(join(tmpdir(), "lifecompass-guest-viewport-scope-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  await evidence.captureViewports(page, { directory, name: "scoped-overflow" });
  await assert.rejects(evidence.assertClean({ viewportWidths: [390] }), /horizontal-overflow=1/);
  await assert.doesNotReject(evidence.assertClean({ viewportWidths: [1440] }));
  await assert.rejects(evidence.assertClean({ viewportWidths: [] }), /viewportWidths must be a non-empty array/);
});

test("rejects non-loopback sockets, guest frames, and socket sentinel leaks", async (t) => {
  const sentinel = "synthetic-socket-answer-1357";
  const { context, evidence } = await harness({ guestSentinels: [sentinel] });
  t.after(() => evidence.dispose());
  const page = new SyntheticPage();
  const socket = new SyntheticWebSocket(`wss://example.invalid/stream?value=${sentinel}`);
  context.emit("page", page);
  page.emit("websocket", socket);
  socket.emit("framesent", { payload: sentinel });

  await assert.rejects(evidence.assertClean(), (error) => {
    assert.doesNotMatch(error.message, new RegExp(sentinel));
    assert.match(error.message, /non-loopback-websockets=1/);
    assert.match(error.message, /guest-websocket-frames=1/);
    assert.match(error.message, /sentinel-leaks=2/);
    return true;
  });
  const summary = evidence.summary();
  assert.equal(summary.webSocketConnections, 1);
  assert.equal(summary.webSocketFramesSent, 1);
  assert.equal(summary.sentinelLeaksBySurface.websocketUrl, 1);
  assert.equal(summary.sentinelLeaksBySurface.websocketFrame, 1);
});

test("snapshots the request phase before asynchronous header inspection", async (t) => {
  const guestSentinel = "synthetic-delayed-guest-header";
  const { context, evidence } = await harness({ guestSentinels: [guestSentinel] });
  t.after(() => evidence.dispose());
  let releaseHeaders;
  const headers = new Promise((resolve) => {
    releaseHeaders = resolve;
  });
  context.emit("request", {
    url: () => "http://127.0.0.1:35198/api/guest-write",
    method: () => "POST",
    postData: () => "ordinary synthetic body",
    allHeaders: () => headers,
  });
  evidence.enterAuthenticatedPhase({ forbiddenSentinels: ["synthetic-auth-marker"] });
  releaseHeaders({ "x-synthetic-header": guestSentinel });

  await assert.rejects(evidence.assertClean(), (error) => {
    assert.match(error.message, /unexpected-guest-api=1/);
    assert.match(error.message, /guest-writes=1/);
    assert.match(error.message, /sentinel-leaks=1/);
    return true;
  });
  const summary = evidence.summary();
  assert.deepEqual(summary.requestsByPhase, { guest: 1, authenticated: 0 });
  assert.deepEqual(summary.sentinelLeaksByPhase, { guest: 1, authenticated: 0 });
});

test("route guards abort external HTTP and WebSocket targets before connecting", async (t) => {
  const { context, evidence } = await harness();
  t.after(() => evidence.dispose());
  let aborted = false;
  await context.httpGuard({
    request: () => syntheticRequest({ url: "https://example.invalid/blocked" }),
    abort: async () => {
      aborted = true;
    },
    continue: async () => assert.fail("non-loopback request was continued"),
  });
  const socket = new SyntheticWebSocketRoute("wss://example.invalid/blocked");
  await context.webSocketGuard(socket);

  assert.equal(aborted, true);
  assert.equal(socket.closed, true);
  assert.equal(socket.connected, false);
  assert.equal(evidence.summary().blockedNonLoopbackRequests, 1);
  assert.equal(evidence.summary().blockedNonLoopbackWebSockets, 1);
});

test("real Chromium captures local screenshots and blocks external traffic without contacting it", async (t) => {
  const server = createServer((request, response) => {
    if (request.url === "/status-503") {
      response.writeHead(503).end("synthetic server failure");
      return;
    }
    if (request.url === "/sw.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("self.addEventListener('fetch', () => {});");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Local fixture</title><main>synthetic guest</main>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseURL = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch();
  const screenshotDir = await mkdtemp(join(tmpdir(), "lifecompass-real-browser-"));
  let clean;
  let failing;
  t.after(async () => {
    clean?.evidence.dispose();
    failing?.evidence.dispose();
    await clean?.context.close();
    await failing?.context.close();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await rm(screenshotDir, { recursive: true, force: true });
  });

  clean = await openGuestEvidence(browser, { contextOptions: { baseURL } });
  const page = await clean.context.newPage();
  await page.goto(baseURL);
  await page.evaluate(async () => {
    try {
      await navigator.serviceWorker.register("/sw.js");
    } catch {}
  });
  assert.equal(clean.context.serviceWorkers().length, 0);
  await clean.evidence.captureViewports(page, { directory: screenshotDir, name: "real-guest" });
  const cleanSummary = await clean.evidence.assertClean();
  assert.equal(cleanSummary.requests, 1);
  for (const width of [390, 1440]) {
    const screenshot = await readFile(join(screenshotDir, `real-guest-${width}.png`));
    assert.deepEqual([...screenshot.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }

  failing = await openGuestEvidence(browser, { contextOptions: { baseURL } });
  const failingPage = await failing.context.newPage();
  await failingPage.goto(baseURL);
  const fetchResult = await failingPage.evaluate(async () => {
    try {
      await fetch("https://outside.invalid/guest-answer");
      return "sent";
    } catch {
      return "blocked";
    }
  });
  assert.equal(fetchResult, "blocked");
  const socketResult = await failingPage.evaluate(
    () =>
      new Promise((resolve) => {
        const socket = new WebSocket("wss://outside.invalid/guest-answer");
        const timer = setTimeout(() => resolve("timeout"), 2000);
        const finish = () => {
          clearTimeout(timer);
          resolve("blocked");
        };
        socket.addEventListener("error", finish, { once: true });
        socket.addEventListener("close", finish, { once: true });
        socket.addEventListener("open", () => {
          clearTimeout(timer);
          socket.close();
          resolve("sent");
        }, { once: true });
      }),
  );
  assert.equal(socketResult, "blocked");
  const failureStatus = await failingPage.evaluate(async () =>
    (await fetch("/status-503")).status,
  );
  assert.equal(failureStatus, 503);
  await assert.rejects(failing.evidence.assertClean(), /blocked-non-loopback=1/);
  assert.equal(failing.evidence.summary().blockedNonLoopbackWebSockets, 1);
  assert.equal(failing.evidence.summary().http5xxResponses, 1);
});
