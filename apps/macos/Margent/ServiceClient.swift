import Foundation
import os

nonisolated enum ServiceStreamEvent: Sendable {
    case connected
    case agentChanged
    case settingsChanged
    case readerMemoryChanged
}

/// Loopback-only HTTP and WebSocket client for native macOS Settings views to read, update, and
/// observe local service settings, active model selection, reader memory, and measurements.
///
/// Security invariants:
/// - Requests and WebSocket upgrades target only `127.0.0.1:<endpoint.port>` on an ephemeral
///   URLSession with no persistent cookies or cache.
/// - Every HTTP redirect is refused (`LoopbackNoRedirects`) at the session delegate level,
///   ensuring `LaunchSecret` can never be forwarded to another host or port.
/// - `invalidate()` cancels every in-flight HTTP request and WebSocket immediately when the child
///   service exits, preventing any request from hitting a freed port during restart.
/// - Neither `LaunchSecret` nor any API key is ever logged, and model credentials are never
///   transmitted over HTTP (they travel solely over `ServiceProcess` stdin).
nonisolated final class ServiceClient: Sendable {
    private let endpoint: ServiceEndpoint
    private let secret: LaunchSecret
    private let session: URLSession
    private let redirectBlocker = LoopbackNoRedirects()
    private let logger = Logger(subsystem: Logging.subsystem, category: "service-client")

    init(endpoint: ServiceEndpoint, secret: LaunchSecret) {
        self.endpoint = endpoint
        self.secret = secret
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 15
        session = URLSession(configuration: configuration, delegate: redirectBlocker, delegateQueue: nil)
    }

    deinit {
        session.invalidateAndCancel()
    }

    /// Cancels every in-flight HTTP request and WebSocket task immediately.
    func invalidate() {
        session.invalidateAndCancel()
    }

    /// Subscribes to the local service's `/events` WebSocket stream for real-time updates such as
    /// `agentChanged` (after credential handover), `settingsChanged`, and `readerMemoryChanged`.
    func eventStream() -> AsyncStream<ServiceStreamEvent> {
        AsyncStream { continuation in
            guard let url = try? loopbackEventsURL() else {
                continuation.finish()
                return
            }
            var request = URLRequest(url: url)
            request.setValue("http://127.0.0.1:\(endpoint.port)", forHTTPHeaderField: "Origin")
            request.setValue("\(WebCoreView.secretCookieName)=\(secret.value)", forHTTPHeaderField: "Cookie")

            let socket = session.webSocketTask(with: request)
            let receiveTask = Task {
                socket.resume()
                while !Task.isCancelled {
                    do {
                        let message = try await socket.receive()
                        let data: Data? = switch message {
                        case .string(let text): Data(text.utf8)
                        case .data(let raw): raw
                        @unknown default: nil
                        }
                        guard let data,
                              let header = try? JSONDecoder().decode(ServiceEventHeader.self, from: data)
                        else { continue }
                        switch header.type {
                        case "hello":
                            continuation.yield(.connected)
                        case "agentChanged":
                            continuation.yield(.agentChanged)
                        case "settingsChanged":
                            continuation.yield(.settingsChanged)
                        case "readerMemoryChanged":
                            continuation.yield(.readerMemoryChanged)
                        default:
                            break
                        }
                    } catch {
                        break
                    }
                }
                socket.cancel(with: .normalClosure, reason: nil)
                continuation.finish()
            }
            continuation.onTermination = { _ in
                receiveTask.cancel()
                socket.cancel(with: .goingAway, reason: nil)
            }
        }
    }

    // MARK: - Settings

    func getSettings() async throws -> ServiceSettings {
        try await request(method: "GET", path: "/api/settings")
    }

    func setOwnWriting(_ paths: [String]) async throws -> ServiceSettings {
        try await request(method: "PUT", path: "/api/settings/own-writing", body: OwnWritingRequest(ownWriting: paths))
    }

    func setBudget(_ budget: BudgetSettingsDTO) async throws -> ServiceSettings {
        try await request(method: "PUT", path: "/api/settings/budget", body: budget)
    }

    func setGate(_ gate: GateSettingsDTO) async throws -> ServiceSettings {
        try await request(method: "PUT", path: "/api/settings/gate", body: gate)
    }

    // MARK: - Agent

    func getAgent() async throws -> AgentStatusDTO {
        try await request(method: "GET", path: "/api/agent")
    }

    func setModel(_ model: ModelChoiceDTO?) async throws -> AgentStatusDTO {
        try await request(method: "PUT", path: "/api/settings/model", body: SetModelRequestDTO(model: model))
    }

    // MARK: - Reader Memory

    func getProfile() async throws -> ProfileResponseDTO {
        try await request(method: "GET", path: "/api/reader/profile")
    }

    func addProfileEntry(category: String, text: String) async throws -> ProfileEntryResponseDTO {
        try await request(
            method: "POST",
            path: "/api/reader/profile",
            body: ProfileEntryRequestDTO(category: category, text: text)
        )
    }

    func updateProfileEntry(id: String, category: String, text: String) async throws -> ProfileEntryResponseDTO {
        guard Self.isValidMemoryID(id) else { throw ServiceClientError.invalidIdentifier }
        return try await request(
            method: "PUT",
            path: "/api/reader/profile/\(id)",
            body: ProfileEntryRequestDTO(category: category, text: text)
        )
    }

    func deleteProfileEntry(id: String) async throws {
        guard Self.isValidMemoryID(id) else { throw ServiceClientError.invalidIdentifier }
        try await requestVoid(method: "DELETE", path: "/api/reader/profile/\(id)")
    }

    func getHistory() async throws -> HistoryResponseDTO {
        try await request(method: "GET", path: "/api/reader/history")
    }

    func deleteHistoryRecord(id: String) async throws {
        guard Self.isValidMemoryID(id) else { throw ServiceClientError.invalidIdentifier }
        try await requestVoid(method: "DELETE", path: "/api/reader/history/\(id)")
    }

    func clearHistory() async throws {
        try await requestVoid(method: "DELETE", path: "/api/reader/history")
    }

    // MARK: - Measurements & Usage

    func measurementReport(period: PeriodDTO) async throws -> MeasurementReportDTO {
        try await request(method: "POST", path: "/api/measurements/report", body: period)
    }

    func measurementExportData(period: PeriodDTO) async throws -> Data {
        try await requestData(method: "POST", path: "/api/measurements/export", body: period)
    }

    func usageSummary(period: PeriodDTO) async throws -> UsageSummaryDTO {
        try await request(method: "POST", path: "/api/usage", body: period)
    }

    // MARK: - Mobile Access

    func mobileStatus() async throws -> MobileHostStatusDTO {
        try await request(method: "GET", path: "/api/mobile")
    }

    /// Selects and enables an endpoint, or disables access with `nil` while keeping the selection
    /// and enrollments. A 409 means the listener could not open; its body names the problem.
    func setMobileEndpoint(_ endpoint: MobileEndpointDTO?) async throws {
        let payload = try JSONEncoder().encode(endpoint)
        _ = try await send(method: "PUT", path: "/api/mobile", bodyData: payload)
    }

    /// The QR payload as the service encoded it. The caller renders it without logging it.
    func mobilePairingCode() async throws -> Data {
        try await send(method: "POST", path: "/api/mobile/code", bodyData: nil)
    }

    func revokeMobileDevice(id: String) async throws {
        guard id.wholeMatch(of: /[a-f0-9]{32}/) != nil else { throw ServiceClientError.invalidIdentifier }
        try await requestVoid(method: "DELETE", path: "/api/mobile/devices/\(id)")
    }

    // MARK: - Transport

    private func request<Response: Decodable>(method: String, path: String) async throws -> Response {
        let data = try await send(method: method, path: path, bodyData: nil)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    private func request<Body: Encodable, Response: Decodable>(
        method: String,
        path: String,
        body: Body
    ) async throws -> Response {
        let payload = try JSONEncoder().encode(body)
        let data = try await send(method: method, path: path, bodyData: payload)
        return try JSONDecoder().decode(Response.self, from: data)
    }

    private func requestData<Body: Encodable>(method: String, path: String, body: Body) async throws -> Data {
        let payload = try JSONEncoder().encode(body)
        return try await send(method: method, path: path, bodyData: payload)
    }

    private func requestVoid(method: String, path: String) async throws {
        _ = try await send(method: method, path: path, bodyData: nil)
    }

    private func send(method: String, path: String, bodyData: Data?) async throws -> Data {
        let url = try loopbackURL(path: path)
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = method
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue("http://127.0.0.1:\(endpoint.port)", forHTTPHeaderField: "Origin")
        urlRequest.setValue("\(WebCoreView.secretCookieName)=\(secret.value)", forHTTPHeaderField: "Cookie")
        if let bodyData {
            urlRequest.httpBody = bodyData
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }

        let (data, response) = try await session.data(for: urlRequest, delegate: redirectBlocker)
        guard let http = response as? HTTPURLResponse else {
            throw ServiceClientError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            let apiError = data.isEmpty ? nil : (try? JSONDecoder().decode(ServiceAPIErrorBody.self, from: data))?.error
            logger.notice("Local service request \(method, privacy: .public) \(path, privacy: .public) failed with status \(http.statusCode, privacy: .public)")
            throw ServiceClientError.httpStatus(http.statusCode, code: apiError)
        }
        return data
    }

    /// Constructs a URL strictly pinned to `http://127.0.0.1:<endpoint.port>` for a relative API path.
    private func loopbackURL(path: String) throws -> URL {
        guard (1...65535).contains(endpoint.port),
              path.hasPrefix("/api/"),
              !path.contains(".."),
              !path.contains("?"),
              !path.contains("#")
        else {
            throw ServiceClientError.invalidPath
        }
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = endpoint.port
        components.path = path
        guard let url = components.url,
              url.scheme == "http",
              url.host() == "127.0.0.1",
              url.port == endpoint.port
        else {
            throw ServiceClientError.invalidPath
        }
        return url
    }

    /// Constructs the WebSocket URL strictly pinned to `ws://127.0.0.1:<endpoint.port>/events`.
    private func loopbackEventsURL() throws -> URL {
        guard (1...65535).contains(endpoint.port) else {
            throw ServiceClientError.invalidPath
        }
        var components = URLComponents()
        components.scheme = "ws"
        components.host = "127.0.0.1"
        components.port = endpoint.port
        components.path = "/events"
        guard let url = components.url,
              url.scheme == "ws",
              url.host() == "127.0.0.1",
              url.port == endpoint.port
        else {
            throw ServiceClientError.invalidPath
        }
        return url
    }

    /// Validates a lowercase UUID v4 matching `MemoryId` in `packages/protocol/src/memory.ts`.
    private static func isValidMemoryID(_ id: String) -> Bool {
        id.wholeMatch(of: /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/) != nil
    }
}

private nonisolated struct ServiceEventHeader: Decodable {
    let type: String
}

private final class LoopbackNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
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

enum ServiceClientError: Error, LocalizedError {
    case invalidPath
    case invalidIdentifier
    case invalidResponse
    case httpStatus(Int, code: String?)

    var errorDescription: String? {
        switch self {
        case .invalidPath, .invalidIdentifier, .invalidResponse:
            Localized.string("settings.error.request")
        case .httpStatus(409, "profileFull"):
            Localized.string("settings.memory.profileFull")
        case .httpStatus:
            Localized.string("settings.error.request")
        }
    }
}

private nonisolated struct ServiceAPIErrorBody: Decodable {
    let error: String
}

// MARK: - Protocol DTOs

/// `MobileEndpoint` in `packages/protocol/src/mobile.ts`.
nonisolated struct MobileEndpointDTO: Codable, Equatable, Hashable, Sendable {
    var address: String
    var port: Int
    var publicOrigin: String? = nil
}

/// `MobileHostStatus` in `packages/protocol/src/mobile.ts`.
nonisolated struct MobileHostStatusDTO: Decodable, Equatable, Sendable {
    struct Device: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let name: String
    }

    let enabled: Bool
    let endpoint: MobileEndpointDTO?
    let localEndpoint: MobileEndpointDTO?
    let domainOnline: Bool?
    let online: Bool
    let pairingCodeActive: Bool
    let problem: String?
    let addresses: [String]
    let devices: [Device]
}

