import CryptoKit
import Foundation
import Security

struct MobileTLSIdentity: Codable, Sendable {
    let key: String
    let cert: String

    /// The Keychain holds only the private key. Renewal keeps the scanned public-key fingerprint.
    @concurrent
    nonisolated static func load(for folder: URL) async throws -> Self {
        let account = SHA256.hash(data: Data(folder.standardizedFileURL.path.utf8))
            .map { String(format: "%02x", $0) }.joined()
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.margent.mobile-tls",
            kSecAttrAccount as String: account,
        ]
        func read() throws -> String? {
            var value: CFTypeRef?
            let query = item.merging([kSecReturnData as String: true]) { _, new in new }
            let status = SecItemCopyMatching(query as CFDictionary, &value)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = value as? Data,
                  let key = String(data: data, encoding: .utf8) else { throw failure() }
            return key
        }
        let key: String
        if let stored = try read() {
            key = stored
        } else {
            let candidate = P256.Signing.PrivateKey().pemRepresentation
            let values = item.merging([
                kSecValueData as String: Data(candidate.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                kSecAttrLabel as String: "Margent desktop pairing key",
            ]) { _, new in new }
            switch SecItemAdd(values as CFDictionary, nil) {
            case errSecSuccess: key = candidate
            case errSecDuplicateItem:
                guard let stored = try read() else { throw failure() }
                key = stored
            default: throw failure()
            }
        }
        let signer = Process()
        let input = Pipe(), output = Pipe()
        signer.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
        signer.arguments = ["req", "-new", "-x509", "-sha256", "-days", "365", "-subj",
                            "/CN=Margent Desktop", "-key", "/dev/stdin"]
        signer.standardInput = input
        signer.standardOutput = output
        signer.standardError = FileHandle.nullDevice
        try signer.run()
        defer { if signer.isRunning { signer.terminate() } }
        try input.fileHandleForWriting.write(contentsOf: Data(key.utf8))
        try input.fileHandleForWriting.close()
        let bytes = try output.fileHandleForReading.readToEnd()
        signer.waitUntilExit()
        guard signer.terminationStatus == 0, let bytes, let cert = String(data: bytes, encoding: .utf8)
        else { throw failure() }
        return Self(key: key, cert: cert)
    }

    private nonisolated static func failure() -> NSError {
        NSError(domain: "Margent.MobileIdentity", code: 1)
    }
}
