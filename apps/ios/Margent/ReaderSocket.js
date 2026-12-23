(() => {
    const bridge = window.webkit.messageHandlers.readerSocket;
    window.__margentReadingCache = window.webkit.messageHandlers.margentReadingCache;
    let nextID = 0;
    class ReaderSocket extends EventTarget {
        id = String(++nextID);
        readyState = WebSocket.CONNECTING;
        constructor(url) {
            super();
            void this.read(url.href);
        }
        post(operation, args = {}) {
            return bridge.postMessage({ id: this.id, operation, ...args });
        }
        async read(url) {
            try {
                await this.post("open", { url });
                while (this.readyState !== WebSocket.CLOSED) {
                    const frame = await this.post("receive");
                    if (this.readyState === WebSocket.CLOSED) return;
                    if ("close" in frame) {
                        this.finish(frame.close);
                        return;
                    }
                    if (this.readyState === WebSocket.CONNECTING) {
                        this.readyState = WebSocket.OPEN;
                        this.dispatchEvent(new Event("open"));
                    }
                    this.dispatchEvent(new MessageEvent("message", { data: frame.text }));
                }
            } catch {
                this.finish(1006);
            }
        }
        send(text) {
            void this.post("send", { text }).catch(() => this.finish(1006));
        }
        close() {
            if (this.readyState === WebSocket.CLOSED) return;
            void this.post("close").catch(() => {});
            this.finish(1000);
        }
        finish(code) {
            if (this.readyState === WebSocket.CLOSED) return;
            if (this.readyState === WebSocket.CONNECTING) this.dispatchEvent(new Event("error"));
            this.readyState = WebSocket.CLOSED;
            this.dispatchEvent(new CloseEvent("close", { code: code || 1006 }));
        }
    }
    window.margentOpenEventSocket = (url) => new ReaderSocket(url);
})();