nonisolated struct BudgetSettingsDTO: Codable, Equatable, Sendable {
    struct LowBudget: Codable, Equatable, Sendable {
        var importScan: Bool
        var rulesAhead: Bool
        var markers: Bool?
        var prepared: Bool?
    }
    var mode: String
    var proactive: Bool?
    var lowBudget: LowBudget
    var tokenBudget: String?
}

nonisolated struct GateSettingsDTO: Codable, Equatable, Sendable {
    var link: Bool
    var image: Bool
}

nonisolated struct ServiceSettings: Codable, Equatable, Sendable {
    let library: String
    var ownWriting: [String]
    var budget: BudgetSettingsDTO
    var gate: GateSettingsDTO
}

private nonisolated struct OwnWritingRequest: Encodable {
    let ownWriting: [String]
}

nonisolated struct ModelChoiceDTO: Codable, Equatable, Hashable, Sendable {
    let provider: String
    let id: String
}

nonisolated struct ProviderStatusDTO: Codable, Equatable, Identifiable, Sendable {
    struct EndpointInfo: Codable, Equatable, Sendable {
        let baseUrl: String
    }
    let id: String
    let name: String
    let subscription: Bool?
    let hasCredential: Bool
    let agreed: Bool
    let endpoint: EndpointInfo?
}

