import Foundation
import os

/// A model endpoint that speaks the OpenAI Chat Completions API, which the reader adds in the
/// Model Providers window: a gateway, a self-hosted server, or a model running on this computer.
///
/// The shell owns endpoint definitions because the base URL decides where the reader's key and
/// text are sent; nothing the web core or the service's HTTP interface receives can change one.
/// The definition holds nothing secret and lives in the user defaults; the endpoint's key is a
/// model credential in the Keychain under the endpoint's ID.
struct ModelEndpoint: Codable, Equatable, Identifiable, Sendable {
    /// `endpoint-` and 12 lowercase hexadecimal digits, made when the endpoint is added.
    let id: String
    var name: String
    /// The address that `/chat/completions` follows, such as `https://api.example.com/v1`.
    var baseUrl: String
    /// At least one; the first is the endpoint's default model.
    var models: [Model]

    struct Model: Codable, Equatable, Sendable {
        var id: String
        /// In tokens.
        var contextWindow: Int
        /// The most tokens a response may have.
        var maxTokens: Int
    }

    static let defaultContextWindow = 128_000
    static let defaultMaxTokens = 8192

    static func newID() -> String {
        let digits = (0..<12).map { _ in String(Int.random(in: 0..<16), radix: 16) }
        return "endpoint-" + digits.joined()
    }

    /// The scheme, host, and port of the base URL, to which the reader's agreement applies.
    var origin: String? {
        guard let components = URLComponents(string: baseUrl), let scheme = components.scheme,
              let host = components.host
        else { return nil }
        return "\(scheme.lowercased())://\(host.lowercased())" + (components.port.map { ":\($0)" } ?? "")
    }

    /// The host of the base URL, which the notice and the window name.
    var host: String {
        URLComponents(string: baseUrl)?.host ?? baseUrl
    }

    /// Whether requests travel unencrypted to another computer: `http` to a host that is not
    /// a loopback address.
    var isUnencryptedRemote: Bool {
        guard let components = URLComponents(string: baseUrl),
              components.scheme?.lowercased() == "http", let host = components.host?.lowercased()
        else { return false }
        let loopback = host == "localhost" || host.hasSuffix(".localhost") || host == "::1"
            || host == "[::1]" || Self.ipv4Octets(host)?.first == 127
        return !loopback
    }

    /// The four octets of a dotted-decimal IPv4 address, or nil for any other host.
    static func ipv4Octets(_ host: String) -> [Int]? {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count == 4 else { return nil }
        let octets = labels.compactMap { label -> Int? in
            // A leading zero makes a URL parser read the number as octal.
            guard !label.isEmpty, label.count <= 3, label == "0" || !label.hasPrefix("0"),
                  label.allSatisfy(\.isASCIIDigit)
            else { return nil }
            return Int(label).flatMap { (0...255).contains($0) ? $0 : nil }
        }
        return octets.count == 4 ? octets : nil
    }

    /// The rules the service applies to the endpoints of the credentials line, or stricter
    /// ones. The service leaves out an endpoint that breaks them, so the window saves only
    /// endpoints that pass. Lengths count UTF-16 code units, as the service does.
    enum Problem: Error, Equatable {
        case id, name, baseUrl, models
    }

    /// Whether `id` has the form that `newID` makes.
    static func isValidID(_ id: String) -> Bool {
        id.wholeMatch(of: /endpoint-[0-9a-f]{12}/) != nil
    }

    func problems() -> Set<Problem> {
        var problems = Set<Problem>()
        if !Self.isValidID(id) {
            problems.insert(.id)
        }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || name.utf16.count > 100 || name.contains(where: \.isControlCharacter) {
            problems.insert(.name)
        }
        if !Self.isValidBaseUrl(baseUrl) {
            problems.insert(.baseUrl)
        }
        let ids = models.map(\.id)
        if models.isEmpty || models.count > 50 || Set(ids).count != ids.count
            || models.contains(where: { !$0.isValid })
        {
            problems.insert(.models)
        }
        return problems
    }

