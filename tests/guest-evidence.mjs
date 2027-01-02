import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const VIEWPORTS = Object.freeze([
  Object.freeze({ width: 390, height: 844 }),
  Object.freeze({ width: 1440, height: 900 }),
]);

function normalizeSentinels(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item))
    throw new TypeError(`${label} must be an array of non-empty strings`);
  return [...value];
}

function localResource(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (["about:", "blob:", "data:", "file:", "javascript:", "mailto:"].includes(url.protocol))
    return true;
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return false;

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname === "::1") return true;
  const octets = hostname.split(".");
  return (
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  );
}

function apiPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // Keep the raw path and still classify an ordinary /api prefix.
  }
  const normalized = decoded.replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase();
  return normalized === "/api" || normalized.startsWith("/api/");
}

function hasSentinel(value, sentinels) {
  if (typeof value !== "string") return false;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value.replace(/\+/g, "%20"));
  } catch {
    // Raw text is still checked when it contains an incomplete escape.
  }
  return sentinels.some((sentinel) => value.includes(sentinel) || decoded.includes(sentinel));
}

function newState(guestSentinels) {
  return {
    phase: "guest",
    phaseSentinels: { guest: guestSentinels, authenticated: [] },
    requests: 0,
    requestsByPhase: { guest: 0, authenticated: 0 },
    nonLoopbackRequests: 0,
    blockedNonLoopbackRequests: 0,
    apiRequests: 0,
    unexpectedGuestApiRequests: 0,
    guestWriteRequests: 0,
    consoleErrors: 0,
    pageErrors: 0,
    failedRequests: 0,
    sentinelLeaks: 0,
    sentinelLeaksByPhase: { guest: 0, authenticated: 0 },
    sentinelLeaksBySurface: {
      url: 0,
      body: 0,
      headers: 0,
      console: 0,
      pageerror: 0,
      websocketUrl: 0,
      websocketFrame: 0,
      websocketError: 0,
    },
    inspectionErrors: 0,
    egressGuardErrors: 0,
    http5xxResponses: 0,
    webSocketConnections: 0,
    nonLoopbackWebSockets: 0,
    blockedNonLoopbackWebSockets: 0,
    webSocketFramesSent: 0,
    guestWebSocketFramesSent: 0,
    webSocketErrors: 0,
    viewportChecks: [],
  };
}

function cleanSnapshot(state) {
  return {
    phase: state.phase,
    requests: state.requests,
    requestsByPhase: { ...state.requestsByPhase },
    nonLoopbackRequests: state.nonLoopbackRequests,
    blockedNonLoopbackRequests: state.blockedNonLoopbackRequests,
    apiRequests: state.apiRequests,
    unexpectedGuestApiRequests: state.unexpectedGuestApiRequests,
    guestWriteRequests: state.guestWriteRequests,
    consoleErrors: state.consoleErrors,
    pageErrors: state.pageErrors,
    failedRequests: state.failedRequests,
    sentinelLeaks: state.sentinelLeaks,
    sentinelLeaksByPhase: { ...state.sentinelLeaksByPhase },
    sentinelLeaksBySurface: { ...state.sentinelLeaksBySurface },
    inspectionErrors: state.inspectionErrors,
    egressGuardErrors: state.egressGuardErrors,
    http5xxResponses: state.http5xxResponses,
    webSocketConnections: state.webSocketConnections,
    nonLoopbackWebSockets: state.nonLoopbackWebSockets,
    blockedNonLoopbackWebSockets: state.blockedNonLoopbackWebSockets,
    webSocketFramesSent: state.webSocketFramesSent,
    guestWebSocketFramesSent: state.guestWebSocketFramesSent,
    webSocketErrors: state.webSocketErrors,
    viewportChecks: state.viewportChecks.map((check) => ({ ...check })),
  };
}

