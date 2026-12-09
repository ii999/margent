import Foundation
import WebKit

/// Owns the network capabilities for one reader. WebKit receives an isolated URL and no credentials.
@MainActor
final class ReaderTransport: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
  static let scheme = "margent-reader"
  private let code: PairingCode
  private let positionURL: URL
  private let credential: String
  private let session: URLSession
  private let onRevoked: () -> Void
  let origin: URL
  private var loads = [ObjectIdentifier: Task<Void, Never>]()
  private var socket: URLSessionWebSocketTask?
  private var socketID: String?
  private var invalidated = false

  init(
    code: PairingCode, sourceID: String, credential: String, session: URLSession,
    onRevoked: @escaping () -> Void
  ) {
    self.code = code
    self.positionURL = code.origin.appending(path: "api/sources").appending(component: sourceID)
      .appending(component: "position")
    self.credential = credential
    self.session = session
    self.onRevoked = onRevoked
    var parts = URLComponents(url: code.origin, resolvingAgainstBaseURL: false)!
    parts.scheme = Self.scheme
    origin = parts.url!
  }

  func contains(_ url: URL) -> Bool { remoteURL(url) != nil }

  private func remoteURL(_ local: URL) -> URL? {
    guard var parts = URLComponents(url: local, resolvingAgainstBaseURL: false),
      parts.scheme == Self.scheme
    else { return nil }
    parts.scheme = "https"
    parts.fragment = nil
    guard let remote = parts.url, code.contains(remote) else { return nil }
    return remote
  }

  private func request(_ url: URL) -> URLRequest {
    var request = URLRequest(url: url)
    request.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization")
    return request
  }

  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    guard !invalidated, let local = task.request.url, let remote = remoteURL(local)
    else {
      task.didFailWithError(URLError(.unsupportedURL))
      return
    }
    var upstream = request(remote)
    if task.request.httpMethod == "PUT", remote == positionURL {
      upstream.httpMethod = "PUT"
      upstream.setValue(
        task.request.value(forHTTPHeaderField: "Content-Type"), forHTTPHeaderField: "Content-Type")
      if let body = task.request.httpBody {
        upstream.httpBody = body
      } else if let stream = task.request.httpBodyStream {
        upstream.httpBodyStream = stream
      } else {
        task.didFailWithError(URLError(.requestBodyStreamExhausted))
        return
      }
    } else if task.request.httpMethod != "GET" {
      task.didFailWithError(URLError(.unsupportedURL))
      return
    }
    let id = ObjectIdentifier(task)
    loads[id] = Task {
      defer { loads[id] = nil }
      do {
        let (data, response) = try await session.data(for: upstream)
        guard !Task.isCancelled, !invalidated else { return }
        guard let http = response as? HTTPURLResponse,
          !(300..<400).contains(http.statusCode)
        else { throw URLError(.redirectToNonExistentLocation) }
        if http.statusCode == 401 {
          task.didFailWithError(URLError(.userAuthenticationRequired))
          onRevoked()
          return
        }
        var headers = ["Cache-Control": "no-store"]
        headers["Content-Type"] = http.value(forHTTPHeaderField: "Content-Type")
        if let policy = http.value(forHTTPHeaderField: "Content-Security-Policy") {
          headers["Content-Security-Policy"] = policy.replacingOccurrences(
            of: code.origin.absoluteString, with: origin.absoluteString)
        }
        guard
          let result = HTTPURLResponse(
            url: local, statusCode: http.statusCode,
            httpVersion: "HTTP/1.1", headerFields: headers)
        else {
          throw URLError(.badServerResponse)
        }
        task.didReceive(result)
        task.didReceive(data)
        task.didFinish()
      } catch {
        if !Task.isCancelled, !invalidated { task.didFailWithError(error) }
      }
    }
  }

  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
    loads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
  }

  func invalidate() {
    invalidated = true
    for load in loads.values { load.cancel() }
    loads.removeAll()
    socket?.cancel(with: .goingAway, reason: nil)
    socket = nil
    socketID = nil
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler reply: @escaping (Any?, String?) -> Void
  ) {
    guard !invalidated, message.frameInfo.isMainFrame,
      let frame = message.frameInfo.request.url, contains(frame),
      let args = message.body as? [String: String], let id = args["id"],
      let operation = args["operation"]
    else {
      reply(nil, "Invalid reader request.")
      return
    }
    if operation == "open" {
      guard let text = args["url"], let local = URL(string: text),
        let remote = remoteURL(local), remote.path == "/events",
        var parts = URLComponents(url: remote, resolvingAgainstBaseURL: false)
      else {
        reply(nil, "Invalid events endpoint.")
        return
      }
      parts.scheme = "wss"
      guard let url = parts.url else {
        reply(nil, "Invalid events endpoint.")
        return
      }
      socket?.cancel(with: .goingAway, reason: nil)
      let next = session.webSocketTask(with: request(url))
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
