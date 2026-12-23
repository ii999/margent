import Network
import Observation
import OSLog
import UIKit
import WebKit

/// The reader for one paired desktop: its pinned connection, its web view, and the checks that
/// decide whether the view may show. A session is retired when the reader leaves the desktop or
/// the desktop revokes the phone; a retired session ignores every late callback.
@MainActor
@Observable
final class ReaderSession: NSObject, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    enum Phase: Equatable {
        /// Checking the enrollment before the first load.
        case checking
        /// The view stays hidden until the live stream or a saved reader is ready.
        case loading
        case live
        /// The desktop did not answer; the session retries on its own.
        case unreachable
        case incompatible(UpdateTarget)
        /// A host at the saved endpoint presented another key. The view stays concealed.
        case identityChanged
        /// The phone could not prepare the reader's web view, which no retry by the desktop fixes.
        case failed
    }

    /// How long a host switch waits for the last reading position to be stored.
    static let saveBound: Duration = .seconds(3)
    private static let startupBound: Duration = .seconds(20)
    private static let retryDelay: Duration = .seconds(3)

    private(set) var desktop: PairedDesktop
    private(set) var phase: Phase = .checking
    private(set) var localNetworkDenied = false
    private(set) var webView: WKWebView?
    /// The page's `theme-color`, its paper, which the safe areas around the web view take on.
    private(set) var pageColor: UIColor?
    /// Live library or reader navigation state pushed by the web core for iOS 26+ native chrome.
    private(set) var chromeState: IOSChromeState?
    private(set) var readingDocument = false
    @ObservationIgnored let voiceAudio = VoiceAudio()
    private(set) var supportsSettingsSections = false
    var returnToSettings = false
    /// Active reading and library display preferences synchronized with the web core.
    private(set) var preferences = IOSPreferences()
    /// Whether floating reader toolbars and the bottom pagination capsule are currently shown.
    private(set) var readerChromeVisible = false
    /// A change in fold angle can move the hinge without resizing the web view.
    @ObservationIgnored var chromePlacement = ChromePlacement() {
        didSet {
            if chromePlacement.bar.isReserved != oldValue.bar.isReserved || chromePlacement.hingeGap != oldValue.hingeGap {
                sendChromePlacement()
            }
        }
    }
    /// Called once when the desktop confirms that this phone's enrollment is gone.
    @ObservationIgnored var onRevoked: ((ReaderSession) -> Void)?
    /// Called when the web core's Settings asks for the paired computers.
    @ObservationIgnored var onShowComputers: (() -> Void)?

    @ObservationIgnored var onVerified: ((PairedDesktop) -> PairedDesktop)?
    @ObservationIgnored private let cache: ReadingCache
    @ObservationIgnored private var useSavedReader = true
    @ObservationIgnored private var readerReady = false
    @ObservationIgnored private var connection: PinnedConnection
    @ObservationIgnored private var checkingRoutes = false
    private(set) var findingDesktop = false
    private(set) var streamOffline = false
    @ObservationIgnored private var transport: ReaderTransport?
    @ObservationIgnored private var retired = false
    @ObservationIgnored private var checkTask: Task<Void, Never>?
    @ObservationIgnored private var startupTask: Task<Void, Never>?
    @ObservationIgnored private var chromeAutoHideTask: Task<Void, Never>?
    @ObservationIgnored private var activeReaderKey: String?
    @ObservationIgnored private var routeObservation: NSKeyValueObservation?
    @ObservationIgnored private var colorObservation: NSKeyValueObservation?
    @ObservationIgnored private var pathCheck: NWConnection?

    init(desktop: PairedDesktop) {
        self.desktop = desktop
        cache = ReadingCache(pin: desktop.pin, deviceID: desktop.deviceID)
        connection = PinnedConnection(endpoint: desktop.endpoint, pin: desktop.pin)
        super.init()
    }

    var client: HostClient { HostClient(connection: connection) }

    // MARK: Lifecycle

    func start() {
        guard !retired else { return }
        phase = webView == nil ? .checking : phase
        checkTask?.cancel()
        checkTask = Task { await self.checkBeforeLoad() }
    }

    /// The reader asked to try again, or the app returned to the foreground.
    func retry() {
        guard !retired else { return }
        switch phase {
        case .unreachable, .incompatible, .identityChanged, .failed:
            if webView == nil { phase = .checking }
            start()
        default: break
        }
    }

    /// Keep the current reader alive during recovery. Only a verified route replaces its transport.
    private func reconnect() async -> HostClient.Check {
        guard !checkingRoutes, !retired else { return .unreachable(.cancelled) }
        checkingRoutes = true
        defer {
            checkingRoutes = false
            findingDesktop = false
        }
        var tried = Set<URL>()
        var failure = HostClient.Check.unreachable(nil)
        func attempt(_ url: URL) async -> HostClient.Check? {
            guard !retired, !Task.isCancelled, tried.insert(url).inserted else { return nil }
            let candidate = url == desktop.endpoint ? connection : PinnedConnection(endpoint: url, pin: desktop.pin)
            defer { if candidate !== connection { candidate.invalidate() } }
            let result = await HostClient(connection: candidate).checkSession(
                credential: desktop.credential, timeout: url.port == nil ? 8 : 3)
            guard !retired, !Task.isCancelled else { return .unreachable(.cancelled) }
            switch result {
            case .ready(let routes):
                if connection !== candidate {
                    let old = connection
                    connection = candidate
                    transport?.connection = candidate
                    old.invalidate()
                }
                desktop.endpoint = url
                desktop.routes = routes
                if let onVerified { desktop = onVerified(desktop) }
                return result
            case .revoked, .incompatible: return result
            case .identityChanged, .unreachable:
                if url == desktop.endpoint { failure = result }
                return nil
            }
        }

        for step in desktop.connectionPlan {
            guard !retired, !Task.isCancelled else { return .unreachable(.cancelled) }
            switch step {
            case .saved(let url):
                if let result = await attempt(url) { return result }
            case .discovery:
                guard UIApplication.shared.applicationState != .background else { continue }
                findingDesktop = true
                let candidates = await DesktopDiscovery(pin: desktop.pin).find()
                findingDesktop = false
                for local in candidates {
                    if let result = await attempt(local) { return result }
                }
            }
        }
        return failure
    }

    private func checkBeforeLoad() async {
        // Give a reachable desktop a short head start for a fresh web core. Discovery and
        // domain failover can continue while the saved page is already usable.
        let saved = useSavedReader && webView == nil
        let canRestore = Task { [cache] in saved ? await cache.canRestore() : false }
        let fallback = Task {
            try? await Task.sleep(for: .milliseconds(650))
            guard await canRestore.value, !retired, !Task.isCancelled, phase == .checking, webView == nil else { return }
            await load(cached: true)
        }
        defer { fallback.cancel() }
        while !retired && !Task.isCancelled {
            let result = await reconnect()
            guard !retired, !Task.isCancelled else { return }
            switch result {
            case .ready:
                localNetworkDenied = false
                if phase != .loading && webView == nil { await load(cached: false) }
                else if phase != .live { phase = .loading }
                return
            case .revoked:
                revoke()
                return
            case .incompatible(let target):
                phase = .incompatible(target)
                webView?.isHidden = true
                return
            case .identityChanged:
                phase = .identityChanged
                webView?.isHidden = true
            case .unreachable(let code):
                guard webView == nil, phase != .loading else { return }
                if await canRestore.value, !retired, !Task.isCancelled, phase == .checking {
                    await load(cached: true)
                    return
                }
                phase = .unreachable
                checkLocalNetwork(after: code)
            }
            let waiting = phase
            try? await Task.sleep(for: Self.retryDelay)
            guard phase == waiting, UIApplication.shared.applicationState != .background else { return }
        }
    }

    private func load(cached: Bool) async {
        phase = .loading
        streamOffline = cached
        let transport = ReaderTransport(
            connection: connection, credential: desktop.credential, cache: cache, online: !cached
        ) { [weak self] in
            self?.revoke()
        }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(transport, forURLScheme: ReaderTransport.scheme)
        let content = configuration.userContentController
        content.addScriptMessageHandler(transport, contentWorld: .page, name: "readerSocket")
        content.addScriptMessageHandler(transport, contentWorld: .page, name: "margentReadingCache")
        if cached {
            content.addUserScript(WKUserScript(
                source: "window.__margentOffline = true;",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        content.addScriptMessageHandler(LeakFreeHandler(self), contentWorld: .page, name: "margentConnection")
        content.addScriptMessageHandler(LeakFreeHandler(self), contentWorld: .page, name: "margentVoice")
        if #available(iOS 26.0, *) {
            content.addScriptMessageHandler(LeakFreeHandler(self), contentWorld: .page, name: "margentIOS")
            content.addUserScript(WKUserScript(
                source: "window.__margentIOSChrome = true;",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            ))
        }
        let rules: WKContentRuleList
        do {
            rules = try await Self.blockNetworkRules()
        } catch {
            Self.log.error("Compiling the reader's content rules failed: \(error, privacy: .public)")
            phase = .failed
            return
        }
        guard let script = Self.socketScript else {
            Self.log.error("The application bundle lacks ReaderSocket.js")
            phase = .failed
            return
        }
        guard !retired, phase == .loading, webView == nil else { return }
        content.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.add(rules)

        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isHidden = true
        view.navigationDelegate = self
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        view.scrollView.contentInsetAdjustmentBehavior = .never
        self.transport = transport
        webView = view
        routeObservation = view.observe(\.url, options: [.new]) { [weak self] view, _ in
            MainActor.assumeIsolated { self?.remember(view.url) }
        }
        colorObservation = view.observe(\.themeColor, options: [.new]) { [weak self] view, _ in
            MainActor.assumeIsolated { self?.pageColor = view.themeColor }
        }
        var address = URLComponents(url: ReaderTransport.origin, resolvingAgainstBaseURL: false)!
        address.path = "/"
        address.fragment = ReaderPlace.route(pin: desktop.pin)
        view.load(URLRequest(url: address.url!))
        startupTask?.cancel()
        startupTask = Task {
            try? await Task.sleep(for: cached ? .seconds(6) : Self.startupBound)
            guard !Task.isCancelled, !retired, phase == .loading else { return }
            reload(after: .unreachable)
        }
    }

    /// Discards the web view and starts again from the enrollment check.
    private func reload(after next: Phase) {
        useSavedReader = phase == .live || !streamOffline
        tearDownWebView()
        phase = next
        start()
    }

    private func remember(_ url: URL?) {
        guard !retired, let url, ReaderTransport.isLocal(url) else { return }
        let route = url.fragment(percentEncoded: false)
        readingDocument = route?.hasPrefix("/read/") == true
        if !readingDocument { voiceAudio.stop() }
        ReaderPlace.setRoute(readingDocument ? route : nil, pin: desktop.pin)
    }

    /// Stores the reader's latest position on this desktop before the reader leaves it. Returns
    /// whether the desktop acknowledged the write within the save bound.
    func leave() async -> Bool {
        guard !retired, let webView, let transport else { return true }
        webView.isHidden = true
        let flushed = Task { @MainActor in
            _ = try? await webView.callAsyncJavaScript(
                "await window.margent?.prepareToClose?.()", contentWorld: .page)
        }
        let deadline = ContinuousClock.now + Self.saveBound
        _ = await withTaskGroup(of: Void.self) { group in
            group.addTask { await flushed.value }
            group.addTask { try? await Task.sleep(until: deadline) }
            await group.next()
            group.cancelAll()
        }
        while transport.positionWrite == .pending, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
        return transport.positionWrite == .saved
    }

    func retire() {
        guard !retired else { return }
        retired = true
        checkTask?.cancel()
        startupTask?.cancel()
        stopPathCheck()
        tearDownWebView()
        connection.invalidate()
    }

    private func tearDownWebView() {
        voiceAudio.stop()
        readerReady = false
        startupTask?.cancel()
        chromeAutoHideTask?.cancel()
        chromeAutoHideTask = nil
        activeReaderKey = nil
        readerChromeVisible = false
        readingDocument = false
        routeObservation = nil
        colorObservation = nil
        chromeState = nil
        transport?.invalidate()
        transport = nil
        guard let webView else { return }
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.configuration.userContentController.removeAllScriptMessageHandlers()
        webView.removeFromSuperview()
        self.webView = nil
    }

    private func revoke() {
        guard !retired else { return }
        let handler = onRevoked
        retire()
        handler?(self)
    }

    // MARK: Messages from the web core

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor (Any?, String?) -> Void
    ) {
        guard !retired, let webView, message.webView === webView, message.frameInfo.isMainFrame,
              let frame = message.frameInfo.request.url, ReaderTransport.isLocal(frame)
        else {
            replyHandler(false, nil)
            return
        }
        if message.name == "margentVoice" {
            guard let body = message.body as? [String: Any] else {
                replyHandler(nil, "Invalid voice request.")
                return
            }
            Task { @MainActor [weak self] in
                guard let self, !self.retired, self.webView === webView else {
                    replyHandler(nil, "The reader closed.")
                    return
                }
                let result = await self.voiceAudio.handle(body, in: webView)
                replyHandler(result.0, result.1)
            }
            return
        }
        if message.name == "margentIOS" {
            guard let dict = message.body as? [String: Any] else {
                replyHandler(false, nil)
                return
            }
            if let event = dict["event"] as? String {
                switch event {
                case "showSettings":
                    returnToSettings = true
                    replyHandler(true, nil)
                case "toggleReaderChrome":
                    toggleReaderChrome()
                    replyHandler(true, nil)
                case "hideReaderChrome":
                    hideReaderChrome()
                    replyHandler(true, nil)
                default:
                    replyHandler(false, nil)
                }
                return
            }
            if let nextState = IOSChromeState(message: dict) {
                supportsSettingsSections = dict["settingsSections"] as? Bool == true
                let overlayWasOpen = chromeState?.overlayOpen == true
                if let prefDict = dict["preferences"] as? [String: Any] {
                    preferences.apply(prefDict)
                }
                switch nextState {
                case .library:
                    chromeAutoHideTask?.cancel()
                    chromeAutoHideTask = nil
                    activeReaderKey = nil
                    readerChromeVisible = false
                case .reader(let reader):
                    if reader.overlayOpen {
                        chromeAutoHideTask?.cancel()
                        chromeAutoHideTask = nil
                    } else if reader.ready {
                        let routeKey = webView.url?.fragment(percentEncoded: false) ?? reader.title
                        let key = routeKey.isEmpty ? "__ready__" : routeKey
                        if activeReaderKey != key {
                            activeReaderKey = key
                            hideReaderChrome()
                        } else if overlayWasOpen, readerChromeVisible {
                            // The overlay stopped the timer, and closing it must start it again.
                            scheduleReaderChromeAutoHide(after: .milliseconds(3500))
                        }
                    }
                }
                chromeState = nextState
                replyHandler(true, nil)
            } else {
                replyHandler(false, nil)
            }
            return
        }
        switch message.body as? String {
        case "authorize":
            Task { replyHandler(await authorize(), nil) }
        case "cached":
            readerReady = true
            if let transport { Task { await transport.commitReader() } }
            if streamOffline { revealReader() }
            replyHandler(true, nil)
        case "live":
            streamOffline = false
            transport?.online = true
            revealReader()
            replyHandler(true, nil)
        case "offline":
            streamOffline = true
            transport?.online = false
            if readerReady { revealReader() }
            replyHandler(true, nil)
        case "revoked":
            replyHandler(false, nil)
            Task { await confirmRevocation() }
        case "computers":
            onShowComputers?()
            replyHandler(true, nil)
        default:
            replyHandler(false, "Unknown reader connection event.")
        }
    }

    private func revealReader() {
        guard phase == .loading, let webView else { return }
        startupTask?.cancel()
        phase = .live
        sendChromePlacement()
        pageColor = webView.themeColor
        webView.isHidden = false
    }

    /// Runs before each event-stream attempt. A WebSocket upgrade failure cannot tell the web
    /// core that the desktop answered 401, so the shell checks the enrollment over HTTPS.
    private func authorize() async -> Bool {
        guard UIApplication.shared.applicationState != .background else { return false }
        let result = await reconnect()
        guard !retired else { return false }
        switch result {
        case .ready:
            transport?.online = true
            localNetworkDenied = false
            if phase != .live && phase != .loading { phase = .loading }
            return UIApplication.shared.applicationState != .background
        case .revoked:
            revoke()
        case .incompatible(let target):
            phase = .incompatible(target)
            webView?.isHidden = true
        case .identityChanged:
            phase = .identityChanged
            webView?.isHidden = true
        case .unreachable(let code):
            checkLocalNetwork(after: code)
        }
        return false
    }

    /// The revocation close code arrives on the event stream; the HTTPS check confirms it so that
    /// a stray close code cannot discard a credential.
    private func confirmRevocation() async {
        if await client.checkSession(credential: desktop.credential) == .revoked { revoke() }
    }

    // MARK: Native iOS chrome commands

    func toggleReaderChrome() {
        chromeAutoHideTask?.cancel()
        chromeAutoHideTask = nil
        if readerChromeVisible {
            readerChromeVisible = false
        } else {
            readerChromeVisible = true
            scheduleReaderChromeAutoHide(after: .milliseconds(5500))
        }
    }

    func hideReaderChrome() {
        chromeAutoHideTask?.cancel()
        chromeAutoHideTask = nil
        if readerChromeVisible {
            readerChromeVisible = false
        }
    }

    func keepReaderChromeAlive(after delay: Duration = .milliseconds(5500)) {
        readerChromeVisible = true
        scheduleReaderChromeAutoHide(after: delay)
    }

    func cancelReaderChromeAutoHide() {
        chromeAutoHideTask?.cancel()
        chromeAutoHideTask = nil
    }

    private func scheduleReaderChromeAutoHide(after delay: Duration) {
        chromeAutoHideTask?.cancel()
        chromeAutoHideTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled, !self.retired else { return }
            if case .reader(let reader) = self.chromeState, !reader.overlayOpen {
                self.readerChromeVisible = false
            }
        }
    }

    func dispatchAction(_ action: [String: Any]) {
        guard !retired, let webView,
              JSONSerialization.isValidJSONObject(action),
              let data = try? JSONSerialization.data(withJSONObject: action),
              let json = String(data: data, encoding: .utf8)
        else { return }
        webView.evaluateJavaScript("window.margent?.dispatchAction?.(\(json))") { _, _ in }
    }

    func applyPreferences(_ changes: [String: Any]) {
        preferences.apply(changes)
        guard !retired, let webView,
              JSONSerialization.isValidJSONObject(changes),
              let data = try? JSONSerialization.data(withJSONObject: changes),
              let json = String(data: data, encoding: .utf8)
        else { return }
        webView.evaluateJavaScript("window.margent?.applyPreferences?.(\(json))") { _, _ in }
    }

    private func sendChromePlacement() {
        guard !retired, let webView else { return }
        let reserved = chromePlacement.bar.isReserved
        let gap = Int(chromePlacement.hingeGap)
        webView.evaluateJavaScript("window.margent?.setBarsReserved?.(\(reserved), \(gap))") { _, _ in }
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if ReaderTransport.isLocal(url), action.targetFrame?.isMainFrame != false { return .allow }
        if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme) {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async -> (
        URLSession.AuthChallengeDisposition, URLCredential?
    ) {
        (.cancelAuthenticationChallenge, nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        guard webView === self.webView, !retired, phase != .live else { return }
        reload(after: .unreachable)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, !retired else { return }
        reload(after: .checking)
    }

    // MARK: Local network permission

    /// An offline error alone cannot distinguish Wi-Fi loss from a denied Local Network
    /// permission; a direct connection attempt reports the denial.
    private func checkLocalNetwork(after code: URLError.Code?) {
        guard connection.pairingVersion == MobileVersions.pairing,
              code == .notConnectedToInternet || code == .cannotConnectToHost || code == .timedOut,
              pathCheck == nil, let host = connection.endpoint.bareHost,
              let port = connection.endpoint.port.flatMap(UInt16.init(exactly:)).flatMap(NWEndpoint.Port.init(rawValue:))
        else { return }
        let probe = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
        pathCheck = probe
        probe.stateUpdateHandler = { [weak self, weak probe] state in
            Task { @MainActor in
                guard let self, let probe, self.pathCheck === probe else { return }
                switch state {
                case .waiting:
                    self.localNetworkDenied = probe.currentPath?.unsatisfiedReason == .localNetworkDenied
                case .ready:
                    self.localNetworkDenied = false
                case .failed, .cancelled: break
                default: return
                }
                self.stopPathCheck()
            }
        }
        probe.start(queue: .main)
        Task {
            try? await Task.sleep(for: .seconds(3))
            if pathCheck === probe { stopPathCheck() }
        }
    }

    private func stopPathCheck() {
        pathCheck?.stateUpdateHandler = nil
        pathCheck?.cancel()
        pathCheck = nil
    }

    // MARK: Shared resources

    private static let socketScript: String? = Bundle.main.url(forResource: "ReaderSocket", withExtension: "js")
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    /// Blocks every network load from the page; the reader reaches its desktop only through the
    /// `margent-reader` scheme and the native event-stream bridge.
    /// Content-blocker URL filters accept no alternation, so each scheme family has its own rule.
    private static func blockNetworkRules() async throws -> WKContentRuleList {
        let filters = ["^https?:", "^wss?:", "^ftp:", "^file:"]
        let rules = filters.map { #"{"trigger":{"url-filter":"\#($0)"},"action":{"type":"block"}}"# }
        let list = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "margent-reader-confinement", encodedContentRuleList: "[" + rules.joined(separator: ",") + "]")
        guard let list else { throw CocoaError(.featureUnsupported) }
        return list
    }

    private static let log = Logger(subsystem: "app.margent.Margent", category: "reader")
}

/// Script message handlers are retained by the content controller; this indirection keeps the
/// session collectable once it is retired.
@MainActor
private final class LeakFreeHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: (any WKScriptMessageHandlerWithReply)?
    init(_ target: any WKScriptMessageHandlerWithReply) { self.target = target }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor (Any?, String?) -> Void
    ) {
        guard let target else {
            replyHandler(false, nil)
            return
        }
        target.userContentController(controller, didReceive: message, replyHandler: replyHandler)
    }
}
