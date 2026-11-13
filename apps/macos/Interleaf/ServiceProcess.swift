import Foundation
import os

/// The address at which a running service accepts the web view.
struct ServiceEndpoint: Sendable, Equatable {
    let port: Int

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

    var errorDescription: String? {
        switch self {
        case .missingBundledFile(let path):
            "The application is missing a file it needs to run the service: \(path)."
        case .launchFailed(let cause):
            "The service could not be started: \(cause)"
        case .exitedBeforeReady(let status):
            "The service stopped while starting (exit status \(status))."
        case .unexpectedOutput:
            "The service did not report the port it listens on."
        case .timedOut:
            "The service did not report the port it listens on in time."
        }
    }
}

/// One run of the service as a child process of the shell.
///
/// The shell writes one JSON line with the launch secret and the web core's location
/// to the child's standard input and keeps the pipe open; closing it asks the service
/// to shut down. The child answers on standard output with a JSON line that names its
/// port, and writes its log to standard error, which the shell forwards to the unified
/// log. The secret never appears in the child's arguments or environment.
final class ServiceProcess {
    /// Called once when the service exits after it became ready, unless `stop()` asked it to.
    var onUnexpectedExit: ((Int32) -> Void)?

    private static let readinessTimeout: Duration = .seconds(15)
    private static let shutdownGracePeriod: Duration = .seconds(3)

    private let bundle: ServiceBundle
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let errors = Pipe()
    private let logger = Logger(subsystem: Logging.subsystem, category: "service")

    private var readiness: CheckedContinuation<ServiceEndpoint, any Error>?
    private var readinessTimer: Task<Void, Never>?
    private var isReady = false
    private var isStopping = false
    private var hasExited = false

    init(bundle: ServiceBundle) {
        self.bundle = bundle
    }

    var processIdentifier: Int32 { process.processIdentifier }

    /// Starts the child and returns once it reports the port it listens on.
    func start(secret: LaunchSecret) async throws -> ServiceEndpoint {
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
            webRoot: bundle.webRoot.path(percentEncoded: false)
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

    /// Asks the service to shut down by closing its standard input, and ends the process
    /// if it is still running after a grace period.
    func stop() async {
        isStopping = true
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

    private func receive(line: String) {
        guard let continuation = readiness else {
            logger.notice("Service output: \(line, privacy: .public)")
            return
        }
        guard
            let event = try? JSONDecoder().decode(ListeningEvent.self, from: Data(line.utf8)),
            event.event == "listening",
            (1...65535).contains(event.port)
        else {
            failReadiness(.unexpectedOutput)
            return
        }
        readiness = nil
        readinessTimer?.cancel()
        isReady = true
        logger.notice("The service is listening on port \(event.port, privacy: .public)")
        continuation.resume(returning: ServiceEndpoint(port: event.port))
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
private struct LaunchConfiguration: Encodable {
    let secret: String
    let webRoot: String
}

/// The line the service writes to standard output once it accepts connections.
private struct ListeningEvent: Decodable {
    let event: String
    let port: Int
}
