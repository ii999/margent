import Observation
import UIKit

/// The phone's paired desktops, the open reader, and the pairing flow of
/// `docs/mobile-pairing-protocol.md`.
@MainActor
@Observable
final class AppModel {
    enum Notice: Equatable {
        case revoked(name: String)
        case positionUnconfirmed(name: String)
        case storageFailed
    }

    enum PairingProblem: Equatable {
        case missingClipboardCode
        case invalidCode
        case update(UpdateTarget)
        case refused
        case identityChanged
        case unreachable(localNetworkDenied: Bool)
        case storageFailed
    }

    /// A scanned code whose address belongs to a saved desktop with another identity. Pairing
    /// with it is a deliberate choice and never sends the earlier credential.
    struct IdentityChoice: Identifiable, Equatable {
        let code: PairingCode
        let previous: PairedDesktop
        var id: String { code.pin }
    }

    private(set) var desktops: [PairedDesktop] = []
    private(set) var session: ReaderSession?
    var notice: Notice?
    /// The Computers sheet, which the web core's Settings and the connection screens open.
    var showingComputers = false
    var scanning = false
    private(set) var pairing = false
    private(set) var successfulPairings = 0
    var pairingProblem: PairingProblem?
    var identityChoice: IdentityChoice?
    /// Covers the reader before the app-switcher snapshot.
    private(set) var covered = false
    private var leaving = false

    init() {
        reloadDesktops()
    }

    private func reloadDesktops() {
        do {
            desktops = try PairedDesktops.all().map { saved in
                guard saved.customName == nil, saved.usesGeneratedName else { return saved }
                var updated = saved
                updated.name = String(format: L("desktop.defaultName"), saved.endpoint.displayHost)
                return updated
            }
        } catch {
            desktops = []
            notice = .storageFailed
        }
    }

    /// Reopen the last paired computer, including its saved reading copy during an outage.
    func restore() {
        guard session == nil, !leaving else { return }
        let last = ReaderPlace.lastDesktop.flatMap { pin in desktops.first(where: { $0.pin == pin }) }
        guard let desktop = last ?? desktops.first else { return }
        open(desktop)
    }

    // MARK: Reading

    private func open(_ desktop: PairedDesktop) {
        session?.retire()
        let next = ReaderSession(desktop: desktop)
        next.onRevoked = { [weak self] revoked in self?.handleRevoked(revoked) }
        next.onVerified = { [weak self] updated in self?.saveVerified(updated) ?? updated }
        next.onShowComputers = { [weak self] in self?.showingComputers = true }
        session = next
        ReaderPlace.lastDesktop = desktop.pin
        next.start()
    }

    private func saveVerified(_ updated: PairedDesktop) -> PairedDesktop {
        guard let current = desktops.first(where: { $0.pin == updated.pin }),
              current.credential == updated.credential else { return updated }
        var merged = updated
        merged.customName = !current.usesGeneratedName
        merged.name = current.name
        if merged.customName != true, let name = updated.routes?.name, !name.isEmpty {
            merged.name = String(name.prefix(100))
        }
        guard merged != current else { return merged }
        do {
            try PairedDesktops.save(merged)
            reloadDesktops()
        } catch { notice = .storageFailed }
        return merged
    }

    /// Reads from `desktop` instead of the current one. The current reader's latest position goes
    /// to the desktop it was read on before that reader is disposed of; an unconfirmed save is
    /// reported.
    func switchTo(_ desktop: PairedDesktop) async {
        showingComputers = false
        guard !leaving, session?.desktop.pin != desktop.pin else { return }
        if let current = session {
            leaving = true
            let confirmed = current.phase == .live ? await current.leave() : true
            leaving = false
            if !confirmed { notice = .positionUnconfirmed(name: current.desktop.name) }
            // The reader may have switched or paired again while the position was saved.
            guard session === current else { return }
        }
        guard desktops.contains(where: { $0.pin == desktop.pin }) else { return }
        open(desktop)
    }

    private func handleRevoked(_ revoked: ReaderSession) {
        let desktop = revoked.desktop
        do {
            try PairedDesktops.remove(pin: desktop.pin)
        } catch {
            if session === revoked { session = nil }
            notice = .storageFailed
            return
        }
        reloadDesktops()
        notice = .revoked(name: desktop.name)
        guard session === revoked else { return }
        session = nil
        restore()
    }

