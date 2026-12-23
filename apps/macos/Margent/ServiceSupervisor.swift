import Foundation
import os

/// Starts the service, restarts it when it exits unexpectedly, and stops it on request.
///
/// Every start uses a new launch secret, and the operating system assigns a new port,
/// so each `ready` event carries what the web view needs to reach that run.
final class ServiceSupervisor {
    enum Event {
        case ready(ServiceEndpoint, LaunchSecret)
        case unavailable
        case failed(any Error)
    }

    /// Restarts are allowed while fewer than `maximumRecentStarts` starts happened
    /// within `restartWindow`; a service that keeps exiting is reported as failed.
    private static let maximumRecentStarts = 4
    private static let restartWindow: Duration = .seconds(60)

    private let onEvent: (Event) -> Void
    private let logger = Logger(subsystem: Logging.subsystem, category: "supervisor")
    private var current: ServiceProcess?
    private var recentStarts: [ContinuousClock.Instant] = []
    private var isStopping = false
    /// Counts the credential reads started, so that a read that finishes after a later one
    /// started does not replace the later one's credentials.
    private var credentialReads = 0

    init(onEvent: @escaping (Event) -> Void) {
        self.onEvent = onEvent
        NotificationCenter.default.addObserver(
            forName: DesktopCredentials.didChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                Task { await self.sendCredentials() }
            }
        }
    }

    /// Hands the running service the credentials the reader agreed to use.
    private func sendCredentials() async {
        credentialReads += 1
        let read = credentialReads
        let handover = await DesktopCredentials.shared.handover()
        guard read == credentialReads else { return }
        current?.send(credentials: handover.credentials, agreed: handover.agreed, endpoints: handover.endpoints)
    }

    func start() {
        Task { await launch() }
    }

    func stop() async {
        isStopping = true
        onEvent(.unavailable)
        await current?.stop()
        current = nil
    }

    private func launch() async {
        guard !isStopping else { return }
        let now = ContinuousClock.now
        forgetStarts(before: now)
        recentStarts.append(now)

        var startedProcess: ServiceProcess?
        do {
            let bundle = try ServiceBundle.locate()
            let secret = try LaunchSecret.generate()
            let dataFolder = try Self.dataFolder()
            let process = ServiceProcess(bundle: bundle)
            startedProcess = process
            process.onUnexpectedExit = { [weak self, weak process] status in
                guard let self, let process else { return }
                self.serviceExited(process: process, status: status)
            }
            current = process
            let endpoint = try await process.start(secret: secret, dataFolder: dataFolder)
            // Do not announce readiness if shutdown began or this child already exited while
            // the startup continuation was resuming.
            guard !isStopping, current === process, !process.hasExited else { return }
            // The web view opens without waiting for the keys; the service tells it when they
            // arrive.
            onEvent(.ready(endpoint, secret))
            await sendCredentials()
        } catch {
            if let startedProcess, current === startedProcess {
                current = nil
            }
            guard !isStopping else { return }
            logger.error("The service could not be started: \(error.localizedDescription, privacy: .public)")
            onEvent(.failed(error))
        }
    }

    /// Drops the starts that lie outside the restart window ending at `now`.
    private func forgetStarts(before now: ContinuousClock.Instant) {
        recentStarts.removeAll { now - $0 >= Self.restartWindow }
    }

    /// The installation's data folder, `~/Library/Application Support/Margent`, created if
    /// it is missing.
    private static func dataFolder() throws -> URL {
        let folder = DataFolder.url
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    private func serviceExited(process: ServiceProcess, status: Int32) {
        guard current === process else { return }
        current = nil
        onEvent(.unavailable)
        guard !isStopping else { return }
        forgetStarts(before: .now)
        if recentStarts.count >= Self.maximumRecentStarts {
            logger.error("The service exited with status \(status, privacy: .public) and has exited too often to restart")
            onEvent(.failed(ServiceSupervisorError.keepsExiting(status: status)))
            return
        }
        logger.notice("The service exited with status \(status, privacy: .public); restarting it")
        start()
    }
}

enum ServiceSupervisorError: Error, LocalizedError {
    case keepsExiting(status: Int32)

    var errorDescription: String? {
        switch self {
        case .keepsExiting(let status):
            Localized.string("error.keepsExiting", Int(status))
        }
    }
}

enum Logging {
    nonisolated static let subsystem = Bundle.main.bundleIdentifier ?? "app.margent.Margent"
}
