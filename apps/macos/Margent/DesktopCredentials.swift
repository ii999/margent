import Foundation
import Observation
import Security
import os

/// A model provider the service offers, as it reports them when it starts.
struct ModelProvider: Decodable, Sendable, Equatable, Identifiable {
    let id: String
    let name: String
    let subscription: Bool?
}

/// Model settings and mobile hosting share one unlock and serialize changes to the same file.
/// The service receives the pairing identity separately from agreed provider credentials.
@Observable
final class DesktopCredentials {
    static let shared = DesktopCredentials(
        folder: DataFolder.url, keychain: SystemCredentialKeychain(folder: DataFolder.url)
    )
    static let didChange = Notification.Name("DesktopCredentialsDidChange")
    private static let agreedKey = "agreedModelProviders"
    private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")

    /// The longest key the service takes, in UTF-16 code units.
    static let maximumKeyLength = 4096
    private static let maximumAccountLength = 256 * 1024

    private struct AccountVersion: Decodable {
        let margentId: UUID
    }

    private let folder: URL
    private let keychain: any CredentialKeychain
    private var vault: CredentialVault?
    private var operation: Task<Void, Never>?
    private(set) var error: CredentialError?

    init(folder: URL, keychain: any CredentialKeychain) {
        self.folder = folder
        self.keychain = keychain
    }

    var ready: Bool { vault != nil }
    var busy: Bool { operation != nil }
    var accounts: Set<String> { vault?.accounts ?? [] }
    var hasSubscription: Bool { accounts.contains { $0.hasPrefix("plan-") } }
    var migrationPending: Bool { vault?.migrationPending == true }

    static var agreed: Set<String> {
        Set(UserDefaults.standard.stringArray(forKey: agreedKey) ?? [])
    }

    /// Service restarts share the first unlock, including a refusal. Only the reader can retry.
    func unlock() async {
        if !busy && vault == nil && error == nil {
            startUnlock()
        }
        while let operation { await operation.value }
    }

    private func startUnlock(pairingOnly: Bool = false) {
        operation = Task {
            defer { operation = nil }
            do throws(CredentialError) {
                if let current = vault {
                    vault = try await current.retryMigration(pairingOnly: pairingOnly)
                } else {
                    vault = try await Self.open(folder: folder, keychain: keychain)
                }
                if !pairingOnly { await ModelEndpoints.removeReplacedKeys(using: self) }
                error = nil
            } catch {
                Self.logger.error("The desktop credentials could not be opened")
                self.error = error
            }
        }
    }

    @concurrent
    private static func open(
        folder: URL, keychain: any CredentialKeychain
    ) async throws(CredentialError) -> CredentialVault {
        try CredentialVault(folder: folder, keychain: keychain)
    }

    func retry() {
        guard !busy, error != nil || migrationPending else { return }
        error = nil
        startUnlock()
        NotificationCenter.default.post(name: Self.didChange, object: nil)
    }

    /// Only an explicit attempt to enable or retry mobile hosting may repeat a refused unlock.
    func retryPairingIfNeeded() async {
        if error != nil {
            retry()
            await unlock()
        } else if !busy, vault?.pairingNeedsAccess == true {
            startUnlock(pairingOnly: true)
            await unlock()
        }
    }

    func mobileIdentity() async throws -> MobileTLSIdentity {
        await unlock()
        guard let current = vault else { throw error ?? .storage }
        if let pem = try current.pairingKey() {
            return try await MobileTLSIdentity.issue(using: pem)
        }

        // The first request can race startup or another service process. Publish the
        // identity only after its encrypted copy has been verified.
        var failure: CredentialError?
        let creation = Task {
            defer { operation = nil }
            do throws(CredentialError) {
                vault = try await current.creatingPairingKey()
            } catch {
                failure = error
                // An empty vault acquires its master on first write. Remember a refusal
                // across service restarts just as we do when opening an existing file.
                if case .keychain = error {
                    vault = nil
                    self.error = error
                }
                Self.logger.error("The desktop pairing key could not be saved")
            }
        }
        operation = creation
        await creation.value
        if let failure { throw failure }
        guard let pem = try vault?.pairingKey() else { throw CredentialError.storage }
        return try await MobileTLSIdentity.issue(using: pem)
    }