    /// An http or https address with a host, no user information, query, or fragment, and a
    /// port and host that the service's URL parser accepts too: a port from 1 to 65535, a host
    /// without percent-encoding, a valid IPv6 address when the host has a colon, and a host that
    /// ends in a number only when it is a dotted-decimal IPv4 address without leading zeros.
    private static func isValidBaseUrl(_ value: String) -> Bool {
        guard value.utf16.count <= 2048, !value.contains(where: { "?#@".contains($0) }),
              let components = URLComponents(string: value),
              let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = components.host?.lowercased(), !host.isEmpty
        else { return false }
        // The authority as written: Foundation reports the host with percent-encoding removed.
        let afterScheme = value.range(of: "//").map { value[$0.upperBound...] } ?? Substring(value)
        if afterScheme.prefix(while: { $0 != "/" }).contains("%") { return false }
        if let port = components.port, !(1...65535).contains(port) { return false }
        if host.contains(":") {
            var address = in6_addr()
            let literal = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            return literal.withCString { inet_pton(AF_INET6, $0, &address) == 1 }
        }
        // A URL parser reads a host whose last label is a number, decimal or hexadecimal, as an
        // IPv4 address and refuses it when it is not one.
        let last = host.split(separator: ".").last.map(String.init) ?? host
        let hexadecimal = last.hasPrefix("0x") && last.dropFirst(2).allSatisfy(\.isHexDigit)
        if (last.allSatisfy(\.isASCIIDigit) || hexadecimal) && ipv4Octets(host) == nil {
            return false
        }
        return components.user == nil && components.password == nil && components.query == nil
            && components.fragment == nil
    }
}

private extension ModelEndpoint.Model {
    var isValid: Bool {
        !id.isEmpty && id.utf16.count <= 200 && !id.contains(where: \.isControlCharacter)
            && (1024...10_000_000).contains(contextWindow) && (1...contextWindow).contains(maxTokens)
    }
}

private extension Character {
    var isControlCharacter: Bool {
        unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F }
    }

    var isASCIIDigit: Bool {
        isASCII && isNumber
    }
}

/// The endpoints the reader added, the origin of each endpoint's base URL that the reader agreed
/// to, the Keychain account of each endpoint's key, and the accounts of replaced keys.
///
/// They are one value in the user defaults, so that a save that the system interrupts leaves
/// either the earlier or the new revision of an endpoint, and never a key paired with an origin
/// it was not entered for. Only a key that a saved revision lists as replaced is ever removed from
/// the Keychain apart from removing its endpoint, so a key that another running copy of the app
/// has just stored is never taken for an unused one.
enum ModelEndpoints {
    /// The most endpoints the service takes.
    static let limit = 50
    /// How long a replaced key stays in the Keychain: long enough for the system to have written
    /// the revision that replaced it to disk, so that no surviving revision can still name it.
    static let retirementDelay: TimeInterval = 10 * 60
    private static let settingsKey = "modelEndpointSettings"
    /// Where the definitions, agreements, and key accounts were stored before they became one
    /// value; `load` reads them while the value is missing, and `write` removes them.
    private static let earlierKeys = (
        endpoints: "modelEndpoints", agreements: "agreedEndpointOrigins", keyAccounts: "modelEndpointKeyAccounts"
    )
    private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")

    private struct Settings: Codable {
        var endpoints: [ModelEndpoint] = []
        /// The agreed origin, by endpoint ID.
        var agreements: [String: String] = [:]
        /// The Keychain account of the key, by endpoint ID, for endpoints whose key was replaced
        /// together with their origin; any other endpoint's key is stored under its ID.
        var keyAccounts: [String: String] = [:]
        /// The accounts of keys that were replaced together with their origin, which no endpoint
        /// of this revision uses, and when they were replaced.
        var replaced: [ReplacedKey]?

        func keyAccount(for id: String) -> String {
            keyAccounts[id] ?? id
        }
    }

    private struct ReplacedKey: Codable {
        let account: String
        let at: Date
    }

    static func all() -> [ModelEndpoint] {
        (try? load())?.endpoints ?? []
    }

    /// The endpoints whose current origin the reader agreed to. Only the first stored endpoint
    /// with an ID counts, because it is the one whose definition the service receives.
    static func agreed() -> Set<String> {
        (try? load()).map(agreed(in:)) ?? []
    }

    private static func agreed(in settings: Settings) -> Set<String> {
        var seen = Set<String>()
        return Set(settings.endpoints.filter { endpoint in
            seen.insert(endpoint.id).inserted
                && endpoint.origin != nil && settings.agreements[endpoint.id] == endpoint.origin
        }.map(\.id))
    }

