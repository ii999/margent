import Foundation
import Security

/// Only returned by an authenticated session. Older desktops omit this object.
nonisolated struct DesktopRoutes: Codable, Equatable, Sendable {
    let name: String
    let automatic: Bool
    let local: String?
    let domain: String?
}

/// A desktop this phone has paired with. The pin of the desktop's TLS public key identifies it;
/// the endpoint can change when the desktop moves to another address.
nonisolated struct PairedDesktop: Codable, Equatable, Identifiable, Sendable {
    let pin: String
    var endpoint: URL
    var name: String
    var deviceID: String
    var credential: String
    var routes: DesktopRoutes?
    var customName: Bool?

    /// Old clients kept the first address in a generated label even after a successful rescan.
    /// Recognize the two persisted formats without touching an explicitly renamed desktop.
    var usesGeneratedName: Bool {
        if let customName { return !customName }
        let host = name.wholeMatch(of: /Computer at (\S+)/)?.1 ?? name.wholeMatch(of: /位于 (\S+) 的电脑/)?.1
        guard let host else { return false }
        return PairingCode.canonicalOrigin("https://\(host):1024") != nil
            || PairingCode.publicOrigin("https://\(host)") != nil
    }

    var local: URL? {
        routes?.local.flatMap(PairingCode.canonicalOrigin) ?? (endpoint.port == nil ? nil : endpoint)
    }
    var domain: URL? {
        routes?.domain.flatMap(PairingCode.publicOrigin) ?? (endpoint.port == nil ? endpoint : nil)
    }

    enum Route: Equatable, Sendable {
        case saved(URL)
        case discovery
    }

    /// Domain-only installations avoid browsing unless their known address stops working.
    var connectionPlan: [Route] {
        if let local {
            return [.saved(local), .discovery] + (domain.map { [.saved($0)] } ?? [])
        }
        if let domain {
            return routes?.automatic == true ? [.discovery, .saved(domain)] : [.saved(domain), .discovery]
        }
        return [.discovery]
    }

    func recognizes(_ origin: URL) -> Bool {
        origin == endpoint || origin == local || origin == domain
    }

    var id: String { pin }
}

/// The paired desktops, each one Keychain item on this device only. The credential never
/// leaves the native shell: the web view receives neither it nor the endpoint.
nonisolated enum PairedDesktops {
    private static let service = "app.margent.paired-desktop"

    static func all() throws -> [PairedDesktop] {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnData as String: true,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [Data] else { throw KeychainError(status) }
        return items.compactMap { try? JSONDecoder().decode(PairedDesktop.self, from: $0) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    static func save(_ desktop: PairedDesktop) throws {
        let data = try JSONEncoder().encode(desktop)
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: desktop.pin,
        ]
        let update = SecItemUpdate(item as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw KeychainError(update) }
        let add = item.merging([
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { _, new in new }
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError(status) }
    }

    static func remove(pin: String) throws {
        Task { await ReadingCache.forget(pin: pin) }
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: pin,
        ]
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status) }
        ReaderPlace.forget(pin: pin)
    }
}

nonisolated struct KeychainError: Error {
    let status: OSStatus
    init(_ status: OSStatus) { self.status = status }
}

/// Which desktop was open last and the route the reader was on there, so a relaunch returns to
/// the same document. The route holds an opaque source ID and no library content.
nonisolated enum ReaderPlace {
    private static let lastDesktopKey = "lastDesktop"

    static var lastDesktop: String? {
        get { UserDefaults.standard.string(forKey: lastDesktopKey) }
        set { UserDefaults.standard.set(newValue, forKey: lastDesktopKey) }
    }

    static func route(pin: String) -> String? {
        UserDefaults.standard.string(forKey: "route." + pin)
    }

    static func setRoute(_ route: String?, pin: String) {
        UserDefaults.standard.set(route, forKey: "route." + pin)
    }

    static func forget(pin: String) {
        setRoute(nil, pin: pin)
        if lastDesktop == pin { lastDesktop = nil }
    }
}
