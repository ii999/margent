import Foundation
import os

/// A version of the application: three numbers, compared part by part.
nonisolated struct ReleaseVersion: Comparable, CustomStringConvertible, Sendable {
    let major: Int
    let minor: Int
    let patch: Int

    /// Reads `1.2.3`, or a tag such as `v1.2.3` when `tag` is true: three numbers of up to five
    /// digits without leading zeros, the grammar `scripts/check-release.mjs` also checks. Anything
    /// else, such as a prerelease suffix, is not a version.
    init?(_ text: String, tag: Bool = false) {
        var text = Substring(text)
        if tag {
            guard text.first == "v" else { return nil }
            text = text.dropFirst()
        }
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        var numbers: [Int] = []
        for part in parts {
            guard
                !part.isEmpty, part.count <= 5, part.allSatisfy({ $0.isASCII && $0.isNumber }),
                part == "0" || part.first != "0", let number = Int(part)
            else { return nil }
            numbers.append(number)
        }
        (major, minor, patch) = (numbers[0], numbers[1], numbers[2])
    }

    var description: String { "\(major).\(minor).\(patch)" }

    static func < (lhs: ReleaseVersion, rhs: ReleaseVersion) -> Bool {
        (lhs.major, lhs.minor, lhs.patch) < (rhs.major, rhs.minor, rhs.patch)
    }
}

/// A published release that is newer than the running application.
nonisolated struct AvailableUpdate: Equatable, Sendable {
    let version: ReleaseVersion
    let current: ReleaseVersion
    /// The release's page on GitHub, built from the repository and the validated tag.
    let url: URL

    /// The value the web core receives.
    var message: [String: Any] {
        ["version": version.description, "current": current.description, "url": url.absoluteString]
    }
}

/// Asks GitHub whether a release newer than the running application exists, at launch and every
/// 24 hours while the check is switched on. The request carries nothing from the library or the
/// device: it names the repository and the application's version and nothing else.
final class UpdateCheck {
    private static let interval: TimeInterval = 24 * 60 * 60
    private static let dismissedKey = "dismissedUpdate"

    /// Called when the update the reader should see changes.
    var onChange: ((AvailableUpdate?) -> Void)?

    private let logger = Logger(subsystem: Logging.subsystem, category: "update")
    private let repository: String?
    private let current: ReleaseVersion?
    private let api: URL
    private let session: URLSession
    private var found: AvailableUpdate?
    private var timer: Timer?
    private var running: Task<Void, Never>?

    init(bundle: Bundle = .main) {
        let repository = bundle.object(forInfoDictionaryKey: "InterleafReleaseRepository") as? String
        self.repository = repository.flatMap { Self.isRepository($0) ? $0 : nil }
        current = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
            .flatMap { ReleaseVersion($0) }
        api = Self.releasesAPI()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration)
    }

    /// The update the notice shows: the newest release found, unless the reader dismissed it.
    var visible: AvailableUpdate? {
        guard DevicePreferences.updateCheck, let found else { return nil }
        let dismissed = UserDefaults.standard.string(forKey: Self.dismissedKey).flatMap { ReleaseVersion($0) }
        if let dismissed, found.version <= dismissed { return nil }
        return found
    }

    /// Checks now and every 24 hours while the check is switched on; stops while it is off.
    func apply() {
        if DevicePreferences.updateCheck {
            guard timer == nil else { return }
            check()
            let timer = Timer(timeInterval: Self.interval, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.check() }
            }
            RunLoop.main.add(timer, forMode: .common)
            self.timer = timer
        } else {
            timer?.invalidate()
            timer = nil
            running?.cancel()
            running = nil
            onChange?(nil)
        }
    }

    /// Hides the notice of `version` and of every older release.
    func dismiss(_ version: String) {
        guard let version = ReleaseVersion(version) else { return }
        UserDefaults.standard.set(version.description, forKey: Self.dismissedKey)
        onChange?(visible)
    }

    private func check() {
        guard let repository, let current, running == nil else {
            if repository == nil || current == nil {
                logger.error("The update check has no valid repository or application version.")
            }
            return
        }
        let url = api.appending(path: "repos/\(repository)/releases/latest")
        var request = URLRequest(url: url)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        request.setValue("Interleaf/\(current)", forHTTPHeaderField: "User-Agent")
        // URLSession would otherwise send the reader's preferred languages.
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
        logger.info("Checking for a newer release of \(repository, privacy: .public).")
        running = Task { [weak self, session, logger] in
            // The check may have been switched off since the task was made.
            guard DevicePreferences.updateCheck, !Task.isCancelled else { return }
            let outcome = await Self.fetch(request, session: session, logger: logger, repository: repository, current: current)
            guard let self, !Task.isCancelled else { return }
            self.running = nil
            guard DevicePreferences.updateCheck else { return }
            switch outcome {
            case .newer(let update):
                self.found = update
            case .noNewer:
                // A release that was withdrawn is no longer offered.
                self.found = nil
            case .failed:
                // A failed check says nothing about the release found before.
                break
            }
            self.onChange?(self.visible)
        }
    }

    private enum Outcome: Sendable {
        case newer(AvailableUpdate)
        case noNewer
        case failed
    }

    /// What GitHub reports about the latest release. A redirect is not followed, so the request
    /// reaches no address but the one it names.
    nonisolated private static func fetch(
        _ request: URLRequest,
        session: URLSession,
        logger: Logger,
        repository: String,
        current: ReleaseVersion
    ) async -> Outcome {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request, delegate: NoRedirects())
        } catch {
            logger.error("The update check failed: \(error.localizedDescription, privacy: .public)")
            return .failed
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        // GitHub answers 404 when the repository has no published release, such as after the
        // only one was withdrawn.
        if status == 404 {
            logger.info("The update check found no published release.")
            return .noNewer
        }
        guard status == 200 else {
            logger.error("The update check was answered with status \(status, privacy: .public).")
            return .failed
        }
        guard
            let release = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let tag = release["tag_name"] as? String,
            let version = ReleaseVersion(tag, tag: true)
        else {
            logger.error("The update check's answer names no release version.")
            return .failed
        }
        guard version > current else { return .noNewer }
        // The tag has the canonical form ReleaseVersion accepts, so it names the release exactly.
        guard let url = URL(string: "https://github.com/\(repository)/releases/tag/\(tag)") else { return .failed }
        return .newer(AvailableUpdate(version: version, current: current, url: url))
    }

    /// `owner/name` with the characters GitHub allows in both.
    nonisolated private static func isRepository(_ text: String) -> Bool {
        let parts = text.split(separator: "/", omittingEmptySubsequences: false)
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.")
        return parts.count == 2
            && parts.allSatisfy { !$0.isEmpty && $0.count <= 100 && $0 != "." && $0 != ".." }
            && parts.allSatisfy { $0.unicodeScalars.allSatisfy(allowed.contains) }
    }

    /// GitHub's interface; a Debug build reads another base address from `INTERLEAF_RELEASES_API`
    /// so that its acceptance can answer the check from a local server.
    nonisolated private static func releasesAPI() -> URL {
        #if DEBUG
            if let address = ProcessInfo.processInfo.environment["INTERLEAF_RELEASES_API"],
               let url = URL(string: address), url.scheme == "http" || url.scheme == "https"
            {
                return url
            }
        #endif
        return URL(string: "https://api.github.com/")!
    }
}

/// Refuses every redirect of the update check's request.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    nonisolated func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
