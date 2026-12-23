import Foundation
import os

/// The address at which a running service accepts the web view.
struct ServiceEndpoint: Sendable, Equatable {
    let port: Int
    /// The model providers the service offers.
    var providers: [ModelProvider] = []

    var origin: URL { URL(string: "http://127.0.0.1:\(port)")! }
    var webCoreURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
}

/// The files the application bundle carries to run the service.
struct ServiceBundle {
    let node: URL
    let program: URL
    let webRoot: URL

    /// Locates the Node.js runtime, the service program, and the web core inside the
    /// application bundle, where the build places them.
    static func locate(in bundle: Bundle = .main) throws(ServiceStartError) -> ServiceBundle {
        let contents = bundle.bundleURL.appending(path: "Contents")
        let resources = bundle.resourceURL ?? contents.appending(path: "Resources")
        let located = ServiceBundle(
            node: contents.appending(path: "Helpers/node"),
            program: resources.appending(path: "service/service.mjs"),
            webRoot: resources.appending(path: "web")
        )
        for url in [located.node, located.program, located.webRoot.appending(path: "index.html")]
        where !FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) {
            throw .missingBundledFile(url.path(percentEncoded: false))
        }
        return located
    }
}

enum ServiceStartError: Error, LocalizedError {
    case missingBundledFile(String)
    case launchFailed(String)
    case exitedBeforeReady(status: Int32)
    case unexpectedOutput
    case timedOut
    /// Another service of this installation, with process ID `pid`, holds the library.
    case libraryInUse(pid: Int, library: String)

    var errorDescription: String? {
        switch self {
        case .missingBundledFile(let path):
            Localized.string("error.missingBundledFile", path)
        case .launchFailed(let cause):
            Localized.string("error.launchFailed", cause)
        case .exitedBeforeReady(let status):
            Localized.string("error.exitedBeforeReady", Int(status))
        case .unexpectedOutput:
            Localized.string("error.unexpectedOutput")
        case .timedOut:
            Localized.string("error.timedOut")
        case .libraryInUse(let pid, let library):
            Localized.string("error.libraryInUse", String(pid), library)
        }
    }
}

/// One run of the service as a child process of the shell.
///
/// The shell writes one JSON line with the launch secret and the web core's location
/// to the child's standard input and keeps the pipe open; closing it asks the service
/// to shut down. Later lines carry the model credentials whenever they change. The child
/// answers on standard output with a JSON line that names its port and the model
/// providers it offers, and writes its log to standard error, which the shell forwards to
/// the unified log. Neither the secret nor a credential ever appears in the child's
/// arguments or environment.
final class ServiceProcess {
    /// Called once when the service exits after it became ready, unless `stop()` asked it to.
    var onUnexpectedExit: ((Int32) -> Void)?

    private static let readinessTimeout: Duration = .seconds(15)
    private static let shutdownGracePeriod: Duration = .seconds(3)

    private let bundle: ServiceBundle
    private let process = Process()
    private let publication = MobilePublication()
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private let logger = Logger(subsystem: Logging.subsystem, category: "service")

    private var readiness: CheckedContinuation<ServiceEndpoint, any Error>?
    private var readinessTimer: Task<Void, Never>?
    private var isReady = false
    private var isStopping = false
    private var pendingDrain: String?
    private(set) var hasExited = false

    init(bundle: ServiceBundle) {
        self.bundle = bundle
    }

    var processIdentifier: Int32 { process.processIdentifier }

    /// Starts the child and returns once it reports the port it listens on. `dataFolder`
    /// holds the installation's settings and writer ID, and by default the library.
    func start(secret: LaunchSecret, dataFolder: URL) async throws -> ServiceEndpoint {
        process.executableURL = bundle.node
        process.arguments = [bundle.program.path(percentEncoded: false)]
        process.environment = Self.childEnvironment()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors
        process.terminationHandler = { [weak self] process in
            let status = process.terminationStatus
            Task { @MainActor in self?.didExit(status: status) }
        }

        do {
            try process.run()
        } catch {
            throw ServiceStartError.launchFailed(error.localizedDescription)
        }
        logger.notice("Started the service, process \(self.process.processIdentifier, privacy: .public)")
        forwardLog()

        let configuration = LaunchConfiguration(
            secret: secret.value,
            webRoot: bundle.webRoot.path(percentEncoded: false),
            dataFolder: dataFolder.path(percentEncoded: false),
            version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        )
        do {
            var line = try JSONEncoder().encode(configuration)
            line.append(UInt8(ascii: "\n"))
            try input.fileHandleForWriting.write(contentsOf: line)
        } catch {
            process.terminate()
            throw ServiceStartError.launchFailed(error.localizedDescription)
        }

        return try await withCheckedThrowingContinuation { continuation in
            readiness = continuation
            readOutput()
            readinessTimer = Task { [weak self] in
                // Cancellation means the service became ready or failed first.
                guard (try? await Task.sleep(for: Self.readinessTimeout)) != nil else { return }
                self?.failReadiness(.timedOut)
            }
        }
    }

