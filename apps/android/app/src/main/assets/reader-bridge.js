(() => {
  const bridge = window.__margentAndroidBridge;
  if (!bridge) return;

  const ORIGIN = window.location.origin;
  const nativeFetch = window.fetch.bind(window);
  let nextId = 0;

  const pendingConnections = new Map();
  const pendingFetches = new Map();
  const pendingCache = new Map();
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
      case "cacheReply": {
        const entry = pendingCache.get(msg.id);
        if (entry) {
          pendingCache.delete(msg.id);
          if (msg.ok) entry.resolve(msg.value ?? null);
          else entry.reject(new Error("Could not access the reading cache."));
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
        const escaped = !target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
        if (!escaped) {
          const openPopover = document.querySelector("[popover]:popover-open");
          if (openPopover && typeof openPopover.hidePopover === "function") {
            openPopover.hidePopover();
          } else {
            const closeBtn = document.querySelector(
              ".answer-popover button[aria-label], .explanation-card button[aria-label]",
            );
            if (closeBtn instanceof HTMLElement) {
              closeBtn.click();
            } else if (!(window.getSelection()?.isCollapsed ?? true)) {
              window.getSelection()?.removeAllRanges();
            }
          }
        }
        scheduleUiState();
        break;
      }
      case "navigateLibrary": {
        window.location.hash = "#/";
        break;
      }
      case "dispatchAction": {
        if (msg.action && typeof msg.action === "object") {
          window.margent?.dispatchAction?.(msg.action);
        }
        break;
      }
      case "applyPreferences": {
        if (msg.preferences && typeof msg.preferences === "object") {
          window.margent?.applyPreferences?.(msg.preferences);
        }
        break;
      }
      case "systemAccent": {
        if (typeof msg.light === "string" && typeof msg.dark === "string") {
          const systemAccent = { light: msg.light, dark: msg.dark };
          window.__margentInitialPreferences = {
            ...(window.__margentInitialPreferences || {}),
            systemAccent,
          };
          window.margent?.preferencesChanged?.({ systemAccent });
        }
        break;
      }
      case "safeAreaInsets": {
        const { readingWidth, readingHeight, hingeGap } = msg;
        if (readingWidth > 0 && readingHeight > 0 && hingeGap >= 0) {
          window.__margentReadingArea = { width: readingWidth, height: readingHeight, hingeGap };
          window.dispatchEvent(new Event("margent-reading-area"));
        }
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
    copyText(text) {
      if (typeof text === "string" && text.length > 0) {
        send({ type: "copyText", text });
      }
    },
  };
  window.__margentMobile = mobileHandle;
  window.__margentReadingCache = {
    postMessage({ operation, key, value }) {
      const id = String(++nextId);
      return new Promise((resolve, reject) => {
        pendingCache.set(id, { resolve, reject });
        send({ type: "cache", id, operation, key, value });
      });
    },
  };
  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.margentConnection = mobileHandle;

  // 1b. Native mobile floating chrome handle (platform-neutral + iOS alias for earlier desktop bundles).
  const chromeHandle = {
    postMessage(payload) {
      if (payload && typeof payload === "object") {
        send({ type: "chrome", payload });
      }
      return Promise.resolve(true);
    },
  };
  window.__margentMobileChrome = chromeHandle;
  window.__margentIOSChrome = true;
  window.__margentAndroidChrome = true;
  window.webkit.messageHandlers.margentIOS = chromeHandle;
  if (document.documentElement) {
    document.documentElement.setAttribute("data-android-client", "");
  }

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
    const hasModal = Boolean(
      document.querySelector(
        '[aria-modal="true"], dialog[open], [popover]:popover-open, .chat-panel, .answer-popover, .explanation-card',
      ),
    );
    if (route !== lastRoute || hasModal !== lastModal) {
      lastRoute = route;
      lastModal = hasModal;
      send({ type: "uiState", route, hasModal });
    }
  }

  let safeAreaStyleEl = null;
  function applySafeAreaFallback(top, right, bottom, left) {
    const rootEl = document.documentElement;
    if (rootEl) {
      rootEl.style.setProperty("--safe-area-top", `${top}px`);
      rootEl.style.setProperty("--safe-area-right", `${right}px`);
      rootEl.style.setProperty("--safe-area-bottom", `${bottom}px`);
      rootEl.style.setProperty("--safe-area-left", `${left}px`);
    }
    if (!document.head) return;
    if (!safeAreaStyleEl) {
      safeAreaStyleEl = document.createElement("style");
      safeAreaStyleEl.id = "margent-android-safe-area";
      document.head.appendChild(safeAreaStyleEl);
    }
    safeAreaStyleEl.textContent = `:root[data-mobile-client] #root { inset: ${top}px ${right}px ${bottom}px ${left}px; }`;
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
    document.documentElement?.setAttribute("data-android-client", "");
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
  document.addEventListener("toggle", scheduleUiState, true);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObservers, { once: true });
  } else {
    startObservers();
  }
})();