    func rename(_ desktop: PairedDesktop, to name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guard var renamed = desktops.first(where: { $0.pin == desktop.pin }) else { return }
        renamed.customName = true
        renamed.name = String(trimmed.prefix(100))
        do {
            try PairedDesktops.save(renamed)
        } catch {
            notice = .storageFailed
        }
        reloadDesktops()
    }

    /// Forgets the desktop on this phone. The desktop keeps its record until the reader removes
    /// the phone there.
    func forget(_ desktop: PairedDesktop) {
        let current = session?.desktop.pin == desktop.pin
        if current {
            session?.retire()
            session = nil
        }
        do {
            try PairedDesktops.remove(pin: desktop.pin)
        } catch {
            notice = .storageFailed
        }
        reloadDesktops()
        if current { restore() }
        if desktops.isEmpty { showingComputers = false }
    }

    // MARK: App state

    func setCovered(_ value: Bool) {
        covered = value
    }

    func didBecomeActive() {
        covered = false
        if let session { session.retry() } else { restore() }
    }

    /// The status bar follows the page's background while the reader is on screen.
    var statusBarStyle: UIStatusBarStyle {
        guard let session, session.phase == .live, let color = session.pageColor else { return .default }
        var white: CGFloat = 0
        color.resolvedColor(with: .current).getWhite(&white, alpha: nil)
        return white < 0.5 ? .lightContent : .darkContent
    }

    // MARK: Pairing

    func scanned(_ payload: Data) async {
        scanning = false
        switch PairingCode.decode(payload) {
        case .invalid: pairingProblem = .invalidCode
        case .update(let target): pairingProblem = .update(target)
        case .pair(let code):
            if let previous = desktops.first(where: { $0.recognizes(code.endpoint) && $0.pin != code.pin }) {
                identityChoice = IdentityChoice(code: code, previous: previous)
            } else {
                await pair(code)
            }
        }
    }

    func pairWithNewIdentity(_ choice: IdentityChoice) async {
        identityChoice = nil
        await pair(choice.code)
    }

    private func pair(_ code: PairingCode) async {
        guard !pairing else { return }
        pairing = true
        pairingProblem = nil
        defer { pairing = false }
        let connection = PinnedConnection(endpoint: code.endpoint, pin: code.pin)
        defer { connection.invalidate() }
        let client = HostClient(connection: connection)

        // A saved desktop with this pin proves its credential at the scanned endpoint first, so
        // that redeeming the code keeps the same enrollment.
        let saved = desktops.first(where: { $0.pin == code.pin })
        var proof: String?
        if let saved {
            switch await client.checkSession(credential: saved.credential) {
            case .ready: proof = saved.credential
            case .revoked:
                if session?.desktop.pin == saved.pin {
                    session?.retire()
                    session = nil
                }
                try? PairedDesktops.remove(pin: saved.pin)
                reloadDesktops()
            case .incompatible(let target):
                pairingProblem = .update(target)
                return
            case .identityChanged:
                pairingProblem = .identityChanged
                return
            case .unreachable:
                pairingProblem = .unreachable(localNetworkDenied: false)
                return
            }
        }

        switch await client.pair(secret: code.secret, name: UIDevice.current.name, proof: proof) {
        case .paired(let deviceID, let credential):
            let desktop = PairedDesktop(
                pin: code.pin,
                endpoint: code.endpoint,
                name: saved?.name ?? String(format: L("desktop.defaultName"), code.endpoint.displayHost),
                deviceID: deviceID,
                credential: credential,
                customName: saved.map { !$0.usesGeneratedName } ?? false
            )
            do {
                try PairedDesktops.save(desktop)
            } catch {
                pairingProblem = .storageFailed
                return
            }
            reloadDesktops()
            successfulPairings &+= 1
            showingComputers = false
            if session?.desktop.pin == desktop.pin {
                // A fresh credential replaces the reader that used the earlier one.
                session?.retire()
                session = nil
                open(desktop)
            } else {
                await switchTo(desktop)
            }
        case .refused: pairingProblem = .refused
        case .incompatible(let target): pairingProblem = .update(target)
        case .identityChanged: pairingProblem = .identityChanged
        case .unreachable(let code):
            pairingProblem = .unreachable(localNetworkDenied:
                connection.pairingVersion == MobileVersions.pairing && code == .notConnectedToInternet)
        }
    }
}

/// Interface copy from `Localizable.xcstrings`, in English and Simplified Chinese.
func L(_ key: String) -> String {
    Bundle.main.localizedString(forKey: key, value: nil, table: nil)
}