    /// Whether storing `endpoint` needs the reader's agreement: it is new, or its origin differs
    /// from the one the reader agreed to.
    static func needsAgreement(_ endpoint: ModelEndpoint) -> Bool {
        let agreed = (try? load())?.agreements[endpoint.id]
        return agreed == nil || agreed != endpoint.origin
    }

    /// The Keychain account that holds the key of the endpoint with `id`.
    static func keyAccount(for id: String) -> String {
        (try? load())?.keyAccount(for: id) ?? id
    }

    /// The stored endpoints, the agreed ones among them, and the Keychain account of each
    /// endpoint's key, read together so that the three belong to the same revision.
    static func snapshot() -> (endpoints: [ModelEndpoint], agreed: Set<String>, keyAccounts: [String: String]) {
        guard let settings = try? load() else { return ([], [], [:]) }
        return (
            settings.endpoints,
            agreed(in: settings),
            Dictionary(settings.endpoints.map { ($0.id, settings.keyAccount(for: $0.id)) }) { first, _ in first }
        )
    }

    /// Stores the endpoint and, when given, its key. A changed origin without agreement removes
    /// the earlier agreement, and the key is not used until the reader agrees.
    ///
    /// A key given together with a changed origin is stored in a new Keychain item before the
    /// endpoint's revision, which names that item and lists the earlier one as replaced, is
    /// written. A refused key changes nothing, and an interrupted save leaves the earlier revision
    /// with its key. A key for an unchanged origin replaces the stored one in place after the
    /// revision is written, so that a stored key always has its agreement.
    static func save(_ endpoint: ModelEndpoint, key: String?, agreeing: Bool) throws(CredentialError) {
        var settings = try load()
        let previous = settings.endpoints.first { $0.id == endpoint.id }
        let previousAccount = settings.keyAccount(for: endpoint.id)
        var account = previousAccount
        if let key, let previous, previous.origin != endpoint.origin {
            account = "\(endpoint.id).\(UUID().uuidString.lowercased())"
            try ModelCredentials.store(key, for: account)
            settings.replaced = (settings.replaced ?? []) + [ReplacedKey(account: previousAccount, at: Date())]
        }

        var stored = endpoint
        stored.name = endpoint.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let index = settings.endpoints.firstIndex(where: { $0.id == endpoint.id }) {
            settings.endpoints[index] = stored
        } else {
            settings.endpoints.append(stored)
        }
        settings.keyAccounts[endpoint.id] = account == endpoint.id ? nil : account
        if agreeing, let origin = endpoint.origin {
            settings.agreements[endpoint.id] = origin
        } else if settings.agreements[endpoint.id] != endpoint.origin {
            settings.agreements[endpoint.id] = nil
        }
        try write(settings)

        if let key, account == previousAccount {
            try ModelCredentials.store(key, for: account)
        } else {
            NotificationCenter.default.post(name: ModelCredentials.didChange, object: nil)
        }
    }

    /// Removes the endpoint with its key, and the keys it replaced earlier once their delay has
    /// passed; the others are removed by a later launch.
    static func remove(_ endpoint: ModelEndpoint) throws(CredentialError) {
        var settings = try load()
        try ModelCredentials.remove(for: settings.keyAccount(for: endpoint.id))
        settings.endpoints.removeAll { $0.id == endpoint.id }
        settings.agreements[endpoint.id] = nil
        settings.keyAccounts[endpoint.id] = nil
        try write(settings)
        removeReplacedKeys()
        NotificationCenter.default.post(name: ModelCredentials.didChange, object: nil)
    }

