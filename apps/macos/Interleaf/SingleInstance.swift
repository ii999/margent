import AppKit
import os

/// The lock that lets one copy of the app run per user. A second copy could not use the library,
/// whose lock the running service holds, and its start would race the running copy over the
/// model endpoints and keys, which both copies read and write in the same user defaults and
/// Keychain. The lock is taken before anything reads those settings.
enum SingleInstance {
    enum Outcome {
        /// This copy holds the lock for the rest of its run.
        case acquired
        /// Another copy holds the lock.
        case held
        /// The lock file could not be created or opened, with the reason.
        case failed(String)
    }

    private static let logger = Logger(subsystem: Logging.subsystem, category: "shell")
    /// Open for the life of the process; the system releases the lock when the process ends.
    nonisolated(unsafe) private static var descriptor: Int32 = -1

    static func acquire() -> Outcome {
        let folder = URL.applicationSupportDirectory.appending(path: "Interleaf", directoryHint: .isDirectory)
        let file = folder.appending(path: "app.lock")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            logger.error("The app lock's folder could not be created: \(error.localizedDescription, privacy: .public)")
            return .failed(error.localizedDescription)
        }
        let fd = open(file.path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            let reason = String(cString: strerror(errno))
            logger.error("The app lock could not be opened: \(reason, privacy: .public)")
            return .failed(reason)
        }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            let error = errno
            close(fd)
            if error == EWOULDBLOCK { return .held }
            let reason = String(cString: strerror(error))
            logger.error("The app lock could not be taken: \(reason, privacy: .public)")
            return .failed(reason)
        }
        descriptor = fd
        return .acquired
    }

    /// Brings the copy that holds the lock to the front.
    static func activateRunningCopy() {
        guard let identifier = Bundle.main.bundleIdentifier else { return }
        let current = ProcessInfo.processInfo.processIdentifier
        NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
            .first { $0.processIdentifier != current }?
            .activate()
    }

    /// Tells the reader that the app cannot start because its lock is unavailable. Without the
    /// lock no setting may be read, so the alert is in the system's language.
    static func showFailure(_ reason: String) {
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = Localized.systemString("alert.lockFailed.title")
        alert.informativeText = Localized.systemString(
            "alert.lockFailed.body",
            URL.applicationSupportDirectory.appending(path: "Interleaf").path,
            reason
        )
        alert.addButton(withTitle: Localized.systemString("alert.quit"))
        alert.runModal()
    }
}
