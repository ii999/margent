import Foundation
import Security

/// The secret that admits the web view, and nothing else, to the service for one launch.
///
/// The shell creates a new secret every time it starts the service, hands it to the
/// service over standard input, and places it in the web view's cookie store.
struct LaunchSecret: Sendable, CustomStringConvertible {
    /// 32 random bytes as 64 lowercase hexadecimal digits, the form the service accepts.
    let value: String

    static func generate() throws(LaunchSecretError) -> LaunchSecret {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard status == errSecSuccess else {
            throw LaunchSecretError(status: status)
        }
        return LaunchSecret(value: bytes.map { String(format: "%02x", $0) }.joined())
    }

    /// Keeps the value out of logs and debug output that interpolate the secret by accident.
    var description: String { "LaunchSecret(redacted)" }
}

struct LaunchSecretError: Error, LocalizedError {
    let status: OSStatus

    var errorDescription: String? {
        "The system could not produce random bytes for the launch secret (OSStatus \(status))."
    }
}
