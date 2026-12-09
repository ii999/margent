import CryptoKit
import Foundation
import Security

struct PairingCode: Decodable {
    let origin: URL
    let pin: String
    let secret: String

    func validate() throws {
        guard origin.scheme == "https", origin.host != nil, origin.port != nil,
            origin.user == nil, origin.password == nil, origin.path.isEmpty,
            origin.query == nil, origin.fragment == nil,
            [pin, secret].allSatisfy({ s in
                s.utf8.count == 64
                    && s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
            })
        else { throw URLError(.badURL) }
    }

    func contains(_ url: URL) -> Bool {
        url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
            && url.user == nil && url.password == nil
    }
}

final class Trust: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let code: PairingCode
    let onKeyMismatch: @Sendable (Trust) -> Void
    init(_ code: PairingCode, onKeyMismatch: @escaping @Sendable (Trust) -> Void) {
        self.code = code
        self.onKeyMismatch = onKeyMismatch
    }

    func evaluate(_ challenge: URLAuthenticationChallenge) -> (
        URLSession.AuthChallengeDisposition, URLCredential?
    ) {
        let peer = challenge.protectionSpace
        guard peer.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            peer.host == code.origin.host, peer.port == code.origin.port,
            let trust = peer.serverTrust,
            let certificates = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
            let leaf = certificates.first
        else { return (.cancelAuthenticationChallenge, nil) }
        guard let key = SecCertificateCopyKey(leaf),
            let bytes = SecKeyCopyExternalRepresentation(key, nil) as Data?,
            bytes.count == 65, bytes.first == 4
        else {
            onKeyMismatch(self)
            return (.cancelAuthenticationChallenge, nil)
        }
        let actual = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard actual == code.pin else {
            onKeyMismatch(self)
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.useCredential, URLCredential(trust: trust))
    }

    func urlSession(
        _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let answer = evaluate(challenge)
        completionHandler(answer.0, answer.1)
    }

    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
