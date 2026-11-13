import AppKit
import WebKit
import os

/// Hosts the web core, loaded from the service, in a web view that reaches only the service.
final class WebCoreView: NSObject, WKNavigationDelegate {
    /// The name of the cookie that carries the launch secret; the service reads the same name.
    static let secretCookieName = "interleaf_secret"

    let webView: WKWebView
    private var endpoint: ServiceEndpoint?
    private let logger = Logger(subsystem: Logging.subsystem, category: "web-view")

    override init() {
        let configuration = WKWebViewConfiguration()
        // A non-persistent store keeps the launch secret, and anything else the page
        // stores, in memory only.
        configuration.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        #if DEBUG
        webView.isInspectable = true
        #endif
    }

    /// Replaces the secret cookie with the one for `secret`, then loads the web core
    /// from `endpoint`. The cookie store attaches the cookie to page requests and to
    /// the WebSocket handshake alike.
    func load(from endpoint: ServiceEndpoint, secret: LaunchSecret) async {
        self.endpoint = endpoint
        let store = webView.configuration.websiteDataStore.httpCookieStore
        for cookie in await store.allCookies() where cookie.name == Self.secretCookieName {
            await store.deleteCookie(cookie)
        }
        await store.setCookie(Self.secretCookie(secret))
        webView.load(URLRequest(url: endpoint.webCoreURL))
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
        guard let url = navigationAction.request.url, let endpoint, Self.url(url, isServedBy: endpoint) else {
            logger.notice("Blocked a navigation away from the service")
            return .cancel
        }
        return .allow
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        logger.error("The web content process ended; reloading the web core")
        webView.reload()
    }

    private static func url(_ url: URL, isServedBy endpoint: ServiceEndpoint) -> Bool {
        url.scheme == "http" && url.host() == "127.0.0.1" && url.port == endpoint.port
    }
}