    /// Removes the Keychain items of keys that the saved revision lists as replaced at least
    /// `retirementDelay` ago, and keeps the others listed, together with those whose removal the
    /// Keychain refused. Called at launch, before the service receives any key.
    static func removeReplacedKeys() {
        guard var settings = try? load(), let replaced = settings.replaced, !replaced.isEmpty else { return }
        let used = Set(settings.endpoints.map { settings.keyAccount(for: $0.id) })
        let now = Date()
        var kept: [ReplacedKey] = []
        // Only an endpoint's key is ever listed; any other account in the list, which only an outside
        // change of the user defaults can put there, is dropped without touching its item.
        for key in replaced
        where !used.contains(key.account)
            && key.account.wholeMatch(of: /endpoint-[0-9a-f]{12}(\.[0-9a-f-]{36})?/) != nil {
            if now.timeIntervalSince(key.at) < retirementDelay {
                kept.append(key)
                continue
            }
            do {
                try ModelCredentials.remove(for: key.account)
            } catch {
                kept.append(key)
            }
        }
        guard kept.count != replaced.count else { return }
        settings.replaced = kept.isEmpty ? nil : kept
        try? write(settings)
    }

    private static func load() throws(CredentialError) -> Settings {
        let defaults = UserDefaults.standard
        do {
            if let data = defaults.data(forKey: settingsKey) {
                var settings = withValidIDs(try JSONDecoder().decode(Settings.self, from: data))
                // An endpoint's key account is its ID, or its ID with a suffix; any other account,
                // which only an outside change of the user defaults can store, could name another
                // provider's key. Such an endpoint gets an account without a key instead.
                for (id, account) in settings.keyAccounts where !ownsAccount(id, account) {
                    logger.error("A stored endpoint names a key account that is not its own; its key is not used")
                    settings.keyAccounts[id] = "\(id).unbound"
                }
                return settings
            }
            var settings = Settings()
            if let data = defaults.data(forKey: earlierKeys.endpoints) {
                settings.endpoints = try JSONDecoder().decode([ModelEndpoint].self, from: data)
            }
            settings.agreements = defaults.dictionary(forKey: earlierKeys.agreements) as? [String: String] ?? [:]
            // The earlier values were written one at a time, so an interrupted replacement of a key
            // together with its origin can have left the new key's account beside the earlier
            // definition. Such an endpoint gets an account without a key, and both items stay in the
            // Keychain, so that the reader enters the key again for the origin the window shows.
            let earlierAccounts = defaults.dictionary(forKey: earlierKeys.keyAccounts) as? [String: String] ?? [:]
            for id in earlierAccounts.keys {
                settings.keyAccounts[id] = "\(id).unbound"
            }
            return withValidIDs(settings)
        } catch {
            logger.error("The stored model endpoints could not be read: \(error.localizedDescription, privacy: .public)")
            throw .endpoints
        }
    }

    /// The settings without the endpoints, agreements, and key accounts whose endpoint ID is not
    /// one that `ModelEndpoint.newID` makes. Only an outside change of the user defaults can store
    /// such an ID, and an endpoint's key account derives from it, so an ID such as a built-in
    /// provider's would let removing the endpoint remove that provider's key. Dropping the entry
    /// removes it with the next save and touches no Keychain item.
    private static func withValidIDs(_ settings: Settings) -> Settings {
        var valid = settings
        valid.endpoints.removeAll { !ModelEndpoint.isValidID($0.id) }
        valid.agreements = settings.agreements.filter { ModelEndpoint.isValidID($0.key) }
        valid.keyAccounts = settings.keyAccounts.filter { ModelEndpoint.isValidID($0.key) }
        if valid.endpoints.count != settings.endpoints.count || valid.agreements.count != settings.agreements.count
            || valid.keyAccounts.count != settings.keyAccounts.count {
            logger.error("Stored model endpoints with an invalid ID are ignored")
        }
        return valid
    }

    /// Whether `account` is one the endpoint `id` can own: its ID, a replacement item named after
    /// it, or the account without a key that earlier storage leads to.
    private static func ownsAccount(_ id: String, _ account: String) -> Bool {
        guard account.hasPrefix(id) else { return false }
        let suffix = account.dropFirst(id.count)
        return suffix.isEmpty || suffix == ".unbound"
            || suffix.wholeMatch(of: /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) != nil
    }

    private static func write(_ settings: Settings) throws(CredentialError) {
        do {
            UserDefaults.standard.set(try JSONEncoder().encode(settings), forKey: settingsKey)
            for key in [earlierKeys.endpoints, earlierKeys.agreements, earlierKeys.keyAccounts] {
                UserDefaults.standard.removeObject(forKey: key)
            }
        } catch {
            logger.error("The model endpoints could not be stored: \(error.localizedDescription, privacy: .public)")
            throw .endpoints
        }
    }
}
