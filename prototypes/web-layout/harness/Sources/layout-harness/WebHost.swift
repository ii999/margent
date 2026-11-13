import AppKit
import WebKit

enum HarnessError: Error, CustomStringConvertible {
    case usage(String)
    case missingBuild(URL)
    case navigationFailed(any Error)
    case nonStringResult(scenario: String)
    case eventCreationFailed(NSEvent.EventType)
    case imageEncodingFailed(URL)
    case scenarioFailed(String)

    var description: String {
        switch self {
        case .usage(let message):
            message
        case .missingBuild(let url):
            "No built page at \(url.path). Run `pnpm --filter @interleaf/prototype-web-layout build` first."
        case .navigationFailed(let error):
            "The page failed to load: \(error)"
        case .nonStringResult(let scenario):
            "Scenario \(scenario) returned a value that is not a JSON string."
        case .eventCreationFailed(let type):
            "AppKit could not create a mouse event of type \(type.rawValue)."
        case .imageEncodingFailed(let url):
            "The snapshot could not be encoded as PNG for \(url.path)."
        case .scenarioFailed(let message):
            message
        }
    }
}

/// Serves the files of the built page under a custom scheme, so that module
/// scripts load from one origin without a local server.
final class BuildSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "interleaf-proto"
    private let root: URL

    init(root: URL) {
        self.root = root.standardizedFileURL
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let relative = url.path == "/" || url.path.isEmpty ? "index.html" : String(url.path.dropFirst())
        let file = root.appending(path: relative).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/") else {
            task.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }
        do {
            let data = try Data(contentsOf: file)
            let headers = [
                "Content-Type": Self.mimeType(for: file.pathExtension),
                "Content-Length": String(data.count),
            ]
            guard
                let response = HTTPURLResponse(
                    url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
            else {
                task.didFailWithError(URLError(.cannotParseResponse))
                return
            }
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } catch {
            FileHandle.standardError.write(Data("Cannot serve \(file.path): \(error)\n".utf8))
            task.didFailWithError(error)
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    private static func mimeType(for pathExtension: String) -> String {
        switch pathExtension {
        case "html": "text/html; charset=utf-8"
        case "js": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "json": "application/json"
        case "svg": "image/svg+xml"
        default: "application/octet-stream"
        }
    }
}

/// A borderless window that can become key, so it receives synthesized mouse events.
final class HarnessWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

/// Owns the window and web view the scenarios run in.
@MainActor
final class WebHost: NSObject, WKNavigationDelegate {
    let window: HarnessWindow
    let webView: WKWebView
    private let viewSize: CGSize
    private var navigation: CheckedContinuation<Void, any Error>?

    init(buildDirectory: URL, size: CGSize) {
        viewSize = size
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(
            BuildSchemeHandler(root: buildDirectory), forURLScheme: BuildSchemeHandler.scheme)
        webView = WKWebView(frame: CGRect(origin: .zero, size: size), configuration: configuration)
        window = HarnessWindow(
            contentRect: CGRect(origin: CGPoint(x: 40, y: 40), size: size),
            styleMask: [.borderless], backing: .buffered, defer: false)
        super.init()
        window.contentView = webView
        webView.navigationDelegate = self
    }

    func load() async throws {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        try await withCheckedThrowingContinuation { continuation in
            navigation = continuation
            let url = URL(string: "\(BuildSchemeHandler.scheme)://app/index.html")!
            webView.load(URLRequest(url: url))
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        self.navigation?.resume()
        self.navigation = nil
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        self.navigation?.resume(throwing: HarnessError.navigationFailed(error))
        self.navigation = nil
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: any Error
    ) {
        self.navigation?.resume(throwing: HarnessError.navigationFailed(error))
        self.navigation = nil
    }

    /// Runs a page scenario and returns its JSON result.
    func call(_ scenario: String, _ arguments: some Encodable) async throws -> Data {
        let json = String(decoding: try JSONEncoder().encode(arguments), as: UTF8.self)
        let result = try await webView.callAsyncJavaScript(
            "return await window.layoutPrototype.call(name, args);",
            arguments: ["name": scenario, "args": json],
            contentWorld: .page)
        guard let string = result as? String else {
            throw HarnessError.nonStringResult(scenario: scenario)
        }
        return Data(string.utf8)
    }

    func call<Result: Decodable>(
        _ scenario: String, _ arguments: some Encodable, as type: Result.Type
    ) async throws -> Result {
        try JSONDecoder().decode(type, from: try await call(scenario, arguments))
    }

    /// Saves a PNG of the whole document. The view grows to the document's height
    /// for the snapshot, which leaves the layout unchanged because the page width
    /// stays the same.
    func snapshot(to url: URL) async throws {
        struct DocumentSize: Decodable { let width: Double; let height: Double }
        let document = try await call("documentSize", EmptyArguments(), as: DocumentSize.self)
        let height = max(viewSize.height, min(document.height, 8000))
        resize(to: CGSize(width: viewSize.width, height: height))
        defer { resize(to: viewSize) }
        try await Task.sleep(for: .milliseconds(250))
        let configuration = WKSnapshotConfiguration()
        configuration.rect = webView.bounds
        let image = try await webView.takeSnapshot(configuration: configuration)
        guard
            let tiff = image.tiffRepresentation,
            let bitmap = NSBitmapImageRep(data: tiff),
            let png = bitmap.representation(using: .png, properties: [:])
        else {
            throw HarnessError.imageEncodingFailed(url)
        }
        try png.write(to: url)
    }

    private func resize(to size: CGSize) {
        var frame = window.frame
        frame.size = size
        window.setFrame(frame, display: true)
    }

    // MARK: Mouse input

    /// Sends a mouse event at a point given in the page's viewport coordinates.
    func sendMouse(_ type: NSEvent.EventType, at point: CGPoint) throws {
        let location = webView.convert(point, to: nil)
        guard
            let event = NSEvent.mouseEvent(
                with: type, location: location, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                clickCount: type == .mouseMoved ? 0 : 1,
                pressure: type == .leftMouseDown || type == .leftMouseDragged ? 1 : 0)
        else {
            throw HarnessError.eventCreationFailed(type)
        }
        // The event goes straight to the view under the point, as WebKit's own API
        // tests do. Routing it through NSWindow.sendEvent depends on the window being
        // key, which macOS does not grant while another application is in front.
        let target = window.contentView?.hitTest(location) ?? webView
        switch type {
        case .leftMouseDown: target.mouseDown(with: event)
        case .leftMouseDragged: target.mouseDragged(with: event)
        case .leftMouseUp: target.mouseUp(with: event)
        default: target.mouseMoved(with: event)
        }
    }

    /// Whether the harness window was key when the last drag started.
    private(set) var windowWasKey = false

    /// Presses the left button at `start`, drags to `end` in small steps, and releases.
    func drag(from start: CGPoint, to end: CGPoint, steps: Int = 24) async throws {
        windowWasKey = window.isKeyWindow
        try sendMouse(.mouseMoved, at: start)
        try await Task.sleep(for: .milliseconds(50))
        try sendMouse(.leftMouseDown, at: start)
        try await Task.sleep(for: .milliseconds(50))
        for step in 1...steps {
            let t = Double(step) / Double(steps)
            let point = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
            try sendMouse(.leftMouseDragged, at: point)
            try await Task.sleep(for: .milliseconds(16))
        }
        try sendMouse(.leftMouseUp, at: end)
        try await Task.sleep(for: .milliseconds(300))
    }
}

struct EmptyArguments: Encodable {}
