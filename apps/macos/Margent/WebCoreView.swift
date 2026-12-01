import AppKit
import UniformTypeIdentifiers
import WebKit
import os

/// Hosts the web core, loaded from the service, in a web view that reaches only the service.
///
/// Three measures keep the view from loading anything else. A content rule list blocks every
/// request whose address is not the service's own origin, the service's content security
/// policy permits only that origin, and navigation away from the service is cancelled. A link
/// to an outside address opens in the reader's browser instead.
///
/// The web core asks the shell for file and folder selection, for the device's preferences, for
/// native chrome state sync, native Settings/credentials, native context menus and destructive
/// confirmations, for the newer release the update check found, to save an exported file, and to
/// open outside addresses, through the `margent` script message handler.
final class WebCoreView: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    /// The name of the cookie that carries the launch secret; the service reads the same name.
    nonisolated static let secretCookieName = "margent_secret"
    private static let handlerName = "margent"
    private static let importExtensions = ["epub", "md", "markdown", "mdown", "mkd", "txt", "text"]
    private static let closeTimeout: Duration = .milliseconds(1500)

    let webView: WKWebView
    /// Called when the page's title changes.
    var onTitleChange: ((String) -> Void)?
    /// Called when the web core changed the device's preferences, with what the change changed.
    var onPreferencesChange: ((DevicePreferences.Change) -> Void)?
    /// The newer release whose notice the web core shows, if any.
    var update: (() -> AvailableUpdate?)?
    /// Called when the reader dismisses the notice of a release, with its version.
    var onDismissUpdate: ((String) -> Void)?
    /// Called when the web core asks for the credentials section of Settings, with the provider
    /// whose credential the reader wants to add, if it names one.
    var onOpenCredentials: ((_ provider: String?) -> Void)?
    /// Called when the web core asks for the native Settings window, optionally naming a tab.
    var onOpenSettings: ((SettingsTab?) -> Void)?
    /// Called whenever the web core pushes updated toolbar and outline state.
    var onChromeStateChange: ((ChromeState) -> Void)?

    private var endpoint: ServiceEndpoint?
    /// The measurement events that the page of an earlier run of the service left unsent, as
    /// JSON, until the next page takes them.
    private var keptMeasurements: String?
    private var titleObservation: NSKeyValueObservation?
    private let logger = Logger(subsystem: Logging.subsystem, category: "web-view")

    override init() {
        let configuration = WKWebViewConfiguration()
        // A non-persistent store keeps the launch secret, and anything else the page
        // stores, in memory only.
        configuration.websiteDataStore = .nonPersistent()
        // Signal native macOS chrome synchronously before first paint so web fallback chrome
        // never flashes.
        configuration.userContentController.addUserScript(
            WKUserScript(
                source: "window.__margentNativeChrome = true;",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
        )
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        applyTheme(.current)
        configuration.userContentController.addScriptMessageHandler(
            self,
            contentWorld: .page,
            name: Self.handlerName
        )
        webView.navigationDelegate = self
        webView.uiDelegate = self
        #if DEBUG
        webView.isInspectable = true
        #endif
        titleObservation = webView.observe(\.title, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in
                guard let self else { return }
                self.onTitleChange?(self.webView.title ?? "")
            }
        }
    }

    /// Keeps the web view's under-page background matched to the active paper theme so overscroll
    /// and launch frames never flash white.
    func applyTheme(_ theme: PaperTheme) {
        webView.underPageBackgroundColor = theme.paperNSColor
    }

    /// Restricts the web view to `endpoint`, replaces the secret cookie with the one for
    /// `secret`, and loads the web core from `endpoint`. When the web core was showing a page
    /// of an earlier run of the service, the new run opens the same page.
    func load(from endpoint: ServiceEndpoint, secret: LaunchSecret) async throws {
        let previous = self.endpoint
        try await restrictRequests(to: endpoint)
        self.endpoint = endpoint
        let store = webView.configuration.websiteDataStore.httpCookieStore
        for cookie in await store.allCookies() where cookie.name == Self.secretCookieName {
            await store.deleteCookie(cookie)
        }
        await store.setCookie(Self.secretCookie(secret))

        // The new run serves the web core at another port, whose storage the page cannot reach,
        // so the shell carries the page's unsent measurement events to the next page. Taking them
        // is the page's last step: its queue records nothing more, and the next page loads at once.
        if let previous, let current = webView.url, Self.url(current, isServedBy: previous) {
            let unsent = try? await webView.callAsyncJavaScript(
                "return window.margent?.unsentMeasurements?.() ?? null;",
                contentWorld: .page
            )
            keptMeasurements = unsent as? String ?? keptMeasurements
        }
        webView.load(URLRequest(url: Self.webCoreURL(of: endpoint, continuing: webView.url, from: previous)))
    }

    /// The address of the web core at `endpoint`, with the fragment of `current` when that
    /// was a page of the earlier run at `previous`, so that the web core opens the same page.
    private static func webCoreURL(
        of endpoint: ServiceEndpoint,
        continuing current: URL?,
        from previous: ServiceEndpoint?
    ) -> URL {
        guard let previous, let current, url(current, isServedBy: previous) else {
            return endpoint.webCoreURL
        }
        guard let fragment = current.fragment(percentEncoded: true) else {
            return endpoint.webCoreURL
        }
        var components = URLComponents(url: endpoint.webCoreURL, resolvingAgainstBaseURL: false)
        components?.percentEncodedFragment = fragment
        return components?.url ?? endpoint.webCoreURL
    }

    /// Gives the web core a moment to store what it has not yet sent to the service, such as
    /// the reading position, before the application quits.
    func prepareToClose() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let resume = Once { continuation.resume() }
            Task {
                _ = try? await webView.callAsyncJavaScript(
                    "await window.margent?.prepareToClose?.();",
                    contentWorld: .page
                )
                resume.run()
            }
            Task {
                try? await Task.sleep(for: Self.closeTimeout)
                resume.run()
            }
        }
    }

    /// Releases the web core when its window has closed. The web view's user content controller
    /// holds this view strongly as its script message handler while this view holds the web view,
    /// so the two stay alive, with the page and its connection to the service, until the handler
    /// is removed.
    func tearDown() {
        titleObservation?.invalidate()
        titleObservation = nil
        onTitleChange = nil
        onPreferencesChange = nil
        update = nil
        onDismissUpdate = nil
        onOpenCredentials = nil
        onOpenSettings = nil
        onChromeStateChange = nil
        webView.configuration.userContentController.removeScriptMessageHandler(
            forName: Self.handlerName,
            contentWorld: .page
        )
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.stopLoading()
    }

    /// Tells the web core that the newer release to show changed.
    func updateChanged(_ update: AvailableUpdate?) async {
        _ = try? await webView.callAsyncJavaScript(
            "window.margent?.updateChanged?.(update);",
            arguments: ["update": update?.message ?? NSNull()],
            contentWorld: .page
        )
    }

    private func preferencesPayload() -> [String: Any] {
        var payload = DevicePreferences.current()
        payload["systemAccent"] = AccentColorChoice.resolvedSystemAccentHexes()
        return payload
    }

    /// Tells the web core that the device's preferences changed, for example in another window
    /// or from the native Appearance popover / Settings window.
    func preferencesChanged() async {
        _ = try? await webView.callAsyncJavaScript(
            "window.margent?.preferencesChanged?.(preferences);",
            arguments: ["preferences": preferencesPayload()],
            contentWorld: .page
        )
    }

    /// Dispatches a native toolbar, popover, or menu command to the web core.
    func dispatchAction(_ action: [String: Any]) async {
        _ = try? await webView.callAsyncJavaScript(
            "window.margent?.dispatchAction?.(action);",
            arguments: ["action": action],
            contentWorld: .page
        )
    }

    /// Asks the web core to undo the latest change to the document made in this window.
    /// Returns whether it did; it declines while the reader is editing text.
    func undo() async -> Bool {
        await callHistory("undo")
    }

    /// Asks the web core to redo the change it undid last. Returns whether it did.
    func redo() async -> Bool {
        await callHistory("redo")
    }

    private func callHistory(_ name: String) async -> Bool {
        let result = try? await webView.callAsyncJavaScript(
            "return (await window.margent?.\(name)?.()) === true;",
            contentWorld: .page
        )
        return result as? Bool ?? false
    }

    /// Installs a content rule list that blocks every request except those to the service's
    /// origin, over HTTP and WebSocket.
    private func restrictRequests(to endpoint: ServiceEndpoint) async throws {
        // Content rule list expressions have no alternation, so each scheme has its own rule.
        let origin = "127\\\\.0\\\\.0\\\\.1:\(endpoint.port)/"
        let rules = """
            [
              {"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
              {"trigger": {"url-filter": "^http://\(origin)"}, "action": {"type": "ignore-previous-rules"}},
              {"trigger": {"url-filter": "^ws://\(origin)"}, "action": {"type": "ignore-previous-rules"}}
            ]
            """
        guard let list = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "service-only-\(endpoint.port)",
            encodedContentRuleList: rules
        ) else {
            throw WebCoreError.ruleListUnavailable
        }
        let controller = webView.configuration.userContentController
        controller.removeAllContentRuleLists()
        controller.add(list)
    }

    private static func secretCookie(_ secret: LaunchSecret) -> HTTPCookie {
        let properties: [HTTPCookiePropertyKey: Any] = [
            .name: secretCookieName,
            .value: secret.value,
            .domain: "127.0.0.1",
            .path: "/",
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict.rawValue,
            // Keeps the secret out of reach of scripts in the page.
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
        ]
        guard let cookie = HTTPCookie(properties: properties) else {
            preconditionFailure("The secret cookie's properties are fixed and form a valid cookie.")
        }
        return cookie
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url else { return .cancel }
        if let endpoint, Self.url(url, isServedBy: endpoint) {
            return .allow
        }
        if navigationAction.navigationType == .linkActivated {
            openExternally(url)
        } else {
            logger.notice("Blocked a navigation away from the service")
        }
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        logger.error("The web content process ended; reloading the web core")
        webView.reload()
    }

    // MARK: - WKUIDelegate

    /// A link that asks for a new window opens in the reader's browser; the shell opens its
    /// own windows only from the File menu.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            openExternally(url)
        }
        return nil
    }

    // MARK: - WKScriptMessageHandlerWithReply

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        // Only the web core itself, in the main frame and served by the service, may ask.
        guard
            message.frameInfo.isMainFrame,
            let endpoint,
            message.frameInfo.securityOrigin.protocol == "http",
            message.frameInfo.securityOrigin.host == "127.0.0.1",
            message.frameInfo.securityOrigin.port == endpoint.port,
            let body = message.body as? [String: Any],
            let command = body["command"] as? String
        else {
            return (nil, "The message is not a request of the web core.")
        }
        switch command {
        case "chooseFiles":
            return (await choosePaths(directories: false), nil)
        case "chooseFolder":
            return (await choosePaths(directories: true), nil)
        case "getPreferences":
            return (preferencesPayload(), nil)
        case "setPreferences":
            let changes = body["preferences"] as? [String: Any] ?? [:]
            onPreferencesChange?(DevicePreferences.update(changes))
            return (nil, nil)
        case "getUpdate":
            return (update?()?.message ?? NSNull(), nil)
        case "dismissUpdate":
            if let version = body["version"] as? String {
                onDismissUpdate?(version)
            }
            return (nil, nil)
        case "takeMeasurements":
            defer { keptMeasurements = nil }
            return (keptMeasurements ?? NSNull(), nil)
        case "saveFile":
            guard let name = body["name"] as? String, let contents = body["contents"] as? String else {
                return (nil, "saveFile needs a name and contents.")
            }
            return (await save(contents, suggesting: name), nil)
        case "openCredentials":
            onOpenCredentials?(body["provider"] as? String)
            return (nil, nil)
        case "openSettings":
            let tab = (body["tab"] as? String).flatMap(SettingsTab.init(rawValue:))
            onOpenSettings?(tab)
            return (nil, nil)
        case "updateChromeState":
            guard let raw = body["state"] as? [String: Any], let state = ChromeState(message: raw) else {
                return (nil, "Invalid chrome state.")
            }
            onChromeStateChange?(state)
            return (nil, nil)
        case "showContextMenu":
            guard let items = NativeMenuItem.parseList(from: body["items"]),
                  let x = Self.finiteCoordinate(body["x"]),
                  let y = Self.finiteCoordinate(body["y"])
            else {
                return (nil, "Invalid context menu request.")
            }
            return (showNativeContextMenu(items: items, x: x, y: y) ?? NSNull(), nil)
        case "confirmDestructive":
            guard let request = ConfirmDestructiveRequest(message: body) else {
                return (nil, "Invalid confirmation request.")
            }
            return (await confirmDestructive(request), nil)
        case "openExternal":
            if let address = body["url"] as? String, let url = URL(string: address) {
                openExternally(url)
            }
            return (nil, nil)
        default:
            return (nil, "Unknown command.")
        }
    }

    private func showNativeContextMenu(items: [NativeMenuItem], x: CGFloat, y: CGFloat) -> String? {
        guard webView.window != nil else { return nil }
        let menu = NSMenu()
        let receiver = MenuChoiceReceiver()
        for (index, item) in items.enumerated() {
            if item.separatorBefore && index > 0 {
                menu.addItem(.separator())
            }
            let menuItem = NSMenuItem(
                title: item.title,
                action: #selector(MenuChoiceReceiver.choose(_:)),
                keyEquivalent: ""
            )
            menuItem.target = receiver
            menuItem.representedObject = item.id
            if let symbol = item.symbol,
               let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            {
                if item.destructive {
                    menuItem.image = image.withSymbolConfiguration(.init(paletteColors: [.systemRed])) ?? image
                } else {
                    menuItem.image = image
                }
            }
            if item.destructive {
                menuItem.attributedTitle = NSAttributedString(
                    string: item.title,
                    attributes: [
                        .foregroundColor: NSColor.systemRed,
                        .font: NSFont.menuFont(ofSize: 0),
                    ]
                )
            }
            menu.addItem(menuItem)
        }
        let bounds = webView.bounds
        let clampedX = min(max(0, x), bounds.width)
        let clampedY = min(max(0, y), bounds.height)
        let point = NSPoint(
            x: clampedX,
            y: webView.isFlipped ? clampedY : bounds.height - clampedY
        )
        _ = menu.popUp(positioning: nil, at: point, in: webView)
        return receiver.chosenID
    }

    private func confirmDestructive(_ request: ConfirmDestructiveRequest) async -> Bool {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = request.title
        alert.informativeText = request.message
        let confirm = alert.addButton(withTitle: request.confirmLabel)
        confirm.hasDestructiveAction = true
        let cancel = alert.addButton(withTitle: request.cancelLabel)
        cancel.keyEquivalent = "\u{1b}"
        let response: NSApplication.ModalResponse
        if let window = webView.window {
            response = await alert.beginSheetModal(for: window)
        } else {
            response = alert.runModal()
        }
        return response == .alertFirstButtonReturn
    }

    private static func finiteCoordinate(_ value: Any?) -> CGFloat? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
            return nil
        }
        let coordinate = CGFloat(number.doubleValue)
        return coordinate.isFinite ? coordinate : nil
    }

    private func choosePaths(directories: Bool) async -> [String] {
        let panel = NSOpenPanel()
        panel.canChooseFiles = !directories
        panel.canChooseDirectories = directories
        panel.allowsMultipleSelection = !directories
        panel.prompt = Localized.string("panel.import")
        panel.message = Localized.string(directories ? "panel.chooseFolder" : "panel.chooseFiles")
        if !directories {
            panel.allowedContentTypes = Self.importExtensions.compactMap { UTType(filenameExtension: $0) }
        }
        let response: NSApplication.ModalResponse
        if let window = webView.window {
            response = await panel.beginSheetModal(for: window)
        } else {
            response = panel.runModal()
        }
        guard response == .OK else { return [] }
        return panel.urls.map { $0.path(percentEncoded: false) }
    }

    /// Asks where to save `contents` as a file, with `name` as the suggested file name, and writes
    /// it there. Returns whether the file was saved; the reader may cancel.
    private func save(_ contents: String, suggesting name: String) async -> Bool {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (name as NSString).lastPathComponent
        panel.canCreateDirectories = true
        if let type = UTType(filenameExtension: (name as NSString).pathExtension) {
            panel.allowedContentTypes = [type]
        }
        let response: NSApplication.ModalResponse
        if let window = webView.window {
            response = await panel.beginSheetModal(for: window)
        } else {
            response = panel.runModal()
        }
        guard response == .OK, let url = panel.url else { return false }
        do {
            try Data(contents.utf8).write(to: url, options: .atomic)
            return true
        } catch {
            logger.error("The file could not be saved: \(error.localizedDescription, privacy: .public)")
            let alert = NSAlert(error: error)
            if let window = webView.window {
                await alert.beginSheetModal(for: window)
            } else {
                alert.runModal()
            }
            return false
        }
    }

    /// Opens http, https, and mailto addresses in the reader's browser or mail application.
    private func openExternally(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else {
            logger.notice("Did not open an address with an unsupported scheme")
            return
        }
        NSWorkspace.shared.open(url)
    }

    private static func url(_ url: URL, isServedBy endpoint: ServiceEndpoint) -> Bool {
        url.scheme == "http" && url.host() == "127.0.0.1" && url.port == endpoint.port
    }
}

/// Captures the chosen `NSMenuItem` during a synchronous `NSMenu.popUp` tracking loop.
private final class MenuChoiceReceiver: NSObject {
    var chosenID: String?

    @objc func choose(_ sender: NSMenuItem) {
        chosenID = sender.representedObject as? String
    }
}

/// Runs an action the first time `run` is called.
private final class Once {
    private var action: (() -> Void)?

    init(_ action: @escaping () -> Void) {
        self.action = action
    }

    func run() {
        let action = action
        self.action = nil
        action?()
    }
}

enum WebCoreError: Error, LocalizedError {
    case ruleListUnavailable

    var errorDescription: String? {
        Localized.string("error.ruleListUnavailable")
    }
}
