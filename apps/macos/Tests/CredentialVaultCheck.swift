import CryptoKit
import Foundation
import Security
import Synchronization

/// A standalone check of the shell's credential storage and handover. Only the Keychain,
/// logging subsystem name, and localized strings are supplied by the test executable.
nonisolated enum Logging {
    static let subsystem = "app.margent.CredentialVaultCheck"
}

nonisolated enum Localized {
    static func string(_ key: String, _ arguments: any CVarArg...) -> String { key }
}

nonisolated private final class TestKeychain: CredentialKeychain {
    struct State: Sendable {
        var master: SymmetricKey?
        var legacy: [String: String] = [:]
        var pairing: String?
        var denyPairingRead = false
        var denyPairingRemoval = false
        var pairingReads = 0
        var denyUnlock = false
        var denyRead: Set<String> = []
        var denyRemoval: Set<String> = []
        var usedMainThread = false
        var unlocks = 0
        var enumerations = 0
        var reads: [String: Int] = [:]
    }
    let state = Mutex(State())

    func masterKey(create: Bool) throws(CredentialError) -> SymmetricKey {
        try state.withLock { state throws(CredentialError) in
            if Thread.isMainThread { state.usedMainThread = true }
            state.unlocks += 1
            if state.denyUnlock { throw .keychain(errSecAuthFailed) }
            if create && state.master == nil { state.master = SymmetricKey(size: .bits256) }
            guard let key = state.master else { throw .keychain(errSecItemNotFound) }
            return key
        }
    }

    func legacyAccounts() -> Set<String> {
        state.withLock { state in
            state.enumerations += 1
            return Set(state.legacy.keys)
        }
    }

    func legacyKey(_ item: LegacyCredential) throws(CredentialError) -> String {
        try state.withLock { state throws(CredentialError) in
            if Thread.isMainThread { state.usedMainThread = true }
            guard case .model(let account) = item else {
                state.pairingReads += 1
                if state.denyPairingRead { throw .keychain(errSecAuthFailed) }
                guard let pem = state.pairing else { throw .keychain(errSecItemNotFound) }
                return pem
            }
            state.reads[account, default: 0] += 1
            guard !state.denyRead.contains(account) else { throw .keychain(errSecAuthFailed) }
            guard let value = state.legacy[account] else { throw .keychain(errSecItemNotFound) }
            return value
        }
    }

    func removeLegacy(_ item: LegacyCredential) throws(CredentialError) {
        try state.withLock { state throws(CredentialError) in
            if Thread.isMainThread { state.usedMainThread = true }
            guard case .model(let account) = item else {
                if state.denyPairingRemoval { throw .keychain(errSecAuthFailed) }
                state.pairing = nil
                return
            }
            guard !state.denyRemoval.contains(account) else { throw .keychain(errSecAuthFailed) }
            state.legacy[account] = nil
        }
    }
}

