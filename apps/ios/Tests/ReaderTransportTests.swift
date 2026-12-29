import Foundation
import Testing
import WebKit
@testable import Margent

/// Collects what the transport answers to one request of the page.
private final class PageRequest: NSObject, WKURLSchemeTask {
    let request: URLRequest
    private(set) var response: HTTPURLResponse?
    private(set) var data = Data()
    private var outcome: Result<Void, any Error>?
    private var waiting: CheckedContinuation<Void, any Error>?

    init(_ request: URLRequest) { self.request = request }

    func didReceive(_ response: URLResponse) { self.response = response as? HTTPURLResponse }
    func didReceive(_ data: Data) { self.data += data }
    func didFinish() { settle(.success(())) }
    func didFailWithError(_ error: any Error) { settle(.failure(error)) }

    private func settle(_ outcome: Result<Void, any Error>) {
        self.outcome = outcome
        waiting?.resume(with: outcome)
        waiting = nil
    }

    func finished() async throws {
        if let outcome { return try outcome.get() }
        try await withCheckedThrowingContinuation { waiting = $0 }
    }
}

final class ReaderTransportTests {
    private let root = FileManager.default.temporaryDirectory.appending(path: "margent-\(UUID().uuidString)")
    private let webView = WKWebView()
    private var revocations = 0

    deinit { try? FileManager.default.removeItem(at: root) }

    private func transport(_ desktop: TestDesktop, online: Bool = true) -> ReaderTransport {
        ReaderTransport(
            connection: PinnedConnection(endpoint: desktop.endpoint, pin: TestDesktop.pin), credential: "credential",
            cache: ReadingCache(pin: TestDesktop.pin, deviceID: "phone", root: root), online: online,
            onRevoked: { self.revocations += 1 })
    }

    private func load(
        _ transport: ReaderTransport, _ address: String, headers: [String: String] = [:]
    ) async throws -> PageRequest {
        var request = URLRequest(url: URL(string: address)!)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let page = PageRequest(request)
        transport.webView(webView, start: page)
        try await page.finished()
        return page
    }

    @Test func addsTheCredentialAndHidesTheDesktopFromThePage() async throws {
        let desktop = try await TestDesktop { request in
            let origin = "https://\(request.headers["host"] ?? "")"
            return .init(
                headers: ["Content-Security-Policy": "default-src 'none'; img-src \(origin)", "X-Internal": "1"],
                body: "[]")
        }
        let page = try await load(
            transport(desktop), "margent-reader://reader/api/library?part=1",
            headers: ["Accept": "application/json", "X-Other": "page"])
        let request = try #require(desktop.requests.first)
        #expect(request.path == "/api/library?part=1")
        #expect(request.headers["authorization"] == "Bearer credential")
        #expect(request.headers["accept"] == "application/json")
        #expect(request.headers["x-other"] == nil)
        #expect(page.data == Data("[]".utf8))
        #expect(page.response?.value(forHTTPHeaderField: "Content-Security-Policy")
            == "default-src 'none'; img-src margent-reader://reader")
        #expect(page.response?.value(forHTTPHeaderField: "X-Internal") == nil)
        #expect(page.response?.value(forHTTPHeaderField: "Cache-Control") == "no-store")
    }

    @Test(arguments: [
        "https://example.com/api/library", "margent-reader://other/api/library",
        "margent-reader://reader:1/api/library", "margent-reader://user@reader/api/library",
    ])
    func refusesAnyOtherOrigin(address: String) async throws {
        let desktop = try await TestDesktop { _ in .init() }
        let transport = transport(desktop)
        await #expect(throws: URLError(.unsupportedURL)) { _ = try await self.load(transport, address) }
        #expect(desktop.requests.isEmpty)
    }

    @Test func reportsARevokedCredential() async throws {
        let desktop = try await TestDesktop { _ in .init(status: 401) }
        let transport = transport(desktop)
        await #expect(throws: URLError(.userAuthenticationRequired)) {
            _ = try await self.load(transport, "margent-reader://reader/api/library")
        }
        #expect(revocations == 1)
    }

    @Test func opensTheSavedReaderOfflineOnceItHasStarted() async throws {
        let desktop = try await TestDesktop { _ in .init(headers: ["Content-Type": "text/html"], body: "Reader") }
        let online = transport(desktop)
        _ = try await load(online, "margent-reader://reader/")
        await #expect(throws: URLError(.notConnectedToInternet)) {
            _ = try await self.load(self.transport(desktop, online: false), "margent-reader://reader/")
        }
        await online.commitReader()
        let saved = try await load(transport(desktop, online: false), "margent-reader://reader/")
        #expect(saved.data == Data("Reader".utf8))
        #expect(desktop.requests.count == 1)
    }
}
