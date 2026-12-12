import Foundation
import Network

/// The outer session authenticates the public hostname with system trust. Each
/// accepted loopback stream carries one independent, pinned TLS session. Only
/// encrypted records cross this adapter, including for the reader event stream.
nonisolated final class MobileTunnel: @unchecked Sendable {
    private let queue = DispatchQueue(label: "app.margent.tunnel")
    private let listener: NWListener?
    private let session: URLSession
    private let remote: URL
    let ready: Task<Bool, Never>
    // Accessed exclusively on queue.
    private var streams = [ObjectIdentifier: TunnelStream]()
    private var closed = false

    var local: URL {
        // A failed or stopped listener must never fall back to the public URL.
        URL(string: "https://127.0.0.1:\(listener?.port?.rawValue ?? 0)")!
    }

    init(remote: URL) {
        self.remote = remote
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 8
        session = URLSession(configuration: config, delegate: TunnelRedirectPolicy(), delegateQueue: nil)
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try? NWListener(using: parameters)
        let (states, continuation) = AsyncStream<Bool>.makeStream()
        ready = Task {
            for await success in states { return success }
            return false
        }
        guard let listener, PairingCode.publicOrigin(remote.absoluteString) != nil else {
            continuation.finish()
            return
        }
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                continuation.yield((self?.listener?.port?.rawValue ?? 0) >= 1024)
                continuation.finish()
            case .failed, .cancelled:
                continuation.finish()
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self, !self.closed, self.streams.count < 16, let port = self.listener?.port,
                  var url = URLComponents(url: self.remote, resolvingAgainstBaseURL: false)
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
        listener.start(queue: queue)
        queue.asyncAfter(deadline: .now() + 5) { continuation.finish() }
    }

    func close() {
        listener?.cancel()
        ready.cancel()
        session.invalidateAndCancel()
        queue.async { [self] in
            closed = true
            for stream in Array(streams.values) { stream.stop() }
        }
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
