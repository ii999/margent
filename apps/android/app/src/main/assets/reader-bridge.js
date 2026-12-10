(() => {
  const bridge = window.__margentAndroidBridge;
  if (!bridge) return;

  const ORIGIN = window.location.origin;
  const nativeFetch = window.fetch.bind(window);
  let nextId = 0;

  const pendingConnections = new Map();
  const pendingFetches = new Map();
  const sockets = new Map();

  function send(payload) {
    bridge.postMessage(JSON.stringify(payload));
  }

  function decodeBodyHeaders(headersInit) {
    const out = {};
    if (!headersInit) return out;
    const h = new Headers(headersInit);
    for (const name of ["content-type", "accept", "x-margent-client"]) {
      const value = h.get(name);
      if (value !== null) out[name] = value;
    }
    return out;
  }

  function isNullBodyStatus(status) {
    return status === 204 || status === 205 || status === 304;
  }

  // Receive replies and push commands from the native Android shell.
  bridge.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "connectionReply": {
        const entry = pendingConnections.get(msg.id);
        if (entry) {
          pendingConnections.delete(msg.id);
          entry.resolve(Boolean(msg.ok));
        }
        break;
      }
      case "fetchReply": {
        const entry = pendingFetches.get(msg.id);
        if (entry) {
          pendingFetches.delete(msg.id);
          entry.cleanup();
          const status = Number(msg.status) || 500;
          const headers = new Headers(msg.headers || {});
          const body = isNullBodyStatus(status) ? null : (msg.body ?? "");
          entry.resolve(new Response(body, { status, headers }));
        }
        break;
      }
      case "fetchError": {
        const entry = pendingFetches.get(msg.id);
        if (entry) {
          pendingFetches.delete(msg.id);
          entry.cleanup();
          entry.reject(new TypeError(msg.message || "Network request failed"));
        }
        break;
      }
      case "wsOpen": {
        const sock = sockets.get(msg.id);
        if (sock) sock._onNativeOpen();
        break;
      }
      case "wsMessage": {
        const sock = sockets.get(msg.id);
        if (sock) sock._onNativeMessage(msg.text);
        break;
      }
      case "wsClose": {
        const sock = sockets.get(msg.id);
        if (sock) {
          sockets.delete(msg.id);
          sock._onNativeClose(Number(msg.code) || 1006);
        }
        break;
      }
      case "prepareToClose": {
        const done = () => send({ type: "prepareDone", id: msg.id });
        try {
          Promise.resolve(window.margent?.prepareToClose?.()).then(done, done);
        } catch {
          done();
        }
        break;
      }
      case "dismissModal": {
        const target = document.activeElement || document;
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        break;
      }
      case "navigateLibrary": {
        window.location.hash = "#/";
        break;
      }
      case "safeAreaInsets": {
        applySafeAreaFallback(
          Number(msg.top) || 0,
          Number(msg.right) || 0,
          Number(msg.bottom) || 0,
          Number(msg.left) || 0,
        );
        break;
      }
    }
  };

  // Establish the native reply proxy immediately.
  send({ type: "hello" });

  // 1. Mobile shell connection handle (platform-neutral + WebKit alias for earlier v1 desktops).
  const mobileHandle = {
    postMessage(event) {
      const id = String(++nextId);
      return new Promise((resolve) => {
        pendingConnections.set(id, { resolve });
        send({ type: "connection", id, event: String(event) });
      });
    },
    openExternal(url) {
      if (typeof url === "string") {
        send({ type: "openExternal", url });
      }
    },
  };
  window.__margentMobile = mobileHandle;
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.margentConnection = mobileHandle;

  // 2. Intercept same-origin `/api/*` fetch calls and block all non-origin fetches.
  window.fetch = async (input, init) => {
    let url;
    let method = init?.method;
    let headersInit = init?.headers;
    let body = init?.body;
    let signal = init?.signal;

    try {
      if (input instanceof Request) {
        url = new URL(input.url, window.location.href);
        method = method ?? input.method;
        headersInit = headersInit ?? input.headers;
        signal = signal ?? input.signal;
      } else {
        url = new URL(String(input), window.location.href);
      }
    } catch {
      throw new TypeError("Invalid request URL");
    }

    if (url.origin !== ORIGIN) {
      throw new TypeError("Blocked non-origin fetch");
    }

    if (!url.pathname.startsWith("/api/")) {
      return nativeFetch(input, init);
    }

    const upperMethod = String(method || "GET").toUpperCase();
    if (signal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }

    let bodyText = null;
    if (body !== undefined && body !== null) {
      if (typeof body !== "string") {
        throw new TypeError("Unsupported non-string request body");
      }
      bodyText = body;
    } else if (input instanceof Request && upperMethod !== "GET" && upperMethod !== "HEAD") {
      const clonedText = await input.clone().text();
      if (clonedText.length > 0) bodyText = clonedText;
    }

    const id = String(++nextId);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!pendingFetches.has(id)) return;
        pendingFetches.delete(id);
        send({ type: "fetchAbort", id });
        reject(new DOMException("The operation was aborted.", "AbortError"));
      };
      const cleanup = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      pendingFetches.set(id, { resolve, reject, cleanup });
      send({
        type: "fetch",
        id,
        method: upperMethod,
        path: url.pathname + url.search,
        headers: decodeBodyHeaders(headersInit),
        body: bodyText,
      });
    });
  };

  // 3. Bridged WebSocket for `/events`, plus defense-in-depth blocking of raw WebSocket/EventSource/sendBeacon.
  const WS_CONNECTING = 0;
  const WS_OPEN = 1;
  const WS_CLOSING = 2;
  const WS_CLOSED = 3;

  class ReaderSocket extends EventTarget {
    constructor(url) {
      super();
      this.id = String(++nextId);
      this.readyState = WS_CONNECTING;
      sockets.set(this.id, this);
      send({ type: "wsOpen", id: this.id, url: url instanceof URL ? url.href : String(url) });
    }
    _onNativeOpen() {
      if (this.readyState !== WS_CONNECTING) return;
      this.readyState = WS_OPEN;
      this.dispatchEvent(new Event("open"));
    }
    _onNativeMessage(text) {
      if (this.readyState === WS_CLOSED) return;
      if (this.readyState === WS_CONNECTING) {
        this.readyState = WS_OPEN;
        this.dispatchEvent(new Event("open"));
      }
      this.dispatchEvent(new MessageEvent("message", { data: text }));
    }
    _onNativeClose(code) {
      if (this.readyState === WS_CLOSED) return;
      if (this.readyState === WS_CONNECTING) this.dispatchEvent(new Event("error"));
      this.readyState = WS_CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code: code || 1006 }));
    }
    send(text) {
      if (this.readyState !== WS_OPEN) return;
      send({ type: "wsSend", id: this.id, text: String(text) });
    }
    close() {
      if (this.readyState === WS_CLOSED) return;
      sockets.delete(this.id);
      send({ type: "wsClose", id: this.id });
      this.readyState = WS_CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code: 1000 }));
    }
  }

  window.margentOpenEventSocket = (url) => new ReaderSocket(url);

  function BlockedWebSocket() {
    throw new DOMException("Direct WebSocket connections are disabled in the Margent reader.", "SecurityError");
  }
  BlockedWebSocket.CONNECTING = WS_CONNECTING;
  BlockedWebSocket.OPEN = WS_OPEN;
  BlockedWebSocket.CLOSING = WS_CLOSING;
  BlockedWebSocket.CLOSED = WS_CLOSED;
  try {
    Object.defineProperty(window, "WebSocket", { value: BlockedWebSocket, configurable: false });
  } catch {}
  try {
    Object.defineProperty(window, "EventSource", {
      value: function BlockedEventSource() {
        throw new DOMException("EventSource is disabled in the Margent reader.", "SecurityError");
      },
      configurable: false,
    });
  } catch {}
  try {
    Object.defineProperty(navigator, "sendBeacon", { value: () => false, configurable: false });
  } catch {}

  // 4. Intercept user-activated external `window.open` for earlier v1 desktop bundles.
  window.open = (url) => {
    const raw = url instanceof URL ? url.href : typeof url === "string" ? url : null;
    if (raw && navigator.userActivation?.isActive) {
      mobileHandle.openExternal(raw);
    }
    return null;
  };

  // 5. Observe `<meta name="theme-color">`, route hash, and modal state for native chrome & predictive back.
  let lastColor = "";
  function reportThemeColor() {
    const meta = document.head?.querySelector('meta[name="theme-color"]');
    const color = meta?.content?.trim() || "";
    if (color && color !== lastColor) {
      lastColor = color;
      send({ type: "themeColor", color });
    }
  }

  let lastRoute = "";
  let lastModal = false;
  function reportUiState() {
    const hash = window.location.hash || "";
    const route = hash.startsWith("#/read/") ? hash.slice(1) : "/";
    const hasModal = Boolean(document.querySelector('[aria-modal="true"], dialog[open]'));
    if (route !== lastRoute || hasModal !== lastModal) {
      lastRoute = route;
      lastModal = hasModal;
      send({ type: "uiState", route, hasModal });
    }
  }

  let safeAreaStyleEl = null;
  function applySafeAreaFallback(top, right, bottom, left) {
    if (!document.head) return;
    // Measure whether WebView natively supplies each `env(safe-area-inset-*)` edge.
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);" +
      "padding-bottom:env(safe-area-inset-bottom);padding-left:env(safe-area-inset-left);";
    (document.body || document.documentElement).appendChild(probe);
    const cs = getComputedStyle(probe);
    const envTop = parseFloat(cs.paddingTop) || 0;
    const envRight = parseFloat(cs.paddingRight) || 0;
    const envBottom = parseFloat(cs.paddingBottom) || 0;
    const envLeft = parseFloat(cs.paddingLeft) || 0;
    probe.remove();

    const needsTop = top > 0 && envTop === 0;
    const needsRight = right > 0 && envRight === 0;
    const needsBottom = bottom > 0 && envBottom === 0;
    const needsLeft = left > 0 && envLeft === 0;
    if (!needsTop && !needsRight && !needsBottom && !needsLeft) {
      if (safeAreaStyleEl) {
        safeAreaStyleEl.remove();
        safeAreaStyleEl = null;
      }
      return;
    }

    const useTop = needsTop ? `${top}px` : "env(safe-area-inset-top)";
    const useRight = needsRight ? `${right}px` : "env(safe-area-inset-right)";
    const useBottom = needsBottom ? `${bottom}px` : "env(safe-area-inset-bottom)";
    const useLeft = needsLeft ? `${left}px` : "env(safe-area-inset-left)";
    if (!safeAreaStyleEl) {
      safeAreaStyleEl = document.createElement("style");
      safeAreaStyleEl.id = "margent-android-safe-area";
      document.head.appendChild(safeAreaStyleEl);
    }
    safeAreaStyleEl.textContent = `:root[data-mobile-client] #root { inset: ${useTop} ${useRight} ${useBottom} ${useLeft}; }`;
  }

  let uiStateQueued = false;
  function scheduleUiState() {
    if (uiStateQueued) return;
    uiStateQueued = true;
    queueMicrotask(() => {
      uiStateQueued = false;
      reportUiState();
    });
  }

  function startObservers() {
    reportThemeColor();
    reportUiState();
    const headObserver = new MutationObserver(reportThemeColor);
    if (document.head) {
      headObserver.observe(document.head, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["content"],
      });
    }
    const bodyObserver = new MutationObserver(scheduleUiState);
    if (document.documentElement) {
      bodyObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-modal", "open"],
      });
    }
  }

  window.addEventListener("hashchange", reportUiState);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObservers, { once: true });
  } else {
    startObservers();
  }
})();
