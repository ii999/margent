import AppKit
import os

/// The lock that lets one copy of the app run per user. A second copy could not use the library,
/// whose lock the running service holds, and its start would race the running copy over the
/// model endpoints and keys, which both copies read and write in the same user defaults and
/// Keychain.
enum SingleInstance {
    private static let logger = Logger(subsystem: Logging.subsystem, category: "shell")
    /// Open for the life of the process; the system releases the lock when the process ends.
    nonisolated(unsafe) private static var descriptor: Int32 = -1

    /// Takes the lock, or returns false when another copy holds it. When the lock file cannot be
    /// opened, the copy runs, because refusing to start would leave the reader without the app;
    /// the failure is logged.
    static func acquire() -> Bool {
        let folder = URL.applicationSupportDirectory.appending(path: "Interleaf", directoryHint: .isDirectory)
        let file = folder.appending(path: "app.lock")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            logger.error("The app lock's folder could not be created: \(error.localizedDescription, privacy: .public)")
            return true
        }
        let fd = open(file.path, O_RDWR | O_CREAT | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            logger.error("The app lock could not be opened: errno \(errno, privacy: .public)")
            return true
        }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)
            return false
        }
        descriptor = fd
        return true
    }

    /// Brings the copy that holds the lock to the front.
    static func activateRunningCopy() {
        guard let identifier = Bundle.main.bundleIdentifier else { return }
        let current = ProcessInfo.processInfo.processIdentifier
        NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
            .first { $0.processIdentifier != current }?
            .activate()
    }
}
