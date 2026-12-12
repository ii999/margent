import CryptoKit
import Foundation

/// A short, foreground-only DNS-SD browse. The rotating service label is a lookup hint.
/// A successful session over pinned TLS is still required before using any result.
@MainActor
final class DesktopDiscovery: NSObject, NetServiceBrowserDelegate, NetServiceDelegate {
    private let browser = NetServiceBrowser()
    private var resolving: [NetService] = []
    private let pin: String
    private var results: [URL] = []

    init(pin: String) { self.pin = pin }

    func find() async -> [URL] {
        browser.delegate = self
        browser.searchForServices(ofType: "_margent._tcp.", inDomain: "local.")
        defer {
            browser.stop()
            for service in resolving { service.stop() }
        }
        for _ in 0..<16 {
            if !results.isEmpty || Task.isCancelled { break }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return results
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        let parts = service.name.split(separator: "-")
        guard parts.count == 3, parts[0].lowercased() == "margent", parts[1].count == 16 else { return }
        let hint = SHA256.hash(data: Data((String(parts[1]) + pin).utf8)).prefix(8)
            .map { String(format: "%02x", $0) }.joined()
        guard parts[2] == hint else { return }
        resolving.append(service)
        service.delegate = self
        service.resolve(withTimeout: 1.5)
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        for data in sender.addresses ?? [] {
            let url: URL? = data.withUnsafeBytes { bytes in
                guard bytes.count >= MemoryLayout<sockaddr>.size, let base = bytes.baseAddress else { return nil }
                let socket = base.assumingMemoryBound(to: sockaddr.self)
                var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                guard getnameinfo(socket, socklen_t(bytes.count), &host, socklen_t(host.count),
                                  nil, 0, NI_NUMERICHOST) == 0 else { return nil }
                let ip = String(decoding: host.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
                guard ip.firstMatch(of: /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/) != nil
                else { return nil }
                let address = ip.contains(":") ? "[\(ip)]" : ip
                return PairingCode.canonicalOrigin("https://\(address):\(sender.port)")
            }
            if let url, !results.contains(url) { results.append(url) }
        }
        results.sort { ($0.bareHost?.contains(":") == false) && ($1.bareHost?.contains(":") == true) }
    }
}
