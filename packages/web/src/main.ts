// Opens the events connection to the service and shows its state.
//
// The page is served by the service it connects to, so the connection uses the
// page's own host. The launch secret travels in a cookie that the native shell
// set before loading the page; the page never sees it.

const EVENTS_PATH = "/events";

type ConnectionState = "connecting" | "connected" | "disconnected";

const statusElement = document.getElementById("connection-status");
if (statusElement === null) {
  throw new Error("The page has no element with id connection-status.");
}
const status = statusElement;

function show(state: ConnectionState, text: string): void {
  status.dataset["state"] = state;
  status.textContent = text;
}

function connect(): void {
  const url = new URL(EVENTS_PATH, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  const pingId = crypto.randomUUID();
  let pingSentAt = 0;

  socket.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = parseMessage(event.data);
    if (message?.type === "hello") {
      pingSentAt = performance.now();
      socket.send(JSON.stringify({ type: "ping", id: pingId }));
    } else if (message?.type === "pong" && message.id === pingId) {
      const roundTrip = Math.max(1, Math.round(performance.now() - pingSentAt));
      show("connected", `Connected to the service. Round trip: ${String(roundTrip)} ms.`);
    }
  });
  socket.addEventListener("close", () => {
    show("disconnected", "Not connected to the service.");
  });
}

function parseMessage(data: unknown): { type?: unknown; id?: unknown } | undefined {
  if (typeof data !== "string") {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

connect();
