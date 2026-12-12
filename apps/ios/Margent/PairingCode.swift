import Foundation
import Network

/// Which application must be updated before a phone and a desktop can talk.
nonisolated enum UpdateTarget: String, Decodable, Sendable {
    case phone
    case desktop
    case both
}

/// The versions this build of the phone supports, sent on pairing and on each session check.
/// `packages/protocol/src/mobile.ts` defines the same ranges for the desktop.
nonisolated enum MobileVersions {
    static let pairing = 1
    static let tunnel = 2
    static let body: [String: [String: Int]] = [
        "service": ["min": 1, "max": 1],
        "bridge": ["min": 1, "max": 1],
    ]
}

/// A pairing code: the desktop's HTTPS origin, the SHA-256 pin of its TLS public key,
/// and a single-use secret. `docs/mobile-pairing-protocol.md` describes the encoding.
nonisolated struct PairingCode: Equatable, Sendable {
    let endpoint: URL
    let pin: String
    let secret: String

    enum Scan: Equatable, Sendable {
        case pair(PairingCode)
        case update(UpdateTarget)
        case invalid
    }

    /// Reads the version before any other field, so that a code from a newer or older desktop
    /// names the application to update without exchanging anything.
    static func decode(_ data: Data) -> Scan {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let number = object["version"] as? NSNumber,
              CFGetTypeID(number) == CFNumberGetTypeID(),
              let version = Int(exactly: number.doubleValue), version >= 0
        else { return .invalid }
        if version != MobileVersions.pairing && version != MobileVersions.tunnel {
            return .update(version > MobileVersions.tunnel ? .phone : .desktop)
        }
        guard let endpoint = object["endpoint"] as? String,
              let pin = object["pin"] as? String, isSecret(pin),
              let secret = object["secret"] as? String, isSecret(secret),
              let url = version == MobileVersions.tunnel ? publicOrigin(endpoint) : canonicalOrigin(endpoint)
        else { return .invalid }
        return .pair(PairingCode(endpoint: url, pin: pin, secret: secret))
    }

    static func publicOrigin(_ text: String) -> URL? {
        guard text.utf8.count <= 261,
              text.wholeMatch(of: /https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/) != nil
        else { return nil }
        return URL(string: text)
    }

    /// An HTTPS origin with an IP literal and an explicit port from 1024 to 65535, and nothing else.
    static func canonicalOrigin(_ text: String) -> URL? {
        guard let match = text.wholeMatch(
            of: /https:\/\/([0-9]{1,3}(?:\.[0-9]{1,3}){3}|\[[0-9a-f:]+\]):([1-9][0-9]{3,4})/
        ) else { return nil }
        let host = match.1
        if host.hasPrefix("[") {
            guard IPv6Address(String(host.dropFirst().dropLast())) != nil else { return nil }
        } else {
            for octet in host.split(separator: ".") {
                guard let value = UInt8(octet), String(value) == octet else { return nil }
            }
        }
        guard let port = Int(match.2), (1024...65535).contains(port) else { return nil }
        return URL(string: text)
    }

    private static func isSecret(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}

extension URL {
    /// The host without IPv6 brackets, as TLS challenges and `Host` comparisons report it.
    nonisolated var bareHost: String? {
        host(percentEncoded: false).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) }
    }

    /// The host as people read it in an address, with brackets around IPv6.
    nonisolated var displayHost: String {
        guard let host = bareHost else { return absoluteString }
        return host.contains(":") ? "[\(host)]" : host
    }
}