nonisolated struct ModelSummaryDTO: Codable, Equatable, Sendable {
    let provider: String
    let id: String
    let name: String
    let contextWindow: Int

    var uniqueID: String { "\(provider)/\(id)" }
    var choice: ModelChoiceDTO { ModelChoiceDTO(provider: provider, id: id) }
}

nonisolated struct RefusedEndpointDTO: Codable, Equatable, Sendable {
    let id: String?
    let name: String?
    let problem: String
}

nonisolated struct AgentStatusDTO: Codable, Equatable, Sendable {
    let providers: [ProviderStatusDTO]
    let model: ModelChoiceDTO?
    let chosen: ModelChoiceDTO?
    let models: [ModelSummaryDTO]
    let refusedEndpoints: [RefusedEndpointDTO]
}

private nonisolated struct SetModelRequestDTO: Encodable {
    let model: ModelChoiceDTO?

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let model {
            try container.encode(model, forKey: .model)
        } else {
            try container.encodeNil(forKey: .model)
        }
    }

    private enum CodingKeys: String, CodingKey { case model }
}

nonisolated struct ProfileEntryDTO: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let category: String
    let text: String
    let origin: String
    let untrustedContext: Bool?
    let createdAt: Double
    let updatedAt: Double
}

nonisolated struct ProfileResponseDTO: Codable, Equatable, Sendable {
    let entries: [ProfileEntryDTO]
}

