import AppKit
import Observation
import os

struct SubscriptionCommand: Encodable {
    let type = "subscription"
    let action: String
    let id: String
    var provider: String?
    var prompt: String?
    var value: String?
    var accepted: Bool?
}

struct SubscriptionEvent: Decodable {
    let event: String
    let id: String
    let provider: String
    let step: String
    let prompt: String?
    let choices: [String]?
    let url: String?
    let code: String?
    let reason: String?
    let credential: String?
    let expected: UUID?
}

/// One attempt owns the native sheet and the matching pi interaction. Sign-in URLs,
/// manual codes and the service's token responses never enter the reader web view.
@Observable
final class SubscriptionLogin {
    static let shared = SubscriptionLogin()
    static let installationID: UUID = {
        let defaults = UserDefaults.standard
        let key = "subscriptionDevice"
        if let text = defaults.string(forKey: key), let id = UUID(uuidString: text) { return id }
        let id = UUID()
        defaults.set(id.uuidString, forKey: key)
        return id
    }()

    enum Step { case consent, waiting, choose, domain, browser, device, saving, failed }
    var provider: ModelProvider?
    private(set) var step: Step = .consent
    private(set) var browser: URL?
    private(set) var code: String?
    private(set) var prompt: String?
    private(set) var message: String?
    private(set) var needsSignIn = Set<String>()
    private(set) var savingAccount = false
    var inProgress: Bool { attempt != nil || savingAccount }
    var input = ""
    private var attempt: String?
    private weak var process: ServiceProcess?
    private var supported = Set<String>()

    func connect(_ process: ServiceProcess, providers: [ModelProvider]) {
        self.process = process
        needsSignIn = []
        supported = Set(providers.filter { $0.subscription == true }.map(\.id))
    }

    func disconnect(_ process: ServiceProcess) {
        guard self.process === process else { return }
        self.process = nil
        supported = []
        if attempt != nil, step != .saving { fail("subscription.disconnected") }
    }

    func show(_ provider: ModelProvider) {
        guard provider.subscription == true, self.provider == nil, !savingAccount else { return }
        clear()
        self.provider = provider
        step = .consent
    }

    func start() {
        guard let provider, supported.contains(provider.id) else { fail("subscription.disconnected"); return }
        clear()
        let id = UUID().uuidString
        attempt = id
        step = .waiting
        send(SubscriptionCommand(action: "start", id: id, provider: provider.id))
    }

    func answer(_ choice: String? = nil) {
        guard let attempt, let prompt else { return }
        let value = choice ?? input.trimmingCharacters(in: .whitespacesAndNewlines)
        self.prompt = nil
        input = ""
        step = .waiting
        send(SubscriptionCommand(action: "answer", id: attempt, prompt: prompt, value: value))
    }

    func cancel() {
        if let attempt, step != .saving {
            send(SubscriptionCommand(action: "cancel", id: attempt))
        }
        clear()
        provider = nil
    }

    func openBrowser() {
        guard let browser else { return }
        message = NSWorkspace.shared.open(browser) ? nil : Localized.string("subscription.openFailed")
    }

    func copyCode() {
        guard let code else { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(code, forType: .string)
        let change = board.changeCount
        Task {
            try? await Task.sleep(for: .seconds(60))
            if board.changeCount == change { board.clearContents() }
        }
    }

    func receive(_ event: SubscriptionEvent, from source: ServiceProcess) {
        guard process === source, supported.contains(event.provider) else { return }
        if event.step == "reconnect" {
            needsSignIn.insert(event.provider)
            return
        }
        if event.step == "connected" {
            needsSignIn.remove(event.provider)
            return
        }
        if event.step == "refresh" {
            guard let credential = event.credential, let revision = event.expected else { return }
            Task {
                var accepted = false
                do {
                    try await DesktopCredentials.shared.saveSubscription(
                        credential, for: event.provider, replacing: revision
                    )
                    accepted = true
                } catch {
                    Self.logger.error("A refreshed subscription could not be saved or was superseded")
                }
                guard process === source else { return }
                do {
                    try source.sendSubscription(SubscriptionCommand(action: "saved", id: event.id, accepted: accepted))
                } catch { Self.logger.error("The service could not receive the subscription save result") }
            }
            return
        }
        guard attempt == event.id, provider?.id == event.provider, step != .saving else { return }
        prompt = event.prompt
        switch event.step {
        case "browser", "device":
            guard let text = event.url, let url = URL(string: text), url.scheme == "https",
                  url.host != nil, url.user == nil, url.password == nil else { fail(); return }
            browser = url
            code = event.code
            step = event.step == "device" ? .device : .browser
            if step == .browser { openBrowser() }
        case "manual":
            step = .browser
        case "domain":
            step = .domain
        case "select":
            guard event.choices == ["browser", "device_code"] else { fail(); return }
            step = .choose
        case "progress":
            step = .waiting
            input = ""
        case "complete":
            guard let credential = event.credential else { fail(); return }
            step = .saving
            savingAccount = true
            Task {
                defer { savingAccount = false }
                do {
                    try await DesktopCredentials.shared.saveSubscription(credential, for: event.provider)
                    needsSignIn.remove(event.provider)
                    if attempt == event.id { cancel() }
                } catch {
                    // Closing Settings ends the attempt, which leaves the log as the only trace.
                    Self.logger.error("A new subscription could not be saved")
                    if attempt == event.id { fail("subscription.saveFailed") }
                }
            }
        case "failed":
            switch event.reason {
            case "port": fail("subscription.port")
            case "expired": fail("subscription.expired")
            default: fail()
            }
        default: fail()
        }
    }

    private static let logger = Logger(subsystem: Logging.subsystem, category: "credentials")

    private func send(_ command: SubscriptionCommand) {
        guard let process else { fail("subscription.disconnected"); return }
        do { try process.sendSubscription(command) }
        catch { fail("subscription.disconnected") }
    }

    private func fail(_ key: String = "subscription.failed") {
        clear()
        message = Localized.string(key)
        step = .failed
    }

    private func clear() {
        attempt = nil
        browser = nil
        input = ""
        prompt = nil
        message = nil
        code = nil
    }
}
