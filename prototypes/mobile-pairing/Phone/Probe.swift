import AVFoundation
import Network
import UIKit
import VisionKit
import WebKit

@main
final class ProbeApp: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Reader", sessionRole: session.role)
        config.delegateClass = ReaderScene.self
        return config
    }
}

final class ReaderScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    let probe = ReaderProbe()
    func scene(
        _ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions
    ) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = probe
        window.makeKeyAndVisible()
        self.window = window
    }
    func sceneWillResignActive(_ scene: UIScene) { probe.pause() }
    func sceneDidBecomeActive(_ scene: UIScene) { probe.resume() }
}

private struct Enrollment: Decodable {
    let credential: String
    let sourceId: String
    let secondPort: Int
    var test: String
}
private struct SessionCheck: Decodable { let test: String }

@MainActor
final class ReaderProbe: UIViewController, WKNavigationDelegate, WKScriptMessageHandler,
    DataScannerViewControllerDelegate, WKScriptMessageHandlerWithReply
{
    private let status = UILabel()
    private let scan = UIButton(type: .system)
    private let networkSettings = UIButton(type: .system)
    private var pathCheck: NWConnection?
    private var web: WKWebView?
    private var transport: ReaderTransport?
    private var trust: Trust?
    private var session: URLSession?
    private var enrolled: Enrollment?
    private var epoch = 0
    private var task: Task<Void, Never>?
    private var startupDeadline: Task<Void, Never>?
    private let identityChangedMessage = "Desktop identity changed. Check the pairing code."
    private var identityMismatch = false
    private var ready = false
    private var active = false
    private var scanning = false
    private var needPair = false
    private var now: Double { ProcessInfo.processInfo.systemUptime }

    private func note(_ event: String) {
        let line = String(format: "%.3f %@", now, event)
        print(line)
        let file = URL.documentsDirectory.appendingPathComponent("events.txt")
        do {
            if !FileManager.default.fileExists(atPath: file.path) { try Data().write(to: file) }
            let handle = try FileHandle(forWritingTo: file)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: Data((line + "\n").utf8))
        } catch { print("Cannot record probe event.") }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.numberOfLines = 0
        status.text = "Scan the Mac pairing code."
        scan.setTitle("Scan pairing code", for: .normal)
        scan.addTarget(self, action: #selector(startScan), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [status, scan])
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        var settings = UIButton.Configuration.tinted()
        settings.title = "Open Settings"
        settings.subtitle = "Turn on Local Network, then return to this app."
        settings.titleAlignment = .center
        networkSettings.configuration = settings
        networkSettings.addTarget(self, action: #selector(openSettings), for: .touchUpInside)
        networkSettings.isHidden = true
        networkSettings.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(networkSettings)
        NSLayoutConstraint.activate([
            networkSettings.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            networkSettings.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            networkSettings.widthAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.widthAnchor, constant: -24),
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -36),
        ])
    }

    @objc private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }

    private func stopPathCheck() {
        pathCheck?.stateUpdateHandler = nil
        pathCheck?.cancel()
        pathCheck = nil
    }

    private func resetNetworkHelp() {
        stopPathCheck()
        networkSettings.isHidden = true
    }

    // A URLSession offline error alone cannot distinguish Wi-Fi loss from a privacy denial.
    private func checkLocalNetwork(after error: Error, endpoint: URL) {
        guard active, (error as? URLError)?.code == .notConnectedToInternet,
            networkSettings.isHidden, pathCheck == nil, let host = endpoint.host,
            let port = endpoint.port.flatMap(UInt16.init(exactly:)).flatMap(NWEndpoint.Port.init(rawValue:))
        else { return }
        let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
        pathCheck = connection
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            Task { @MainActor in
                guard let self, let connection, self.pathCheck === connection else { return }
                switch state {
                case .waiting:
                    if connection.currentPath?.unsatisfiedReason == .localNetworkDenied {
                        self.status.text = "Local Network access is off for Margent Pairing Probe."
                        self.networkSettings.isHidden = false
                        self.view.bringSubviewToFront(self.networkSettings)
                        self.note("local network permission denied")
                    }
                case .ready, .failed, .cancelled: break
                default: return
                }
                self.stopPathCheck()
            }
        }
        connection.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak connection] in
            guard let self, let connection, self.pathCheck === connection else { return }
            self.stopPathCheck()
        }
    }

    @objc private func startScan() {
        if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
            Task {
                if await AVCaptureDevice.requestAccess(for: .video) {
                    startScan()
                } else {
                    status.text = "Allow camera access in Settings to scan the pairing code."
                }
            }
            return
        }
        guard DataScannerViewController.isSupported, DataScannerViewController.isAvailable else {
            status.text = "Camera unavailable. Check camera permission in Settings."
            return
        }
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])])
        scanner.delegate = self
        scanning = true
        present(scanner, animated: true) {
            do { try scanner.startScanning() } catch {
                scanner.dismiss(animated: true)
                self.scanning = false
                self.status.text = "Cannot start camera."
            }
        }
    }

    func dataScanner(
        _ scanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
        allItems: [RecognizedItem]
    ) {
        guard scanning else { return }
        for case .barcode(let barcode) in addedItems {
            guard let payload = barcode.payloadStringValue else { continue }
            scanning = false
            scanner.stopScanning()
            scanner.dismiss(animated: true) { self.accept(Data(payload.utf8)) }
            break
        }
    }

    func resume() {
        active = true
        #if targetEnvironment(simulator) || PAIRING_TEST_INPUT
            let control = FileManager.default.temporaryDirectory.appendingPathComponent(
                "control.txt")
            if let text = try? String(contentsOf: control, encoding: .utf8),
                let url = URL(string: text), url.scheme == "https"
            {
                try? FileManager.default.removeItem(at: control)
                Task {
                    let config = URLSessionConfiguration.ephemeral
                    config.httpCookieStorage = nil
                    config.urlCredentialStorage = nil
                    let session = URLSession(configuration: config)
                    defer { session.invalidateAndCancel() }
                    do {
                        let (_, response) = try await session.data(from: url)
                        note(
                            "default trust control HTTP "
                                + String((response as? HTTPURLResponse)?.statusCode ?? 0))
                    } catch {
                        note("default trust control failed " + String((error as NSError).code))
                    }
                }
                return
            }
            // A simulator or explicitly built diagnostic binary can consume the host's QR fixture once.
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("pair.json")
            if let data = try? Data(contentsOf: file) {
                do {
                    try FileManager.default.removeItem(at: file)
                    accept(data)
                } catch { status.text = "Cannot consume the simulator pairing code." }
                return
            }
        #endif
        if identityMismatch {
            status.text = identityChangedMessage
            return
        }
        if let web, ready {
            web.isHidden = false
        } else if trust != nil, !scanning {
            connect()
        }
    }

    private func accept(_ data: Data) {
        do {
            let code = try JSONDecoder().decode(PairingCode.self, from: data)
            try code.validate()
            resetNetworkHelp()
            clear()
            enrolled = nil
            needPair = true
            identityMismatch = false
            let delegate = Trust(code) { [weak self] rejected in
                Task { @MainActor in
                    guard let self, self.trust === rejected else { return }
                    self.note("native TLS pin mismatch")
                    self.identityMismatch = true
                    self.web?.isHidden = true
                    self.status.text = self.identityChangedMessage
                }
            }
            trust = delegate
            session?.invalidateAndCancel()
            let config = URLSessionConfiguration.ephemeral
            config.urlCache = nil
            config.httpCookieStorage = nil
            config.urlCredentialStorage = nil
            config.timeoutIntervalForRequest = 4
            session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            connect()
        } catch { status.text = "Invalid pairing code." }
    }

    private func clear() {
        stopPathCheck()
        startupDeadline?.cancel()
        startupDeadline = nil
        transport?.invalidate()
        transport = nil
        epoch += 1
        task?.cancel()
        task = nil
        if let web {
            web.isHidden = true
            web.stopLoading()
            web.navigationDelegate = nil
            web.configuration.userContentController.removeScriptMessageHandler(
                forName: "margentConnection", contentWorld: .page)
            web.configuration.userContentController.removeScriptMessageHandler(forName: "probe")
            web.removeFromSuperview()
            self.web = nil
        }
        if ready { note("reader cleared") }
        ready = false
    }

    func pause() {
        stopPathCheck()
        active = false
        if ready {
            web?.isHidden = true
        } else {
            clear()
        }
        status.text = "Reader hidden."
    }

    private func retry(_ reason: String) {
        clear()
        status.text = reason
        note(reason)
        guard active, enrolled != nil else { return }
        task = Task {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            if active { connect() }
        }
    }

    private func connect() {
        guard active, let trust, let session, needPair || enrolled != nil else { return }
        clear()
        let generation = epoch
        status.text = needPair ? "Pairing…" : "Checking connection…"
        task = Task {
            do {
                let pairing = needPair
                var request = URLRequest(
                    url: trust.code.origin.appendingPathComponent(pairing ? "pair" : "session"))
                request.httpMethod = pairing ? "POST" : "GET"
                let token = pairing ? trust.code.secret : enrolled!.credential
                request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
                let (data, response) = try await session.data(for: request)
                guard generation == epoch else { return }
                resetNetworkHelp()
                let http = (response as? HTTPURLResponse)?.statusCode
                if http == 401 || (pairing && http == 403) {
                    if pairing {
                        endEnrollment()
                        status.text = "Scan a fresh pairing code."
                        note("pairing required")
                    } else {
                        revoke()
                    }
                    return
                }
                guard http == 200 else { throw URLError(.badServerResponse) }
                if pairing {
                    enrolled = try JSONDecoder().decode(Enrollment.self, from: data)
                    needPair = false
                    note("pair accepted")
                } else {
                    enrolled?.test = try JSONDecoder().decode(SessionCheck.self, from: data).test
                }
                guard let enrollment = enrolled else { return }
                try await loadReader(trust, enrollment, generation)
            } catch {
                guard epoch == generation, !identityMismatch else { return }
                if (error as? URLError)?.code == .notConnectedToInternet {
                    retry("Cannot reach the desktop. Check that both devices are on the same network.")
                    checkLocalNetwork(after: error, endpoint: trust.code.origin)
                } else {
                    retry("Connection unavailable (" + String((error as NSError).code) + ").")
                }
            }
        }
    }

    private func loadReader(_ trust: Trust, _ enrollment: Enrollment, _ generation: Int)
        async throws
    {
        let origin = trust.code.origin
        if enrollment.test == "port", let session {
            var redirect = URLRequest(url: origin.appendingPathComponent("alternate"))
            redirect.setValue(
                "Bearer " + enrollment.credential, forHTTPHeaderField: "Authorization")
            let (_, response) = try await session.data(for: redirect)
            guard generation == epoch else { return }
            note("native redirect HTTP " + String((response as? HTTPURLResponse)?.statusCode ?? 0))
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        guard let session else { throw URLError(.cancelled) }
        let transport = ReaderTransport(code: trust.code, sourceID: enrollment.sourceId, credential: enrollment.credential, session: session) { [weak self] in
            guard let self, self.epoch == generation else { return }
            self.revoke()
        }
        config.setURLSchemeHandler(transport, forURLScheme: ReaderTransport.scheme)
        config.userContentController.addScriptMessageHandler(transport, contentWorld: .page, name: "readerSocket")
        guard let script = Bundle.main.url(forResource: "ReaderSocket", withExtension: "js") else {
            throw URLError(.fileDoesNotExist)
        }
        config.userContentController.addUserScript(WKUserScript(source: try String(contentsOf: script, encoding: .utf8),
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let rules = #"[{"trigger":{"url-filter":"^http"},"action":{"type":"block"}},{"trigger":{"url-filter":"^ws"},"action":{"type":"block"}}]"#
        let list = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "margent-native-reader", encodedContentRuleList: rules)
        guard epoch == generation, let list else { throw URLError(.cancelled) }
        config.userContentController.add(list)
        self.transport = transport
        if enrollment.test == "reader" {
            config.userContentController.addScriptMessageHandler(
                self, contentWorld: .page, name: "margentConnection")
        }
        config.userContentController.add(self, name: "probe")
        let reader = WKWebView(frame: view.bounds, configuration: config)
        reader.isHidden = true
        reader.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        reader.navigationDelegate = self
        view.addSubview(reader)
        web = reader
        var url = URLComponents(url: transport.origin, resolvingAgainstBaseURL: false)!
        url.path = enrollment.test == "reader" ? "/" : "/case"
        if enrollment.test == "reader" { url.fragment = "/read/" + enrollment.sourceId }
        reader.load(URLRequest(url: url.url!))
        if enrollment.test == "reader" {
            startupDeadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard let self, self.epoch == generation, self.active, !self.ready, !self.identityMismatch else { return }
                self.retry("Reader startup timed out. Reconnecting…")
            }
        }
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let reader = web, message.webView === reader, message.frameInfo.isMainFrame,
            let url = message.frameInfo.request.url, let trust, transport?.contains(url) == true,
            let enrollment = enrolled, let session
        else {
            replyHandler(false, nil)
            return
        }
        switch message.body as? String {
        case "revoked":
            replyHandler(false, nil)
            revoke()
        case "offline":
            note("reader stream offline; view retained")
            replyHandler(true, nil)
        case "live":
            guard active, !identityMismatch else {
                replyHandler(false, nil)
                return
            }
            note(ready ? "reader stream restored in retained view" : "reader presented")
            startupDeadline?.cancel()
            startupDeadline = nil
            ready = true
            reader.isHidden = false
            replyHandler(true, nil)
        case "authorize":
            guard active, !identityMismatch else {
                replyHandler(false, nil)
                return
            }
            let generation = epoch
            Task {
                var request = URLRequest(url: trust.code.origin.appendingPathComponent("session"))
                request.setValue(
                    "Bearer " + enrollment.credential, forHTTPHeaderField: "Authorization")
                do {
                    let (data, response) = try await session.data(for: request)
                    guard web === reader, generation == epoch else {
                        replyHandler(false, nil)
                        return
                    }
                    resetNetworkHelp()
                    let code = (response as? HTTPURLResponse)?.statusCode
                    if code == 401 {
                        replyHandler(false, nil)
                        revoke()
                        return
                    }
                    guard active, code == 200 else {
                        replyHandler(false, nil)
                        return
                    }
                    let check = try JSONDecoder().decode(SessionCheck.self, from: data)
                    if check.test != "reader" {
                        // Controlled TLS checks request a fresh page on the same endpoint.
                        var next = enrollment
                        next.test = check.test
                        clear()
                        try await loadReader(trust, next, epoch)
                        replyHandler(false, nil)
                        return
                    }
                    replyHandler(true, nil)
                } catch {
                    if epoch == generation, web === reader {
                        checkLocalNetwork(after: error, endpoint: trust.code.origin)
                    }
                    note("enrollment check unavailable")
                    replyHandler(false, nil)
                }
            }
        default: replyHandler(false, "Unknown reader connection event.")
        }
    }

    private func endEnrollment() {
        resetNetworkHelp()
        trust = nil
        identityMismatch = false
        session?.invalidateAndCancel()
        session = nil
        enrolled = nil
        needPair = false
        clear()
    }

    private func revoke() {
        endEnrollment()
        status.text = "Access revoked. Scan a fresh pairing code."
        note("revoked")
    }

    func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async -> (
        URLSession.AuthChallengeDisposition, URLCredential?
    ) {
        return (.cancelAuthenticationChallenge, nil)
    }
    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        guard webView === web else { return }
        note("navigation failed " + String((error as NSError).code))
        if !ready, enrolled?.test == "reader", !identityMismatch { retry("Reconnecting…") }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web else { return }
        retry("The reader closed. Reconnecting…")
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
        -> WKNavigationActionPolicy
    {
        guard webView === web, action.targetFrame?.isMainFrame == true,
            let url = action.request.url,
            transport?.contains(url) == true
        else {
            note("navigation outside endpoint cancelled")
            return .cancel
        }
        return .allow
    }
    func userContentController(
        _ controller: WKUserContentController, didReceive msg: WKScriptMessage
    ) {
        guard active, let web, msg.webView === web, msg.frameInfo.isMainFrame,
            let url = msg.frameInfo.request.url, transport?.contains(url) == true,
            let event = msg.body as? String
        else { return }
        switch event {
        case "case-started", "image-loaded", "image-error", "socket-opened", "socket-error",
            "redirect-blocked", "write-blocked", "write-unresolved", "write-unexpected":
            note(event)
        default: break
        }
    }
}