nonisolated struct ProfileEntryRequestDTO: Encodable, Sendable {
    let category: String
    let text: String
}

nonisolated struct ProfileEntryResponseDTO: Codable, Equatable, Sendable {
    let entry: ProfileEntryDTO
}

nonisolated struct ExplainedSummaryDTO: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let term: String
    let sourceId: String
    let sourceTitle: String
    let versionId: String
    let blockId: String
    let createdAt: Double
}

nonisolated struct HistoryResponseDTO: Codable, Equatable, Sendable {
    let explained: [ExplainedSummaryDTO]
    let passages: Int
}

nonisolated struct PeriodDTO: Encodable, Equatable, Sendable {
    let from: Int?
    let to: Int?

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let from { try container.encode(from, forKey: .from) } else { try container.encodeNil(forKey: .from) }
        if let to { try container.encode(to, forKey: .to) } else { try container.encodeNil(forKey: .to) }
    }

    private enum CodingKeys: String, CodingKey { case from, to }
}

nonisolated struct ShareDTO: Codable, Equatable, Sendable {
    let count: Int
    let of: Int
    let threshold: Double
    let bound: String

    var ratio: Double? {
        of > 0 ? Double(count) / Double(of) : nil
    }

    var isConfirmed: Bool? {
        guard let ratio else { return nil }
        return bound == "atMost" ? ratio <= threshold : ratio >= threshold
    }
}

nonisolated struct MeasurementReportDTO: Codable, Equatable, Sendable {
    struct Sessions: Codable, Equatable, Sendable {
        let count: Int
        let long: Int
        let medianLength: Double?
    }
    struct Started: Codable, Equatable, Sendable {
        let operations: Int
        let conversations: Int
        let rules: Int
    }
    struct Willingness: Codable, Equatable, Sendable {
        let sessionsWithStart: ShareDTO
        let patchesKept: ShareDTO
    }
    struct Reuse: Codable, Equatable, Sendable {
        let displayedAgain: ShareDTO
        let opened: ShareDTO
    }
    struct Listings: Codable, Equatable, Sendable {
        let pending: Int
        let verified: Int
        let failed: Int
        let unverified: Int
    }
    struct Accuracy: Codable, Equatable, Sendable {
        let inspected: ShareDTO
        let listings: Listings
    }
    struct Pace: Codable, Equatable, Sendable {
        let ready: ShareDTO
    }

    let sessions: Sessions
    let started: Started
    let willingness: Willingness
    let reuse: Reuse
    let accuracy: Accuracy
    let pace: Pace
}

nonisolated struct UsageTotalsDTO: Codable, Equatable, Sendable {
    let calls: Int
    let input: Int
    let output: Int
    let cacheRead: Int
    let cacheWrite: Int
    let reasoning: Int?
    let cost: Double
}

nonisolated struct UsageByOperationDTO: Codable, Equatable, Identifiable, Sendable {
    let operation: String
    let calls: Int
    let input: Int
    let output: Int
    let cacheRead: Int
    let cacheWrite: Int
    let reasoning: Int?
    let cost: Double

    var id: String { operation }
}

nonisolated struct UsageBySourceDTO: Codable, Equatable, Identifiable, Sendable {
    let sourceId: String
    let title: String?
    let calls: Int
    let input: Int
    let output: Int
    let cacheRead: Int
    let cacheWrite: Int
    let reasoning: Int?
    let cost: Double

    var id: String { sourceId }
}

nonisolated struct UsageSummaryDTO: Codable, Equatable, Sendable {
    let incompleteVoice: Bool?
    let total: UsageTotalsDTO
    let byOperation: [UsageByOperationDTO]
    let bySource: [UsageBySourceDTO]
}