@main
struct CredentialVaultCheck {
    static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try await handover(in: root.appending(path: "handover"))
        try await migration(in: root.appending(path: "migration"))
        try await failedImport(in: root.appending(path: "read-only"))
        try await storageFailures(in: root.appending(path: "failure"))
        try await pairingMigration(in: root.appending(path: "pairing"))
        try await firstPairing(in: root.appending(path: "new"))
        try await refusedPairing(in: root.appending(path: "refused"))
        try await subscription(in: root.appending(path: "subscription"))
        print("Credential vault checks passed.")
    }

    private static func handover(in folder: URL) async throws {
        let keychain = TestKeychain()
        let first = DesktopCredentials(folder: folder, keychain: keychain)
        let id = "endpoint-0123456789ab"
        let account = id + ".11111111-2222-3333-4444-555555555555"
        let endpoint = ModelEndpoint(
            id: id, name: "Test", baseUrl: "https://example.org/v1",
            models: [.init(id: "sample", contextWindow: 8192, maxTokens: 2048)]
        )
        let defaults = UserDefaults.standard
        let original = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { defaults.setVolatileDomain(original, forName: UserDefaults.argumentDomain) }
        func endpointSettings(origin: String) throws {
            let settings: [String: Any] = [
                "endpoints": try JSONSerialization.jsonObject(with: JSONEncoder().encode([endpoint])),
                "agreements": [id: origin], "keyAccounts": [id: account],
            ]
            defaults.setVolatileDomain([
                "agreedModelProviders": ["one", "two", id],
                "modelEndpointSettings": try JSONSerialization.data(withJSONObject: settings),
            ], forName: UserDefaults.argumentDomain)
        }
        try endpointSettings(origin: "https://example.org")
        _ = await first.handover()
        precondition(first.ready && first.accounts.isEmpty)
        precondition(keychain.state.withLock { $0.unlocks == 0 })
        try await first.store("first-test-value", for: "one")
        try await first.store("second-test-value", for: "two")
        try await first.store("unused-test-value", for: "unapproved")
        try await first.store("retired-test-value", for: id)
        try await first.store("replacement-test-value", for: account)
        let expected = ["one": "first-test-value", "two": "second-test-value", id: "replacement-test-value"]
        let loaded = await first.handover()
        precondition(loaded.credentials == expected)
        precondition(keychain.state.withLock { $0.unlocks == 1 })
        let file = folder.appending(path: "Credentials/model-keys")
        let sealed = try Data(contentsOf: file)
        for value in Array(expected.values) + [account, "unapproved", "unused-test-value"] {
            precondition(sealed.range(of: Data(value.utf8)) == nil)
        }

        let restart = DesktopCredentials(folder: folder, keychain: keychain)
        async let left = restart.handover()
        async let right = restart.handover()
        let both = await (left, right)
        precondition(both.0.credentials == expected && both.1.credentials == expected)
        try endpointSettings(origin: "https://elsewhere.example.org")
        restart.edit {
            do {
                try await restart.store(nil, for: "one")
                try await restart.store("changed-test-value", for: "two")
            } catch { preconditionFailure("Credential edit failed") }
        }
        let edited = await restart.handover()
        precondition(edited.credentials == ["two": "changed-test-value"])
        precondition(!edited.agreed.contains(id))
        precondition(keychain.state.withLock { $0.unlocks == 2 && $0.enumerations == 1 && $0.reads.isEmpty })

        let denied = DesktopCredentials(folder: folder, keychain: keychain)
        keychain.state.withLock { $0.denyUnlock = true }
        let refused = await denied.handover()
        precondition(refused.credentials.isEmpty && denied.error != nil)
        try await expectFailure { try await denied.store("blocked-test-value", for: "two") }
        _ = await denied.handover()
        precondition(keychain.state.withLock { $0.unlocks == 3 })
        keychain.state.withLock { $0.denyUnlock = false }
        denied.retry()
        let retried = await denied.handover()
        precondition(retried.credentials == edited.credentials && denied.error == nil)
        precondition(keychain.state.withLock { !$0.usedMainThread })

        let legacy = TestKeychain()
        legacy.state.withLock {
            $0.legacy = ["one": "old-1", "two": "old-2", "three": "old-3", "gone": "removed"]
            $0.denyRead = ["two", "gone"]
            $0.denyRemoval = ["three"]
        }
        let partial = DesktopCredentials(folder: folder.appending(path: "partial"), keychain: legacy)
        let initial = await partial.handover()
        precondition(initial.credentials == ["one": "old-1"] && partial.migrationPending)
        legacy.state.withLock {
            $0.legacy["gone"] = nil
            $0.denyUnlock = true
            $0.denyRead = []
            $0.denyRemoval = []
        }
        try await partial.store(nil, for: "three")
        partial.retry()
        let complete = await partial.handover()
        precondition(complete.credentials == ["one": "old-1", "two": "old-2"] && !partial.migrationPending)
        precondition(legacy.state.withLock { !$0.usedMainThread && $0.unlocks == 1 && $0.legacy.isEmpty })
    }

    private static func migration(in folder: URL) async throws {
        let keychain = TestKeychain()
        keychain.state.withLock {
            $0.legacy = ["one": "old-1", "two": "old-2", "three": "old-3"]
            $0.denyRead = ["two"]
            $0.denyRemoval = ["three"]
        }
        var first = try CredentialVault(folder: folder, keychain: keychain)
        precondition(first.migrationPending && first.accounts == ["one", "three"])
        precondition(keychain.state.withLock { $0.legacy == ["two": "old-2", "three": "old-3"] })
        first = try await first.updating(nil, for: "one")
        first = try await first.updating("new-3", for: "three")
        try await expectFailure { first = try await first.updating(nil, for: "three") }
        keychain.state.withLock {
            $0.denyRead = []
            $0.denyRemoval = []
        }
        let resumed = try CredentialVault(folder: folder, keychain: keychain)
        let saved = try resumed.keys()
        precondition(!resumed.migrationPending && saved == ["two": "old-2", "three": "new-3"])
        precondition(keychain.state.withLock { $0.legacy.isEmpty && $0.reads == ["one": 1, "two": 2, "three": 1] })
        var clean = try CredentialVault(folder: folder, keychain: keychain)
        let reopened = try clean.keys()
        precondition(reopened == saved)
        clean = try await clean.updating(nil, for: "two")
        clean = try await clean.updating(nil, for: "three")
        let empty = try CredentialVault(folder: folder, keychain: keychain)
        precondition(empty.accounts.isEmpty && keychain.state.withLock { $0.unlocks == 3 })
        clean = try await clean.updating("new-1", for: "one")
        precondition(keychain.state.withLock { $0.unlocks == 3 })
    }

    private static func failedImport(in folder: URL) async throws {
        let keychain = TestKeychain()
        keychain.state.withLock {
            $0.legacy = ["one": "unmigrated-test-value"]
            $0.pairing = P256.Signing.PrivateKey().pemRepresentation
        }
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o500]
        )
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path) }
        try await expectFailure { _ = try CredentialVault(folder: folder, keychain: keychain) }
        precondition(keychain.state.withLock { $0.legacy["one"] != nil && $0.reads["one"] == 1 && $0.pairing != nil })
    }

    private static func storageFailures(in folder: URL) async throws {
        let keychain = TestKeychain()
        keychain.state.withLock {
            $0.legacy = ["one": "original-test-value"]
            $0.denyUnlock = true
        }
        try await expectFailure { _ = try CredentialVault(folder: folder, keychain: keychain) }
        precondition(keychain.state.withLock { $0.legacy["one"] != nil })
        keychain.state.withLock { $0.denyUnlock = false }
        var vault = try CredentialVault(folder: folder, keychain: keychain)
        let file = folder.appending(path: "Credentials/model-keys")
        let original = try Data(contentsOf: file)
        let master = keychain.state.withLock { state in
            let key = state.master
            state.master = nil
            return key
        }
        try await expectFailure { _ = try CredentialVault(folder: folder, keychain: keychain) }
        precondition(keychain.state.withLock { $0.master == nil })
        keychain.state.withLock { $0.master = SymmetricKey(size: .bits256) }
        try await expectFailure { _ = try CredentialVault(folder: folder, keychain: keychain) }
        keychain.state.withLock { $0.master = master }
        var corrupt = original
        corrupt[corrupt.count - 1] ^= 1
        try corrupt.write(to: file)
        try await expectFailure { _ = try CredentialVault(folder: folder, keychain: keychain) }
        try await expectFailure { vault = try await vault.updating("new-test-value", for: "one") }
        let unchanged = try Data(contentsOf: file)
        precondition(unchanged == corrupt)
    }

    private static func pairingMigration(in folder: URL) async throws {
        // An installation may already have an encrypted model-only file and a separate TLS item.
        let master = SymmetricKey(size: .bits256)
        let file = folder.appending(path: "Credentials/model-keys")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let previous = try AES.GCM.seal(
            Data(#"{"keys":{"pairing":"api-test-value"},"legacy":[]}"#.utf8),
            using: master, authenticating: Data("Margent model credentials v1".utf8)
        )
        try previous.combined!.write(to: file)
        let original = P256.Signing.PrivateKey()
        let keychain = TestKeychain()
        keychain.state.withLock {
            $0.master = master
            $0.pairing = original.pemRepresentation
            $0.denyPairingRead = true
        }
        let defaults = UserDefaults.standard
        let old = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        defer { defaults.setVolatileDomain(old, forName: UserDefaults.argumentDomain) }
        defaults.setVolatileDomain(["agreedModelProviders": ["pairing"]], forName: UserDefaults.argumentDomain)
        let session = DesktopCredentials(folder: folder, keychain: keychain)
        async let models = session.handover()
        try await expectFailure { _ = try await session.mobileIdentity() }
        let initial = await models
        precondition(initial.credentials == ["pairing": "api-test-value"] && session.migrationPending)
        precondition(keychain.state.withLock { $0.pairing == original.pemRepresentation && $0.unlocks == 1 })
        keychain.state.withLock {
            $0.denyPairingRead = false
            $0.denyPairingRemoval = true
            $0.denyUnlock = true
        }
        await session.retryPairingIfNeeded()
        let imported = try await session.mobileIdentity()
        try checkCertificate(imported, expected: original.publicKey)
        precondition(session.migrationPending && session.accounts == ["pairing"])
        let sealed = try Data(contentsOf: file)
        precondition(sealed.range(of: Data(original.pemRepresentation.utf8)) == nil)
        try await session.store(nil, for: "pairing")
        keychain.state.withLock {
            $0.denyPairingRemoval = false
            $0.denyUnlock = false
        }
        let restarted = DesktopCredentials(folder: folder, keychain: keychain)
        let renewed = try await restarted.mobileIdentity()
        try checkCertificate(renewed, expected: original.publicKey)
        let after = await restarted.handover()
        precondition(after.credentials.isEmpty && restarted.accounts.isEmpty && !restarted.migrationPending)
        precondition(keychain.state.withLock {
            $0.pairing == nil && $0.pairingReads == 2 && $0.unlocks == 2 && !$0.usedMainThread
        })
    }

    private static func firstPairing(in folder: URL) async throws {
        let keychain = TestKeychain()
        let session = DesktopCredentials(folder: folder, keychain: keychain)
        async let left = session.mobileIdentity()
        async let right = session.mobileIdentity()
        async let models = session.handover()
        let (first, second, sent) = try await (left, right, models)
        let key = try P256.Signing.PrivateKey(pemRepresentation: first.key)
        try checkCertificate(second, expected: key.publicKey)
        precondition(sent.credentials.isEmpty && keychain.state.withLock { $0.unlocks == 1 })
        session.edit {
            do { try await session.store("api-test-value", for: "new-provider") }
            catch { preconditionFailure("Concurrent model edit failed") }
        }
        let after = try await session.mobileIdentity()
        try checkCertificate(after, expected: key.publicKey)
        precondition(session.accounts == ["new-provider"])
        let restarted = DesktopCredentials(folder: folder, keychain: keychain)
        let renewed = try await restarted.mobileIdentity()
        try checkCertificate(renewed, expected: key.publicKey)
        precondition(restarted.accounts == session.accounts && keychain.state.withLock { $0.unlocks == 2 })
    }

    private static func refusedPairing(in folder: URL) async throws {
        let keychain = TestKeychain()
        keychain.state.withLock {
            $0.master = SymmetricKey(size: .bits256)
            $0.denyUnlock = true
        }
        let session = DesktopCredentials(folder: folder, keychain: keychain)
        for _ in 0..<2 {
            try await expectFailure { _ = try await session.mobileIdentity() }
        }
        precondition(keychain.state.withLock { $0.unlocks == 1 })
        keychain.state.withLock { $0.denyUnlock = false }
        await session.retryPairingIfNeeded()
        _ = try await session.mobileIdentity()
        precondition(keychain.state.withLock { $0.unlocks == 2 })

        let blocked = TestKeychain()
        blocked.state.withLock {
            $0.legacy = ["one": "old-1"]
            $0.denyRead = ["one"]
            $0.pairing = P256.Signing.PrivateKey().pemRepresentation
            $0.denyPairingRead = true
        }
        let partial = DesktopCredentials(folder: folder.appending(path: "partial"), keychain: blocked)
        await partial.unlock()
        blocked.state.withLock { $0.denyPairingRead = false }
        await partial.retryPairingIfNeeded()
        _ = try await partial.mobileIdentity()
        precondition(blocked.state.withLock { $0.reads["one"] == 1 && $0.unlocks == 1 })
    }

    private static func subscription(in folder: URL) async throws {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: "agreedModelProviders")
        defer { defaults.set(previous, forKey: "agreedModelProviders") }
        let keychain = TestKeychain()
        let session = DesktopCredentials(folder: folder, keychain: keychain)
        let id = "plan-openai"
        let version = UUID()
        func credential(_ revision: UUID) throws -> String {
            let data = try JSONSerialization.data(withJSONObject: [
                "type": "oauth", "margentLogin": "fixture", "margentId": revision.uuidString, "access": String(repeating: "fixture", count: 1000),
                "refresh": "synthetic-refresh", "expires": 2_000_000_000_000,
            ])
            return String(decoding: data, as: UTF8.self)
        }
        let first = try credential(version)
        try await session.saveSubscription(first, for: id)
        try await session.store("test-key", for: "openai")
        let rotated = try credential(UUID())
        try await session.saveSubscription(rotated, for: id, replacing: version)
        try await expectFailure { try await session.saveSubscription(first, for: id, replacing: version) }
        let file = try Data(contentsOf: folder.appending(path: "Credentials/model-keys"))
        precondition(file.range(of: Data("synthetic-refresh".utf8)) == nil)
        precondition(keychain.state.withLock { $0.unlocks == 1 })
        let restarted = DesktopCredentials(folder: folder, keychain: keychain)
        let handover = await restarted.handover()
        precondition(handover.credentials[id] == rotated)
        try await restarted.store(nil, for: id)
        try await expectFailure { try await restarted.saveSubscription(first, for: id, replacing: version) }
        precondition(restarted.accounts == ["openai"])
    }

    private static func checkCertificate(_ identity: MobileTLSIdentity, expected: P256.Signing.PublicKey) throws {
        let lines = identity.cert.split(separator: "\n").filter { !$0.hasPrefix("-----") }
        guard let bytes = Data(base64Encoded: lines.joined()),
              let cert = SecCertificateCreateWithData(nil, bytes as CFData),
              let key = SecCertificateCopyKey(cert),
              let point = SecKeyCopyExternalRepresentation(key, nil) as Data?
        else { preconditionFailure("Unreadable desktop certificate") }
        let privateKey = try P256.Signing.PrivateKey(pemRepresentation: identity.key)
        precondition(point == expected.x963Representation && point == privateKey.publicKey.x963Representation)
    }

    private static func expectFailure(_ action: () async throws -> Void) async throws {
        do {
            try await action()
            preconditionFailure("Expected credential operation to fail")
        } catch is CredentialError {}
    }
}
