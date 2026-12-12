import Foundation
import WebKit

/// Carries one reader's requests and its event stream to one desktop. WebKit sees only the
/// isolated `margent-reader://reader` origin; this object adds the credential and sends each
/// request over the pinned connection, so the web view holds neither the credential nor a route
/// to any other host.
@MainActor
final class ReaderTransport: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
    static let scheme = "margent-reader"
    static let origin = URL(string: "margent-reader://reader")!
    private static let methods: Set<String> = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]
    private static let forwardedHeaders = ["Content-Type", "Accept", "X-Margent-Client"]
    private static let maxBody = 2 * 1024 * 1024

    /// Outcome of the reader's latest reading-position write, which a host switch waits for.
    enum PositionWrite { case none, pending, saved, failed }

    var connection: PinnedConnection
    private let credential: String
    private let onRevoked: () -> Void
    private var loads = [ObjectIdentifier: Task<Void, Never>]()
    private var socket: URLSessionWebSocketTask?
    private var socketID: String?
    private var invalidated = false
    private var positionWrites = 0
    private var positionFailed = false

    init(connection: PinnedConnection, credential: String, onRevoked: @escaping () -> Void) {
        self.connection = connection
        self.credential = credential
        self.onRevoked = onRevoked
    }

    var positionWrite: PositionWrite {
        if positionWrites > 0 { return .pending }
        return positionFailed ? .failed : .saved
    }

    static func isLocal(_ url: URL) -> Bool {
        url.scheme == scheme && url.host() == origin.host() && url.port == nil
            && url.user == nil && url.password == nil
    }

    private func remoteURL(_ local: URL, scheme: String = "https") -> URL? {
        guard Self.isLocal(local),
              var parts = URLComponents(url: local, resolvingAgainstBaseURL: false),
              var remote = URLComponents(url: connection.endpoint, resolvingAgainstBaseURL: false)
        else { return nil }
        remote.scheme = scheme
        remote.percentEncodedPath = parts.percentEncodedPath.isEmpty ? "/" : parts.percentEncodedPath
        remote.percentEncodedQuery = parts.percentEncodedQuery
        parts.fragment = nil
        guard let url = remote.url, connection.contains(url) else { return nil }
        return url
    }

    private func authorized(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization")
        return request
    }

    private static func isPositionWrite(_ request: URLRequest) -> Bool {
        request.httpMethod == "PUT" && request.url?.path().wholeMatch(of: /\/api\/sources\/[^\/]+\/position/) != nil
    }

    // MARK: Requests

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let method = task.request.httpMethod ?? "GET"
        guard !invalidated, let local = task.request.url, let remote = remoteURL(local),
              Self.methods.contains(method)
        else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        var upstream = authorized(remote)
        upstream.httpMethod = method
        for name in Self.forwardedHeaders {
            if let value = task.request.value(forHTTPHeaderField: name) {
                upstream.setValue(value, forHTTPHeaderField: name)
            }
        }
        if let body = task.request.httpBody {
            upstream.httpBody = body
        } else if let stream = task.request.httpBodyStream {
            guard let body = Self.read(stream) else {
                task.didFailWithError(URLError(.dataLengthExceedsMaximum))
                return
            }
            upstream.httpBody = body
        }
        let tracksPosition = Self.isPositionWrite(upstream)
        if tracksPosition { positionWrites += 1 }
        let id = ObjectIdentifier(task)
        loads[id] = Task { [connection] in
            var succeeded = false
            defer {
                if tracksPosition, !invalidated {
                    positionWrites -= 1
                    positionFailed = !succeeded
                }
            }
            do {
                let (data, response) = try await connection.data(for: upstream)
                guard !Task.isCancelled, !invalidated else { return }
                loads[id] = nil
                guard let http = response as? HTTPURLResponse, !(300..<400).contains(http.statusCode)
                else { throw URLError(.badServerResponse) }
                if http.statusCode == 401 {
                    task.didFailWithError(URLError(.userAuthenticationRequired))
                    onRevoked()
                    return
                }
                succeeded = (200..<300).contains(http.statusCode)
                var headers = ["Cache-Control": "no-store"]
                for name in ["Content-Type", "X-Content-Type-Options", "Referrer-Policy"] {
                    headers[name] = http.value(forHTTPHeaderField: name)
                }
                if let policy = http.value(forHTTPHeaderField: "Content-Security-Policy") {
                    headers["Content-Security-Policy"] = policy.replacingOccurrences(
                        of: connection.endpoint.absoluteString, with: Self.origin.absoluteString)
                }
                guard let result = HTTPURLResponse(
                    url: local, statusCode: http.statusCode, httpVersion: "HTTP/1.1", headerFields: headers)
                else { throw URLError(.badServerResponse) }
                task.didReceive(result)
                task.didReceive(data)
                task.didFinish()
            } catch {
                guard !Task.isCancelled, !invalidated else { return }
                loads[id] = nil
                task.didFailWithError(error)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        loads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private static func read(_ stream: InputStream) -> Data? {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
            if data.count > maxBody { return nil }
        }
        return data
    }

    /// Stops every request and the event stream. Late responses and close events from this
    /// transport can no longer reach the reader or the pairing state.
    func invalidate() {
        invalidated = true
        for load in loads.values { load.cancel() }
        loads.removeAll()
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        socketID = nil
    }

    // MARK: Event stream bridge

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler reply: @escaping @MainActor (Any?, String?) -> Void
    ) {
        guard !invalidated, message.frameInfo.isMainFrame,
              let frame = message.frameInfo.request.url, Self.isLocal(frame),
              let args = message.body as? [String: String], let id = args["id"],
              let operation = args["operation"]
        else {
            reply(nil, "Invalid reader request.")
            return
        }
        if operation == "open" {
            guard let text = args["url"], let local = URL(string: text),
                  let remote = remoteURL(local, scheme: "wss"), remote.path() == "/events"
            else {
                reply(nil, "Invalid events endpoint.")
                return
            }
            socket?.cancel(with: .goingAway, reason: nil)
            let next = connection.session.webSocketTask(with: authorized(remote))
            socketID = id
            socket = next
            next.resume()
            reply(true, nil)
            return
        }
        guard id == socketID, let current = socket else {
            reply(nil, "Socket closed.")
            return
        }
        switch operation {
        case "receive":
            Task {
                do {
                    guard case .string(let text) = try await current.receive(), current === socket
                    else { throw URLError(.cancelled) }
                    reply(["text": text], nil)
                } catch {
                    reply(["close": current.closeCode.rawValue], nil)
                }
            }
        case "send":
            guard let text = args["text"] else {
                reply(nil, "Expected a text frame.")
                return
            }
            current.send(.string(text)) { error in
                Task { @MainActor in reply(error == nil, error.map { _ in "Socket send failed." }) }
            }
        case "close":
            current.cancel(with: .normalClosure, reason: nil)
            socket = nil
            socketID = nil
            reply(true, nil)
        default:
            reply(nil, "Unknown socket operation.")
        }
    }
}