    /// Serialize the entire endpoint revision with its key change. Handovers wait for both.
    func edit(_ change: @escaping () async -> Void) {
        guard ready, !busy else { return }
        operation = Task {
            await change()
            operation = nil
            NotificationCenter.default.post(name: Self.didChange, object: nil)
        }
    }

    func handover() async -> (credentials: [String: String], agreed: Set<String>, endpoints: [ModelEndpoint]) {
        await unlock()
        // Read the complete revision after the unlock, with no suspension between the endpoint
        // snapshot and the key lookup. A changed origin must never inherit a replacement key.
        let stored = ModelEndpoints.snapshot()
        var seen = Set<String>()
        let endpoints = stored.endpoints.filter { endpoint in
            let first = seen.insert(endpoint.id).inserted
            let valid = first && endpoint.problems().isEmpty
            if !valid {
                Self.logger.error("A stored model endpoint breaks the service's rules and is not used")
            }
            return valid
        }.prefix(ModelEndpoints.limit)
        let endpointIDs = Set(endpoints.map(\.id))
        let builtIn = Self.agreed.filter {
            $0.wholeMatch(of: /[a-z0-9][a-z0-9-]{0,49}/) != nil && !ModelEndpoint.isValidID($0)
        }
        let agreed = builtIn.union(stored.agreed.intersection(endpointIDs))
        var credentials: [String: String] = [:]
        do {
            let keys = try vault?.keys() ?? [:]
            for provider in agreed {
                let account = stored.keyAccounts[provider] ?? provider
                guard let key = keys[account] else { continue }
                let limit = provider.hasPrefix("plan-") ? Self.maximumAccountLength : Self.maximumKeyLength
                guard !key.isEmpty, key.utf16.count <= limit else {
                    Self.logger.error("A model key has an invalid length and is not used")
                    continue
                }
                credentials[provider] = key
            }
        } catch {
            Self.logger.error("The encrypted model credentials could not be read")
            vault = nil
            self.error = error
        }
        return (credentials, agreed, Array(endpoints))
    }

    func add(_ key: String, for provider: String) async throws(CredentialError) {
        var agreed = Self.agreed
        agreed.insert(provider)
        UserDefaults.standard.set(agreed.sorted(), forKey: Self.agreedKey)
        try await store(key, for: provider)
    }

    /// A refresh can finish after logout or a new sign-in. Compare the original revision
    /// while holding the same write slot as provider edits and mobile key creation.
    func saveSubscription(_ text: String, for provider: String, replacing revision: UUID? = nil) async throws {
        guard provider.hasPrefix("plan-"), text.utf16.count <= Self.maximumAccountLength,
              (try? JSONDecoder().decode(AccountVersion.self, from: Data(text.utf8))) != nil
        else { throw CredentialError.storage }
        await unlock()
        guard ready else { throw error ?? .storage }
        if let revision {
            guard let previous = try vault?.keys()[provider],
                  try JSONDecoder().decode(AccountVersion.self, from: Data(previous.utf8)).margentId == revision
            else { throw CredentialError.storage }
        }
        var failure: CredentialError?
        let write = Task {
            defer { operation = nil }
            do throws(CredentialError) {
                if revision == nil {
                    try await add(text, for: provider)
                } else {
                    try await store(text, for: provider)
                }
            } catch { failure = error }
        }
        operation = write
        await write.value
        if let failure { throw failure }
        if revision == nil { NotificationCenter.default.post(name: Self.didChange, object: nil) }
    }

    func store(_ key: String?, for account: String) async throws(CredentialError) {
        guard let current = vault else { throw error ?? .storage }
        vault = try await current.updating(key, for: account)
    }
}

nonisolated enum CredentialError: Error, LocalizedError {
    case keychain(OSStatus)
    case storage
    case endpoints

    var errorDescription: String? {
        switch self {
        case .keychain(let status):
            let reason = SecCopyErrorMessageString(status, nil) as String? ?? String(status)
            return Localized.string("credentials.error.keychain", reason)
        case .storage:
            return Localized.string("credentials.error.storage")
        case .endpoints:
            return Localized.string("credentials.error.endpoints")
        }
    }
}
