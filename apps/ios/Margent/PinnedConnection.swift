import CryptoKit
import Foundation
import Security

/// One URL session confined to one desktop endpoint and pinned to its TLS public key. Every
/// pairing secret, credential, request body and WebSocket upgrade goes through it, so nothing
/// reaches a host that does not present the pinned key at the selected address and port.
nonisolated final class PinnedConnection: Sendable {
    let endpoint: URL
    let pin: String
    let session: URLSession
    private let trust: PinnedTrust

    init(endpoint: URL, pin: String) {
        self.endpoint = endpoint
        self.pin = pin
        trust = PinnedTrust(host: endpoint.bareHost ?? "", port: endpoint.port ?? -1, pin: pin)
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

    /// Whether `url` names exactly this endpoint, over HTTPS or WSS.
    func contains(_ url: URL) -> Bool {
        (url.scheme == "https" || url.scheme == "wss") && url.bareHost == endpoint.bareHost
            && url.port == endpoint.port && url.user == nil && url.password == nil
    }

    /// The number of handshakes so far whose key did not match the pin. A request that fails
    /// after this number grew failed because of the key, not because the host was unreachable.
    var mismatches: Int { trust.mismatches }

    func invalidate() {
        session.invalidateAndCancel()
    }
}

private nonisolated final class PinnedTrust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let host: String
    let port: Int
    let pin: String
    private let lock = NSLock()
    private var mismatchCount = 0

    init(host: String, port: Int, pin: String) {
        self.host = host
        self.port = port
        self.pin = pin
    }

    var mismatches: Int { lock.withLock { mismatchCount } }

    private func evaluate(_ challenge: URLAuthenticationChallenge) -> (
        URLSession.AuthChallengeDisposition, URLCredential?
    ) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) == host,
              space.port == port,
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
