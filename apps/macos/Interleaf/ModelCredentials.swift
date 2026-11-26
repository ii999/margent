import Foundation
import Security
import os

/// A model provider the service offers, as it reports them when it starts.
struct ModelProvider: Decodable, Sendable, Equatable, Identifiable {
    let id: String
    let name: String
}

/// The reader's model credentials, kept in the Keychain, and the providers whose notice
/// about content sent to them the reader agreed to.
///
/// A credential is a generic password whose account is the provider's ID. It never leaves
/// the shell except over the service's standard input, and the shell never logs it. The
/// agreed providers are a record of the reader's consent and contain nothing secret, so
/// they live in the user defaults.
enum ModelCredentials {
    static let didChange = Notification.Name("ModelCredentialsDidChange")

    nonisolated private static let service = "Interleaf model credential"
    private static let agreedKey = "agreedModelProviders"
    nonisolated private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")

    /// The providers the reader agreed to the notice for.
    static var agreed: Set<String> {
        Set(UserDefaults.standard.stringArray(forKey: agreedKey) ?? [])
    }

    /// The IDs of the providers that have a credential in the Keychain.
    static func providersWithCredential() -> Set<String> {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecReturnAttributes as String: true,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let items = result as? [[String: Any]] else {
            if status != errSecItemNotFound {
                logger.error("Listing the model credentials failed with status \(status, privacy: .public)")
            }
            return []
        }
        return Set(items.compactMap { $0[kSecAttrAccount as String] as? String })
    }

    /// The longest key the service takes, in UTF-16 code units.
    nonisolated static let maximumKeyLength = 4096

    /// What the service receives: the keys of the agreed providers and endpoints, the agreed
    /// providers and endpoints, and the endpoint definitions. The service refuses a line whose
    /// structure breaks its rules as a whole, so anything that would break one, which only an
    /// outside change of the user defaults or the Keychain can cause, is left out and logged.
    ///
    /// Reading a key can wait on the Keychain's access prompt, which macOS shows when the build's
    /// code signature differs from the one the reader allowed, so the keys are read away from the
    /// main actor and the windows keep responding while the prompt waits.
    static func handover() async -> (credentials: [String: String], agreed: Set<String>, endpoints: [ModelEndpoint]) {
        // The first stored endpoint with an ID owns it, even when it breaks another rule, as in
        // the service and in `ModelEndpoints.agreed()`.
        let stored = ModelEndpoints.snapshot()
        var seen = Set<String>()
        let endpoints = stored.endpoints.filter { endpoint in
            let first = seen.insert(endpoint.id).inserted
            let valid = first && endpoint.problems().isEmpty
            if !valid {
                logger.error("A stored model endpoint breaks the service's rules and is not used")
            }
            return valid
        }.prefix(ModelEndpoints.limit)
        let endpointIDs = Set(endpoints.map(\.id))
        let builtIn = agreed.filter { $0.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,49}/) != nil }
        let agreed = builtIn.union(stored.agreed.intersection(endpointIDs))
        var keyAccounts: [String: String] = [:]
        let accounts = providersWithCredential()
        for provider in agreed {
            // An endpoint whose key was replaced together with its origin keeps it in an item of
            // its own; every other key is stored under the provider's or endpoint's ID.
            let account = endpointIDs.contains(provider) ? stored.keyAccounts[provider] ?? provider : provider
            if accounts.contains(account) { keyAccounts[provider] = account }
        }
        let credentials = await keys(for: keyAccounts)
        return (credentials, agreed, Array(endpoints))
    }

    /// Reads the key stored under each account and returns it under the provider it belongs to,
    /// leaving out keys the service does not take.
    @concurrent
    nonisolated private static func keys(for accounts: [String: String]) async -> [String: String] {
        var credentials: [String: String] = [:]
        for (provider, account) in accounts {
            guard let key = key(for: account) else { continue }
            guard !key.isEmpty, key.utf16.count <= maximumKeyLength else {
                logger.error("A stored model credential is longer than the service takes and is not used")
                continue
            }
            credentials[provider] = key
        }
        return credentials
    }

    /// Stores a credential after the reader agreed to the provider's notice. The agreement is
    /// recorded first, so that a stored credential always has one.
    static func add(_ key: String, for provider: String) throws(CredentialError) {
        var agreed = agreed
        agreed.insert(provider)
        UserDefaults.standard.set(agreed.sorted(), forKey: agreedKey)
        try store(key, for: provider)
    }

    /// Stores a credential under `account`, replacing any earlier one in place, so that a
    /// replacement the Keychain refuses leaves the earlier credential as it was. The caller has
    /// recorded the reader's agreement.
    static func store(_ key: String, for account: String) throws(CredentialError) {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let value: [String: Any] = [
            kSecValueData as String: Data(key.utf8),
            kSecAttrLabel as String: "Interleaf: \(account)",
        ]
        var status = SecItemUpdate(item as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(item.merging(value) { _, new in new } as CFDictionary, nil)
        }
        guard status == errSecSuccess else {
            logger.error("Storing a model credential failed with status \(status, privacy: .public)")
            throw .keychain(status)
        }
        NotificationCenter.default.post(name: didChange, object: nil)
    }

    static func remove(for provider: String) throws(CredentialError) {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: provider,
        ]
        let status = SecItemDelete(item as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            logger.error("Removing a model credential failed with status \(status, privacy: .public)")
            throw .keychain(status)
        }
        NotificationCenter.default.post(name: didChange, object: nil)
    }

    nonisolated private static func key(for provider: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: provider,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecReturnData as String: true,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            logger.error("Reading a model credential failed with status \(status, privacy: .public)")
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
}

enum CredentialError: Error, LocalizedError {
    case keychain(OSStatus)
    case endpoints

    var errorDescription: String? {
        switch self {
        case .keychain(let status):
            let reason = SecCopyErrorMessageString(status, nil) as String? ?? String(status)
            return Localized.string("credentials.error.keychain", reason)
        case .endpoints:
            return Localized.string("credentials.error.endpoints")
        }
    }
}