export async function openGuestEvidence(
  browser,
  { contextOptions = {}, guestSentinels = [], guestApiAllowlist = [] } = {},
) {
  if (!browser || typeof browser.newContext !== "function")
    throw new TypeError("A Playwright browser is required");
  if (!Array.isArray(guestApiAllowlist) || guestApiAllowlist.some((item) => typeof item !== "string"))
    throw new TypeError("guestApiAllowlist must be an array of method and path strings");
  const checkedGuestSentinels = normalizeSentinels(guestSentinels, "guestSentinels");

  const context = await browser.newContext({
    ...contextOptions,
    storageState: { cookies: [], origins: [] },
    serviceWorkers: "block",
  });
  const evidence = watchBrowserContext(context, {
    guestSentinels: checkedGuestSentinels,
    guestApiAllowlist,
  });
  try {
    await evidence.installEgressGuards();
  } catch {
    evidence.dispose();
    await context.close?.();
    throw new Error("Browser egress guards could not be installed");
  }
  return { context, evidence };
}

export function watchBrowserContext(context, { guestSentinels = [], guestApiAllowlist = [] } = {}) {
  if (!context || typeof context.on !== "function")
    throw new TypeError("A Playwright browser context is required");
  if (!Array.isArray(guestApiAllowlist) || guestApiAllowlist.some((item) => typeof item !== "string"))
    throw new TypeError("guestApiAllowlist must be an array of method and path strings");
  const state = newState(normalizeSentinels(guestSentinels, "guestSentinels"));
  const allowedGuestApi = new Set(guestApiAllowlist);
  const pending = new Set();
  const pageListeners = new Map();
  const webSocketListeners = new Map();
  const requestRecords = new WeakMap();
  let egressGuardsInstalled = false;

  function inspectValue(value, surface, phase, sentinels) {
    if (hasSentinel(value, sentinels)) {
      state.sentinelLeaks += 1;
      state.sentinelLeaksByPhase[phase] += 1;
      state.sentinelLeaksBySurface[surface] += 1;
    }
  }

  async function inspectRequest(request, phase, sentinels) {
    const rawUrl = request.url();
    const method = request.method().toUpperCase();
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      state.inspectionErrors += 1;
      state.nonLoopbackRequests += 1;
      return false;
    }

    state.requests += 1;
    state.requestsByPhase[phase] += 1;
    if (!localResource(rawUrl)) state.nonLoopbackRequests += 1;
    inspectValue(rawUrl, "url", phase, sentinels);

    const rawBody = typeof request.postDataBuffer === "function"
      ? request.postDataBuffer()
      : typeof request.postData === "function"
        ? request.postData()
        : null;
    const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
    if (body) inspectValue(body, "body", phase, sentinels);

    let headers;
    let inspectionSucceeded = true;
    try {
      headers = typeof request.allHeaders === "function" ? await request.allHeaders() : request.headers();
    } catch {
      state.inspectionErrors += 1;
      inspectionSucceeded = false;
      headers = {};
    }
    for (const [name, value] of Object.entries(headers ?? {})) {
      inspectValue(name, "headers", phase, sentinels);
      inspectValue(String(value), "headers", phase, sentinels);
    }

    const isApi = apiPath(url.pathname);
    if (isApi) state.apiRequests += 1;
    if (phase === "guest") {
      if (isApi && !allowedGuestApi.has(`${method} ${url.pathname}`))
        state.unexpectedGuestApiRequests += 1;
      if (!SAFE_METHODS.has(method)) state.guestWriteRequests += 1;
    }
    return inspectionSucceeded;
  }

  function observeRequest(request) {
    const existing = requestRecords.get(request);
    if (existing) return existing;
    const phase = state.phase;
    const sentinels = state.phaseSentinels[phase];
    const record = { phase, inspectionSucceeded: true, task: undefined };
    record.task = Promise.resolve()
      .then(() => inspectRequest(request, phase, sentinels))
      .then((succeeded) => {
        record.inspectionSucceeded = succeeded;
      })
      .catch(() => {
        state.inspectionErrors += 1;
        record.inspectionSucceeded = false;
      });
    requestRecords.set(request, record);
    pending.add(record.task);
    record.task.then(() => pending.delete(record.task));
    return record;
  }

  function onRequest(request) {
    observeRequest(request);
  }

  async function guardHttpRoute(route) {
    const request = route.request();
    const record = observeRequest(request);
    let isLoopback = false;
    try {
      isLoopback = localResource(request.url());
    } catch {
      state.inspectionErrors += 1;
    }
    await record.task;
    if (!isLoopback || !record.inspectionSucceeded) {
      if (!isLoopback) state.blockedNonLoopbackRequests += 1;
      try {
        await route.abort();
      } catch {
        state.egressGuardErrors += 1;
        throw new Error("Browser egress guard failed to abort a request");
      }
      return;
    }
    await route.continue();
  }

  async function guardWebSocketRoute(webSocketRoute) {
    let rawUrl = "";
    let isLoopback = false;
    const phase = state.phase;
    const sentinels = state.phaseSentinels[phase];
    try {
      rawUrl = webSocketRoute.url();
      isLoopback = localResource(rawUrl);
      inspectValue(rawUrl, "websocketUrl", phase, sentinels);
    } catch {
      state.inspectionErrors += 1;
    }
    if (!isLoopback) {
      state.blockedNonLoopbackWebSockets += 1;
      try {
        await webSocketRoute.close({ code: 1008, reason: "Non-loopback blocked" });
      } catch {
        state.egressGuardErrors += 1;
        throw new Error("Browser egress guard failed to close a WebSocket");
      }
      return;
    }
    await webSocketRoute.connectToServer();
  }

  function attachPage(page) {
    if (pageListeners.has(page)) return;
    const onConsole = (message) => {
      let isError = false;
      let text = "";
      try {
        isError = message.type() === "error";
        text = message.text();
      } catch {
        state.inspectionErrors += 1;
      }
      const phase = state.phase;
      inspectValue(text, "console", phase, state.phaseSentinels[phase]);
      if (!isError) return;
      state.consoleErrors += 1;
    };
    const onPageError = (error) => {
      state.pageErrors += 1;
      let text = "";
      try {
        text = error instanceof Error ? error.message : String(error);
      } catch {
        state.inspectionErrors += 1;
      }
      const phase = state.phase;
      inspectValue(text, "pageerror", phase, state.phaseSentinels[phase]);
    };
    const onWebSocket = (webSocket) => {
      state.webSocketConnections += 1;
      let rawUrl = "";
      try {
        rawUrl = webSocket.url();
        if (!localResource(rawUrl)) state.nonLoopbackWebSockets += 1;
        const phase = state.phase;
        inspectValue(rawUrl, "websocketUrl", phase, state.phaseSentinels[phase]);
      } catch {
        state.inspectionErrors += 1;
        state.nonLoopbackWebSockets += 1;
      }
      const onFrameSent = ({ payload }) => {
        state.webSocketFramesSent += 1;
        if (state.phase === "guest") state.guestWebSocketFramesSent += 1;
        const text = Buffer.isBuffer(payload) ? payload.toString("utf8") : String(payload);
        const phase = state.phase;
        inspectValue(text, "websocketFrame", phase, state.phaseSentinels[phase]);
      };
      const onSocketError = (error) => {
        state.webSocketErrors += 1;
        const text = Buffer.isBuffer(error) ? error.toString("utf8") : String(error);
        const phase = state.phase;
        inspectValue(text, "websocketError", phase, state.phaseSentinels[phase]);
      };
      webSocket.on("framesent", onFrameSent);
      webSocket.on("socketerror", onSocketError);
      webSocketListeners.set(webSocket, { onFrameSent, onSocketError });
    };
    page.on("console", onConsole);
    page.on("pageerror", onPageError);
    page.on("websocket", onWebSocket);
    pageListeners.set(page, { onConsole, onPageError, onWebSocket });
  }

  const onPage = (page) => attachPage(page);
  const onRequestFailed = () => {
    state.failedRequests += 1;
  };
  const onResponse = (response) => {
    if (response.status() >= 500) state.http5xxResponses += 1;
  };
  context.on("request", onRequest);
  context.on("requestfailed", onRequestFailed);
  context.on("response", onResponse);
  context.on("page", onPage);
  for (const page of context.pages?.() ?? []) attachPage(page);

  return {
    enterAuthenticatedPhase({ forbiddenSentinels = [] } = {}) {
      if (state.phase !== "guest")
        throw new Error("Authenticated phase can only be entered once from guest phase");
      state.phaseSentinels.authenticated = normalizeSentinels(
        forbiddenSentinels,
        "forbiddenSentinels",
      );
      state.phase = "authenticated";
    },

    async installEgressGuards() {
      if (egressGuardsInstalled) throw new Error("Browser egress guards are already installed");
      if (typeof context.route !== "function" || typeof context.routeWebSocket !== "function")
        throw new Error("This Playwright context cannot guard HTTP and WebSocket egress");
      await context.route(/.*/, guardHttpRoute);
      await context.routeWebSocket(/.*/, guardWebSocketRoute);
      egressGuardsInstalled = true;
    },

    async flush() {
      while (pending.size) await Promise.all([...pending]);
    },

    async captureViewports(page, { directory, name = "guest" } = {}) {
      if (typeof directory !== "string" || !directory)
        throw new TypeError("A screenshot directory is required");
      if (!/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(name))
        throw new TypeError("Screenshot name must be a short safe filename stem");
      await mkdir(directory, { recursive: true });
      const checks = [];
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        const measured = await page.evaluate(
          () => Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
        );
        const horizontalOverflowPx = Number.isFinite(measured) ? Math.max(0, measured) : 0;
        const check = { ...viewport, horizontalOverflowPx };
        state.viewportChecks.push(check);
        checks.push(check);
        await page.screenshot({
          path: join(directory, `${name}-${viewport.width}.png`),
          fullPage: true,
        });
      }
      return checks;
    },

    async assertClean({ viewportWidths } = {}) {
      if (
        viewportWidths !== undefined &&
        (!Array.isArray(viewportWidths) ||
          viewportWidths.length === 0 ||
          viewportWidths.some((width) => !Number.isInteger(width) || width < 1))
      ) {
        throw new TypeError("viewportWidths must be a non-empty array of positive integers");
      }
      await this.flush();
      const failures = [];
      const snapshot = cleanSnapshot(state);
      for (const [label, count] of [
        ["non-loopback", snapshot.nonLoopbackRequests],
        ["blocked-non-loopback", snapshot.blockedNonLoopbackRequests],
        ["non-loopback-websockets", snapshot.nonLoopbackWebSockets],
        ["blocked-non-loopback-websockets", snapshot.blockedNonLoopbackWebSockets],
        ["unexpected-guest-api", snapshot.unexpectedGuestApiRequests],
        ["guest-writes", snapshot.guestWriteRequests],
        ["guest-websocket-frames", snapshot.guestWebSocketFramesSent],
        ["sentinel-leaks", snapshot.sentinelLeaks],
        ["console-errors", snapshot.consoleErrors],
        ["page-errors", snapshot.pageErrors],
        ["failed-requests", snapshot.failedRequests],
        ["http-5xx", snapshot.http5xxResponses],
        ["websocket-errors", snapshot.webSocketErrors],
        ["inspection-errors", snapshot.inspectionErrors],
        ["egress-guard-errors", snapshot.egressGuardErrors],
      ]) {
        if (count) failures.push(`${label}=${count}`);
      }
      const relevantViewportChecks = viewportWidths
        ? snapshot.viewportChecks.filter((check) => viewportWidths.includes(check.width))
        : snapshot.viewportChecks;
      const overflowChecks = relevantViewportChecks.filter(
        (check) => check.horizontalOverflowPx > 0,
      ).length;
      if (overflowChecks) failures.push(`horizontal-overflow=${overflowChecks}`);
      if (failures.length) throw new Error(`Browser evidence violations: ${failures.join(", ")}`);
      return snapshot;
    },

    summary() {
      return cleanSnapshot(state);
    },

    dispose() {
      context.off?.("request", onRequest);
      context.off?.("requestfailed", onRequestFailed);
      context.off?.("response", onResponse);
      context.off?.("page", onPage);
      for (const [page, listeners] of pageListeners) {
        page.off?.("console", listeners.onConsole);
        page.off?.("pageerror", listeners.onPageError);
        page.off?.("websocket", listeners.onWebSocket);
      }
      for (const [webSocket, listeners] of webSocketListeners) {
        webSocket.off?.("framesent", listeners.onFrameSent);
        webSocket.off?.("socketerror", listeners.onSocketError);
      }
      pageListeners.clear();
      webSocketListeners.clear();
    },
  };
}