    /// Hands the service the complete set of model credentials and endpoints, replacing what it held.
    func send(credentials: [String: String], agreed: Set<String>, endpoints: [ModelEndpoint]) {
        guard isReady, !isStopping, !hasExited else { return }
        let message = CredentialsMessage(credentials: credentials, agreed: agreed.sorted(), endpoints: endpoints)
        do {
            var line = try JSONEncoder().encode(message)
            line.append(UInt8(ascii: "\n"))
            try input.fileHandleForWriting.write(contentsOf: line)
            logger.notice("Sent credentials for \(credentials.count, privacy: .public) providers and \(endpoints.count, privacy: .public) endpoints to the service")
        } catch {
            logger.error("Sending the credentials to the service failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// A started OAuth refresh can invalidate the old token even after the reader cancels.
    /// Keep both pipes open until the replacement has been written and acknowledged.
    private func drainSubscriptions() async {
        let id = UUID().uuidString
        do {
            try sendSubscription(SubscriptionCommand(action: "drain", id: id))
        } catch {
            logger.error("The service could not be asked to finish subscription saves")
            return
        }
        pendingDrain = id
        // pi allows 15 seconds to refresh and the service allows 30 seconds for the vault.
        let deadline = ContinuousClock.now + .seconds(46)
        while !hasExited, pendingDrain != nil || SubscriptionLogin.shared.savingAccount {
            guard ContinuousClock.now < deadline else {
                logger.error("Timed out waiting for subscription saves")
                break
            }
            try? await Task.sleep(for: .milliseconds(25))
        }
        pendingDrain = nil
    }

    func stop() async {
        isStopping = true
        publication.stop()
        // Without an account or a sign-in no token can be lost, so an unresponsive service
        // goes straight to the shutdown grace period.
        if isReady, !hasExited, DesktopCredentials.shared.hasSubscription || SubscriptionLogin.shared.inProgress {
            await drainSubscriptions()
        }
        SubscriptionLogin.shared.disconnect(self)
        guard !hasExited else { return }
        do {
            try input.fileHandleForWriting.close()
        } catch {
            logger.error("Closing the service's standard input failed: \(error.localizedDescription, privacy: .public)")
        }
        if await waitForExit(within: Self.shutdownGracePeriod) { return }
        logger.error("The service did not stop when asked; sending SIGTERM")
        process.terminate()
        if await waitForExit(within: .seconds(1)) { return }
        logger.error("The service ignored SIGTERM; sending SIGKILL")
        kill(process.processIdentifier, SIGKILL)
    }

    // MARK: - Child process

    /// The child receives only the variables it needs. It does not inherit the shell's
    /// environment, which can hold variables that change how Node.js runs the service,
    /// such as NODE_OPTIONS, or credentials from a developer's shell that the service must
    /// not pick up.
    private static func childEnvironment() -> [String: String] {
        let inherited = ProcessInfo.processInfo.environment
        var environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
        for name in ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG"] {
            environment[name] = inherited[name]
        }
        return environment
    }

    private func readOutput() {
        let lines = output.fileHandleForReading.lines()
        Task { [weak self] in
            for await line in lines {
                self?.receive(line: line)
            }
        }
    }

    private func forwardLog() {
        let lines = errors.fileHandleForReading.lines()
        let logger = logger
        Task {
            // The service's log contains no credentials and no document text.
            for await line in lines {
                logger.notice("\(line, privacy: .public)")
            }
        }
    }

    func sendSubscription(_ command: SubscriptionCommand) throws {
        guard isReady, !hasExited, !isStopping || command.action == "drain" || command.action == "saved"
        else { throw ServiceStartError.unexpectedOutput }
        var line = try JSONEncoder().encode(command)
        line.append(0x0a)
        try input.fileHandleForWriting.write(contentsOf: line)
    }

    private func receive(line: String) {
        if let event = try? JSONDecoder().decode(SubscriptionEvent.self, from: Data(line.utf8)),
           event.event == "subscription" {
            if event.step == "drained", event.id == pendingDrain {
                pendingDrain = nil
            } else if isReady, !hasExited, !isStopping || event.step == "refresh" || event.step == "complete" {
                SubscriptionLogin.shared.receive(event, from: self)
            }
            return
        }
        if let event = try? JSONDecoder().decode(ServiceEvent.self, from: Data(line.utf8)),
           event.event == "mobilePublication" {
            publication.stop()
            if !isStopping, !hasExited, let address = event.address, let name = event.name, let port = event.port {
                publication.start(name: name, address: address, port: port)
            }
            return
        }
        if let event = try? JSONDecoder().decode(ServiceEvent.self, from: Data(line.utf8)),
           event.event == "mobileIdentityRequested", let id = event.id, !isStopping, !hasExited {
            Task {
                let identity: MobileTLSIdentity?
                do { identity = try await DesktopCredentials.shared.mobileIdentity() }
                catch {
                    logger.error("The desktop pairing identity is unavailable.")
                    identity = nil
                }
                guard !isStopping, !hasExited else { return }
                do {
                    var line = try JSONEncoder().encode(IdentityReply(id: id, identity: identity))
                    line.append(0x0a)
                    try input.fileHandleForWriting.write(contentsOf: line)
                } catch { logger.error("The desktop pairing identity could not be handed to the service.") }
            }
            return
        }
        guard let continuation = readiness else {
            logger.error("The service sent an unrecognized event")
            return
        }
        guard let event = try? JSONDecoder().decode(ServiceEvent.self, from: Data(line.utf8)) else {
            failReadiness(.unexpectedOutput)
            return
        }
        if event.event == "refused", event.reason == "libraryInUse", let pid = event.pid, let library = event.library {
            failReadiness(.libraryInUse(pid: pid, library: library))
            return
        }
        guard event.event == "listening", let port = event.port, (1...65535).contains(port) else {
            failReadiness(.unexpectedOutput)
            return
        }
        readiness = nil
        readinessTimer?.cancel()
        isReady = true
        SubscriptionLogin.shared.connect(self, providers: event.providers ?? [])
        logger.notice("The service is listening on port \(port, privacy: .public)")
        continuation.resume(returning: ServiceEndpoint(port: port, providers: event.providers ?? []))
    }

    private func failReadiness(_ error: ServiceStartError) {
        guard let continuation = readiness else { return }
        readiness = nil
        readinessTimer?.cancel()
        if process.isRunning {
            process.terminate()
        }
        continuation.resume(throwing: error)
    }

    private func didExit(status: Int32) {
        SubscriptionLogin.shared.disconnect(self)
        publication.stop()
        hasExited = true
        logger.notice("The service exited with status \(status, privacy: .public)")
        failReadiness(.exitedBeforeReady(status: status))
        if isReady && !isStopping {
            onUnexpectedExit?(status)
        }
    }

    private func waitForExit(within limit: Duration) async -> Bool {
        let deadline = ContinuousClock.now + limit
        while !hasExited && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        return hasExited
    }
}

/// The line the shell writes to the service's standard input.
private struct IdentityReply: Encodable {
    let type = "mobileIdentity"
    let id: String
    let identity: MobileTLSIdentity?
}

private struct LaunchConfiguration: Encodable {
    let subscriptionDevice = SubscriptionLogin.installationID
    let mobileKeychain = true
    let secret: String
    let webRoot: String
    let dataFolder: String
    /// The application's version, which the service puts in exported measurements.
    let version: String?
}

/// A line the shell writes after the launch configuration: every credential, by provider ID,
/// and the providers whose notice the reader agreed to.
private struct CredentialsMessage: Encodable {
    let type = "credentials"
    let credentials: [String: String]
    let agreed: [String]
    let endpoints: [ModelEndpoint]
}

/// The line the service writes to standard output: `listening` with its port and the model
/// providers it offers once it accepts connections, or `refused` with the reason when it will
/// not run.
private struct ServiceEvent: Decodable {
    let id: String?
    let event: String
    let address: String?
    let name: String?
    let port: Int?
    let providers: [ModelProvider]?
    let reason: String?
    let pid: Int?
    let library: String?
}
