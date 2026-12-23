import CryptoKit
import Foundation
import Security
import os

/// The shell opens one vault per installation while it holds the app lock. Keep the unlock
/// key and account index in memory. The pairing identity has no provider account.
nonisolated struct CredentialVault: Sendable {
    private enum Pairing: Codable, Equatable {
        case unused
        case pending
        case saved(pem: String, cleanup: Bool)
    }

    private struct Contents: Codable, Equatable {
        var keys: [String: String] = [:]
        /// An account with a saved key needs only cleanup. Never import its old value again.
        var legacy: Set<String> = []
        /// A model-only vault written before pairing migration has no such field.
        var pairing: Pairing?

        var empty: Bool { keys.isEmpty && legacy.isEmpty && pairing == .unused }
    }

    private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")
    // Existing encrypted files bind this identifier as authenticated data.
    private static let format = Data("Margent model credentials v1".utf8)
    private let file: URL
    private let keychain: any CredentialKeychain
    private var master: SymmetricKey?
    private var hasFile = false
    private(set) var accounts: Set<String> = []
    private(set) var pairingNeedsAccess = false
    private(set) var migrationPending = false

    init(folder: URL, keychain: any CredentialKeychain) throws(CredentialError) {
        self.keychain = keychain
        file = folder.appending(path: "Credentials/model-keys")
        var contents: Contents
        if let data = try readFile() {
            hasFile = true
            let key = try keychain.masterKey(create: false)
            master = key
            contents = try decrypt(data, using: key)
        } else {
            contents = Contents(legacy: try keychain.legacyAccounts())
        }
        try finishMigration(&contents)
    }

    func keys() throws(CredentialError) -> [String: String] {
        try read().keys
    }

    /// Only a confirmed absence permits generating a new identity. A denied read must
    /// preserve the public-key fingerprint that paired phones already trust.
    func pairingKey() throws(CredentialError) -> String? {
        switch try read().pairing {
        case .saved(let pem, _): return pem
        case .unused: return nil
        case .pending, nil: throw .storage
        }
    }

    @concurrent
    func creatingPairingKey() async throws(CredentialError) -> Self {
        var contents = try read()
        guard contents.pairing == .unused else { throw .storage }
        contents.pairing = .saved(pem: P256.Signing.PrivateKey().pemRepresentation, cleanup: false)
        var updated = self
        try updated.commitVerified(contents)
        return updated
    }

    @concurrent
    func retryMigration(pairingOnly: Bool) async throws(CredentialError) -> Self {
        var updated = self
        var contents = try read()
        try updated.finishMigration(&contents, pairingOnly: pairingOnly)
        return updated
    }

    private mutating func finishMigration(
        _ contents: inout Contents, pairingOnly: Bool = false
    ) throws(CredentialError) {
        let original = contents
        var cleanup = [LegacyCredential]()
        for account in contents.legacy.sorted() where !pairingOnly {
            if contents.keys[account] == nil {
                do {
                    contents.keys[account] = try keychain.legacyKey(.model(account))
                } catch .keychain(errSecItemNotFound) {
                    contents.legacy.remove(account)
                    continue
                } catch {
                    Self.logger.error("A previous model key could not be read and remains in the Keychain")
                    continue
                }
            }
            cleanup.append(.model(account))
        }
        if contents.pairing == nil || contents.pairing == .pending {
            do {
                let pem = try keychain.legacyKey(.pairing)
                _ = try P256.Signing.PrivateKey(pemRepresentation: pem)
                contents.pairing = .saved(pem: pem, cleanup: true)
            } catch CredentialError.keychain(errSecItemNotFound) {
                contents.pairing = .unused
            } catch {
                contents.pairing = .pending
                Self.logger.error("The desktop pairing key could not be imported and remains in the Keychain")
            }
        }
        if case .saved(_, true) = contents.pairing { cleanup.append(.pairing) }
        if contents.empty {
            if hasFile { try removeFile() }
        } else if !cleanup.isEmpty {
            try commitVerified(contents)
            let verified = contents
            for item in cleanup {
                do {
                    try keychain.removeLegacy(item)
                    switch item {
                    case .model(let account): contents.legacy.remove(account)
                    case .pairing:
                        if case .saved(let pem, _) = contents.pairing {
                            contents.pairing = .saved(pem: pem, cleanup: false)
                        }
                    }
                } catch {
                    Self.logger.error("A migrated credential could not be removed from the Keychain")
                }
            }
            if contents != verified { try save(contents) }
        } else if !hasFile || contents != original {
            try save(contents)
        }
        index(contents)
    }

    private mutating func index(_ contents: Contents) {
        accounts = Set(contents.keys.keys)
        pairingNeedsAccess = contents.pairing == .pending
        migrationPending = pairingNeedsAccess || !contents.legacy.isEmpty
        if case .saved(_, true) = contents.pairing { migrationPending = true }
    }

    /// Both first use and removal of a previous Keychain item can prompt for access.
    @concurrent
    func updating(_ value: String?, for account: String) async throws(CredentialError) -> Self {
        var updated = self
        try updated.set(value, for: account)
        return updated
    }

    private mutating func set(_ value: String?, for account: String) throws(CredentialError) {
        var contents = try read()
        if value == nil {
            // Remove a leftover copy first, so an interrupted edit cannot reimport a deleted key.
            if contents.legacy.remove(account) != nil {
                try keychain.removeLegacy(.model(account))
            } else if contents.keys[account] == nil {
                return
            }
        }
        contents.keys[account] = value
        if contents.empty {
            // An empty installation needs no unlock at launch. Retain the key for this session.
            try removeFile()
        } else {
            try save(contents)
        }
        index(contents)
    }

    private mutating func removeFile() throws(CredentialError) {
        do { try FileManager.default.removeItem(at: file) } catch { throw .storage }
        hasFile = false
    }

    /// Verify the durable copy before deleting any originals or sharing a new fingerprint.
    private mutating func commitVerified(_ contents: Contents) throws(CredentialError) {
        try save(contents)
        do {
            let handle = try FileHandle(forWritingTo: file)
            try handle.synchronize()
            try handle.close()
        } catch {
            throw .storage
        }
        guard try read() == contents else { throw .storage }
    }

    private func readFile() throws(CredentialError) -> Data? {
        do {
            return try Data(contentsOf: file)
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        } catch {
            throw .storage
        }
    }

    private func read() throws(CredentialError) -> Contents {
        guard let data = try readFile() else {
            guard !hasFile else { throw .storage }
            return Contents(pairing: .unused)
        }
        guard let master else { throw .storage }
        return try decrypt(data, using: master)
    }

    private func decrypt(_ data: Data, using key: SymmetricKey) throws(CredentialError) -> Contents {
        do {
            let box = try AES.GCM.SealedBox(combined: data)
            let plaintext = try AES.GCM.open(box, using: key, authenticating: Self.format)
            return try JSONDecoder().decode(Contents.self, from: plaintext)
        } catch {
            throw .storage
        }
    }

    private mutating func save(_ contents: Contents) throws(CredentialError) {
        let key: SymmetricKey
        if let master { key = master } else { key = try keychain.masterKey(create: true) }
        do {
            let plaintext = try JSONEncoder().encode(contents)
            let box = try AES.GCM.seal(plaintext, using: key, authenticating: Self.format)
            guard let data = box.combined else { throw CredentialError.storage }
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700]
            )
            try data.write(to: file, options: .atomic)
            master = key
            hasFile = true
        } catch {
            throw .storage
        }
    }
}

