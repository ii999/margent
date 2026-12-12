import CryptoKit
import Foundation
import Security

/// One URL session confined to one desktop endpoint and pinned to its TLS public key. Every
/// pairing secret, credential, request body and WebSocket upgrade goes through it, so nothing
/// reaches a host that does not present the pinned key at the selected address and port.
nonisolated final class PinnedConnection: Sendable {
    var endpoint: URL { trust.endpoint }
    var pairingVersion: Int { trust.tunnel == nil ? MobileVersions.pairing : MobileVersions.tunnel }
    let pin: String
    let session: URLSession
    private let trust: PinnedTrust

    init(endpoint: URL, pin: String) {
        self.pin = pin
        trust = PinnedTrust(endpoint: endpoint, pin: pin)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.timeoutIntervalForRequest = 8
        configuration.waitsForConnectivity = false
        session = URLSession(configuration: configuration, delegate: trust, delegateQueue: nil)
    }

    /// Whether `endpoint` can take a request. A tunnel's loopback endpoint may have changed. The
    /// connection may be invalidated while a tunnel starts, after which `session` takes no task.
    func prepare() async -> Bool {
        if let tunnel = trust.tunnel, await !tunnel.prepare() { return false }
        return !trust.invalidated
    }

    /// Notes why a request to `url` got no answer. Behind a tunnel, a refused connection means that
    /// the phone's own loopback listener is gone; the public host never causes it.
    func unanswered(_ url: URL?, code: URLError.Code?) {
        if code == .cannotConnectToHost { trust.tunnel?.discard(refusedPort: url?.port) }
    }

    /// Whether `url` names exactly this endpoint, over HTTPS or WSS.
    func contains(_ url: URL) -> Bool {
        (url.scheme == "https" || url.scheme == "wss") && url.bareHost == endpoint.bareHost
            && url.port == endpoint.port && url.user == nil && url.password == nil
    }

    /// The number of handshakes so far whose key did not match the pin. A request that fails
    /// after this number grew failed because of the key, not because the host was unreachable.
    var mismatches: Int { trust.mismatches }

    /// Sends `request` unless the connection was invalidated. `URLSession` raises an exception for
    /// a task created after invalidation, so creating a task and invalidating exclude each other.
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let pending = PendingTask()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let task = trust.whileValid {
                    session.dataTask(with: request) { data, response, error in
                        if let data, let response, error == nil {
                            continuation.resume(returning: (data, response))
                        } else {
                            continuation.resume(throwing: error ?? URLError(.badServerResponse))
                        }
                    }
                }
                if let task { pending.start(task) } else { continuation.resume(throwing: URLError(.cancelled)) }
            }
        } onCancel: {
            pending.cancel()
        }
    }

    func invalidate() {
        trust.invalidate(session)
        trust.tunnel?.close()
    }
}

/// Carries a cancellation to a URL session task, whichever of the two comes first.
private nonisolated final class PendingTask: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionTask?
    private var cancelled = false

    func start(_ task: URLSessionTask) {
        let stopped = lock.withLock {
            self.task = task
            return cancelled
        }
        task.resume()
        if stopped { task.cancel() }
    }

    func cancel() {
        let running = lock.withLock {
            cancelled = true
            return task
        }
        running?.cancel()
    }
}

private nonisolated final class PinnedTrust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let tunnel: MobileTunnel?
    private let direct: URL
    var endpoint: URL { tunnel?.local ?? direct }
    let pin: String
    private let lock = NSLock()
    private var mismatchCount = 0
    private var isInvalidated = false

    init(endpoint: URL, pin: String) {
        direct = endpoint
        tunnel = endpoint.port == nil ? MobileTunnel(remote: endpoint) : nil
        self.pin = pin
    }

    var mismatches: Int { lock.withLock { mismatchCount } }
    var invalidated: Bool { lock.withLock { isInvalidated } }

    func whileValid<T>(_ body: () -> T) -> T? {
        lock.withLock { isInvalidated ? nil : body() }
    }

    func invalidate(_ session: URLSession) {
        lock.withLock {
            isInvalidated = true
            session.invalidateAndCancel()
        }
    }

    private func evaluate(_ challenge: URLAuthenticationChallenge) -> (
        URLSession.AuthChallengeDisposition, URLCredential?
    ) {
        let space = challenge.protectionSpace
        let selected = endpoint
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) == selected.bareHost,
              space.port == selected.port,
              let trust = space.serverTrust
        else { return (.cancelAuthenticationChallenge, nil) }
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first,
              let key = SecCertificateCopyKey(leaf),
              let bytes = SecKeyCopyExternalRepresentation(key, nil) as Data?,
              bytes.count == 65, bytes.first == 4,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == pin
        else {
            lock.withLock { mismatchCount += 1 }
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.useCredential, URLCredential(trust: trust))
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let answer = evaluate(challenge)
        completionHandler(answer.0, answer.1)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let answer = evaluate(challenge)
        completionHandler(answer.0, answer.1)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
