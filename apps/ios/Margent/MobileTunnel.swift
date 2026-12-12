import Foundation
import Network

/// The outer session authenticates the public hostname with system trust. Each
/// accepted loopback stream carries one independent, pinned TLS session. Only
/// encrypted records cross this adapter, including for the reader event stream.
///
/// iOS reclaims the listening socket while the app is suspended, so the listener can be replaced,
/// on another port, for as long as the tunnel is open.
nonisolated final class MobileTunnel: @unchecked Sendable {
    private let queue = DispatchQueue(label: "app.margent.tunnel")
    private let session: URLSession
    private let remote: URL
    private let lock = NSLock()
    /// Guarded by `lock`. Zero while no listener is ready.
    private var port: UInt16 = 0
    // Accessed exclusively on queue.
    private var listener: NWListener?
    private var waiting = [CheckedContinuation<Bool, Never>]()
    private var streams = [ObjectIdentifier: TunnelStream]()
    private var closed = false

    var local: URL {
        // A failed or stopped listener must never fall back to the public URL.
        URL(string: "https://127.0.0.1:\(lock.withLock { port })")!
    }

    init(remote: URL) {
        self.remote = remote
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        session = URLSession(configuration: config, delegate: TunnelRedirectPolicy(), delegateQueue: nil)
    }

    /// Whether the loopback listener is ready, after starting one when there is none.
    func prepare() async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                if closed {
                    continuation.resume(returning: false)
                } else if listener != nil, lock.withLock({ port }) != 0 {
                    continuation.resume(returning: true)
                } else {
                    waiting.append(continuation)
                    if listener == nil { listen() }
                }
            }
        }
    }

    /// Drops the listener whose port refused a connection, so that the next `prepare` replaces it.
    /// The refusal of a listener that has already been replaced changes nothing.
    func discard(refusedPort: Int?) {
        queue.async { [self] in
            guard let refusedPort, refusedPort != 0, refusedPort == Int(lock.withLock { port }) else { return }
            stopListening()
        }
    }

    func close() {
        queue.async { [self] in
            // No task may be created after the session is invalidated.
            closed = true
            stopListening()
            for stream in Array(streams.values) { stream.stop() }
            session.invalidateAndCancel()
        }
    }

    private func listen() {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        guard PairingCode.publicOrigin(remote.absoluteString) != nil,
              let next = try? NWListener(using: parameters)
        else { return settle(false) }
        listener = next
        next.stateUpdateHandler = { [weak self, weak next] state in
            guard let self, let next, self.listener === next else { return }
            switch state {
            case .ready:
                guard let port = next.port?.rawValue, port >= 1024 else { return self.stopListening() }
                self.lock.withLock { self.port = port }
                self.settle(true)
            case .failed, .cancelled: self.stopListening()
            default: break
            }
        }
        next.newConnectionHandler = { [weak self, weak next] connection in
            guard let self, let next, self.listener === next, !self.closed, self.streams.count < 16,
                  let port = next.port, var url = URLComponents(url: self.remote, resolvingAgainstBaseURL: false)
            else { connection.cancel(); return }
            url.scheme = "wss"
            url.path = "/mobile/tunnel"
            guard let address = url.url else { connection.cancel(); return }
            var request = URLRequest(url: address)
            request.setValue(String(port.rawValue), forHTTPHeaderField: "X-Margent-Port")
            let key = ObjectIdentifier(connection)
            let stream = TunnelStream(connection, self.session.webSocketTask(with: request), self.queue) {
                [weak self] in self?.streams[key] = nil
            }
            self.streams[key] = stream
            stream.start()
        }
        next.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 5) { [weak self, weak next] in
            guard let self, let next, self.listener === next, self.lock.withLock({ self.port }) == 0 else { return }
            self.stopListening()
        }
    }

    private func stopListening() {
        let previous = listener
        listener = nil
        lock.withLock { port = 0 }
        previous?.cancel()
        settle(false)
    }

    private func settle(_ ready: Bool) {
        let continuations = waiting
        waiting = []
        for continuation in continuations { continuation.resume(returning: ready) }
    }
}

private nonisolated final class TunnelRedirectPolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// One outstanding read and write per direction keeps backpressure on large transfers.
private nonisolated final class TunnelStream: @unchecked Sendable {
    private let client: NWConnection
    private let edge: URLSessionWebSocketTask
    private let queue: DispatchQueue
    private let removed: @Sendable () -> Void
    private var stopped = false

    init(_ client: NWConnection, _ edge: URLSessionWebSocketTask, _ queue: DispatchQueue,
         removed: @escaping @Sendable () -> Void) {
        self.client = client
        self.edge = edge
        self.queue = queue
        self.removed = removed
    }

    func start() {
        client.start(queue: queue)
        edge.maximumMessageSize = 65536
        edge.resume()
        readClient()
        readEdge()
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        client.cancel()
        edge.cancel()
        removed()
    }

    private func readClient() {
        guard !stopped else { return }
        client.receive(minimumIncompleteLength: 1, maximumLength: 32768) { [self] data, _, done, error in
            guard !stopped, error == nil, let data, !data.isEmpty else { stop(); return }
            edge.send(.data(data)) { [self] error in
                queue.async { [self] in
                    if done || error != nil { stop() } else { readClient() }
                }
            }
        }
    }

    private func readEdge() {
        guard !stopped else { return }
        edge.receive { [self] result in
            queue.async { [self] in
                guard !stopped, case .success(.data(let data)) = result else { stop(); return }
                client.send(content: data, completion: .contentProcessed { [self] error in
                    if error != nil { stop() } else { readEdge() }
                })
            }
        }
    }
}
