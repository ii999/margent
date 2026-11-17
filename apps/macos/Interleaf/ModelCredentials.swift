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

    private static let service = "Interleaf model credential"
    private static let agreedKey = "agreedModelProviders"
    private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")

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

    /// What the service receives: the keys of the agreed providers and endpoints, the agreed
    /// providers and endpoints, and the endpoint definitions. An endpoint that breaks one of the
    /// service's rules, which only an outside change of the user defaults can cause, is left
    /// out, because the service refuses a line with an invalid endpoint as a whole.
    static func handover() -> (credentials: [String: String], agreed: Set<String>, endpoints: [ModelEndpoint]) {
        let endpoints = ModelEndpoints.all().filter { endpoint in
            let valid = endpoint.problems().isEmpty
            if !valid {
                logger.error("A stored model endpoint breaks the service's rules and is not used")
            }
            return valid
        }
        let endpointIDs = Set(endpoints.map(\.id))
        let agreed = agreed.union(ModelEndpoints.agreed().intersection(endpointIDs))
        var credentials: [String: String] = [:]
        for provider in providersWithCredential().intersection(agreed) {
            if let key = key(for: provider) {
                credentials[provider] = key
            }
        }
        return (credentials, agreed, endpoints)
    }

    /// Stores a credential after the reader agreed to the provider's notice. The agreement is
    /// recorded first, so that a stored credential always has one.
    static func add(_ key: String, for provider: String) throws(CredentialError) {
        var agreed = agreed
        agreed.insert(provider)
        UserDefaults.standard.set(agreed.sorted(), forKey: agreedKey)
        try store(key, for: provider)
    }

    /// Stores a credential under `account`, replacing any earlier one. The caller has recorded
    /// the reader's agreement.
    static func store(_ key: String, for account: String) throws(CredentialError) {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(item as CFDictionary)
        var attributes = item
        attributes[kSecValueData as String] = Data(key.utf8)
        attributes[kSecAttrLabel as String] = "Interleaf: \(account)"
        let status = SecItemAdd(attributes as CFDictionary, nil)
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

    private static func key(for provider: String) -> String? {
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