nonisolated enum LegacyCredential: Sendable {
    case model(String)
    case pairing
}

nonisolated protocol CredentialKeychain: Sendable {
    func masterKey(create: Bool) throws(CredentialError) -> SymmetricKey
    func legacyAccounts() throws(CredentialError) -> Set<String>
    func legacyKey(_ item: LegacyCredential) throws(CredentialError) -> String
    func removeLegacy(_ item: LegacyCredential) throws(CredentialError)
}

nonisolated struct SystemCredentialKeychain: CredentialKeychain {
    private let legacyService = "Margent model credential"
    private let account: String
    private let pairingAccount: String

    init(folder: URL) {
        // A Debug run with its own data folder must never migrate the reader's login items.
        let standard = URL.applicationSupportDirectory.appending(path: "Margent", directoryHint: .isDirectory)
        pairingAccount = SHA256.hash(data: Data(folder.standardizedFileURL.path.utf8))
            .map { String(format: "%02x", $0) }.joined()
        account = folder.standardizedFileURL == standard.standardizedFileURL ? "models" : pairingAccount
    }

    func masterKey(create: Bool) throws(CredentialError) -> SymmetricKey {
        let item = query("app.margent.model-credentials", account)
        if create {
            let key = SymmetricKey(size: .bits256)
            var addition = item
            addition[kSecValueData as String] = key.withUnsafeBytes { Data($0) }
            addition[kSecAttrLabel as String] = "Margent encryption key"
            let status = SecItemAdd(addition as CFDictionary, nil)
            // The previous run may have created the key before its first file write failed.
            guard status == errSecSuccess || status == errSecDuplicateItem else { throw .keychain(status) }
        }
        let bytes = try data(for: item)
        guard bytes.count == 32 else { throw .storage }
        return SymmetricKey(data: bytes)
    }

    func legacyAccounts() throws(CredentialError) -> Set<String> {
        guard account == "models" else { return [] }
        return Set(try legacyMatches(query(legacyService, nil)))
    }

    private func legacyQuery(_ item: LegacyCredential) -> [String: Any] {
        switch item {
        case .model(let name): query(legacyService, name)
        case .pairing: query("org.margent.mobile-tls", pairingAccount)
        }
    }

    private func legacyMatches(_ item: [String: Any]) throws(CredentialError) -> [String] {
        var search = item
        search[kSecMatchLimit as String] = kSecMatchLimitAll
        search[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess else { throw .keychain(status) }
        guard let items = result as? [[String: Any]] else { throw .keychain(errSecDecode) }
        var accounts: [String] = []
        for item in items {
            guard let name = item[kSecAttrAccount as String] as? String else { throw .keychain(errSecDecode) }
            accounts.append(name)
        }
        return accounts
    }

    func legacyKey(_ item: LegacyCredential) throws(CredentialError) -> String {
        let query = legacyQuery(item)
        let matches = try legacyMatches(query)
        guard !matches.isEmpty else { throw .keychain(errSecItemNotFound) }
        guard matches.count == 1 else { throw .keychain(errSecDuplicateItem) }
        let bytes: Data
        do { bytes = try data(for: query) } catch .keychain(errSecItemNotFound) {
            // The item's attributes were visible. Treat a hidden password as a refusal.
            throw .keychain(errSecAuthFailed)
        }
        guard let key = String(data: bytes, encoding: .utf8) else { throw .keychain(errSecDecode) }
        return key
    }

    func removeLegacy(_ item: LegacyCredential) throws(CredentialError) {
        // Multiple login keychains can contain different passwords for the same account.
        let query = legacyQuery(item)
        guard try legacyMatches(query).count <= 1 else { throw .keychain(errSecDuplicateItem) }
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw .keychain(status) }
    }

    private func query(_ service: String, _ name: String?) -> [String: Any] {
        var item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
        ]
        item[kSecAttrAccount as String] = name
        return item
    }

    private func data(for item: [String: Any]) throws(CredentialError) -> Data {
        var search = item
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        guard status == errSecSuccess else { throw .keychain(status) }
        guard let bytes = result as? Data else { throw .keychain(errSecDecode) }
        return bytes
    }
}
