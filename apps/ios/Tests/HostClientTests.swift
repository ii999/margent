import Foundation
import Testing
@testable import Margent

struct HostClientTests {
    private let credential = String(repeating: "c", count: 64)
    private let otherPin = String(repeating: "0", count: 64)

    private func client(_ desktop: TestDesktop, pin: String = TestDesktop.pin) -> HostClient {
        HostClient(connection: PinnedConnection(endpoint: desktop.endpoint, pin: pin))
    }

    @Test func checksACredentialAtThePinnedDesktop() async throws {
        let desktop = try await TestDesktop { _ in
            .init(body: #"{"deviceId":"phone","routes":{"name":"Study","automatic":true,"domain":"https://books.example.com"}}"#)
        }
        let routes = DesktopRoutes(name: "Study", automatic: true, local: nil, domain: "https://books.example.com")
        #expect(await client(desktop).checkSession(credential: credential) == .ready(routes))
        let request = try #require(desktop.requests.first)
        #expect(request.method == "POST")
        #expect(request.path == "/mobile/session")
        #expect(request.headers["authorization"] == "Bearer \(credential)")
    }

    @Test func sendsNothingToADesktopWithAnotherKey() async throws {
        let desktop = try await TestDesktop { _ in .init(body: #"{"deviceId":"phone"}"#) }
        let client = client(desktop, pin: otherPin)
        #expect(await client.checkSession(credential: credential) == .identityChanged)
        #expect(await client.pair(secret: "secret", name: "iPhone", proof: credential) == .identityChanged)
        #expect(desktop.requests.isEmpty)
    }

    @Test func doesNotFollowARedirect() async throws {
        let desktop = try await TestDesktop { _ in .init(status: 307, headers: ["Location": "/elsewhere"]) }
        #expect(await client(desktop).checkSession(credential: credential) == .unreachable(.badServerResponse))
        #expect(desktop.requests.map(\.path) == ["/mobile/session"])
    }

    @Test(arguments: [
        (401, "", HostClient.Check.revoked),
        (409, #"{"update":"desktop"}"#, .incompatible(.desktop)),
        (500, "", .unreachable(.badServerResponse)),
    ])
    func tellsRefusalsOfACredentialApart(status: Int, body: String, expected: HostClient.Check) async throws {
        let desktop = try await TestDesktop { _ in .init(status: status, body: body) }
        #expect(await client(desktop).checkSession(credential: credential) == expected)
    }

    @Test func pairsWithTheSecretAndTheEarlierCredential() async throws {
        let issued = String(repeating: "d", count: 64)
        let desktop = try await TestDesktop { _ in
            .init(body: #"{"deviceId":"phone","credential":"\#(issued)"}"#)
        }
        #expect(await client(desktop).pair(secret: "secret", name: "iPhone", proof: credential)
            == .paired(deviceID: "phone", credential: issued))
        let request = try #require(desktop.requests.first)
        #expect(request.path == "/mobile/pair")
        #expect(request.headers["authorization"] == "Bearer \(credential)")
        #expect(request.json?["secret"] as? String == "secret")
        #expect(request.json?["name"] as? String == "iPhone")
        #expect(request.json?["version"] as? Int == 1)
    }

    @Test func refusesAnExpiredCodeAndAMalformedCredential() async throws {
        let expired = try await TestDesktop { _ in .init(status: 403) }
        #expect(await client(expired).pair(secret: "secret", name: "iPhone", proof: nil) == .refused)
        #expect(expired.requests.first?.headers["authorization"] == nil)
        let malformed = try await TestDesktop { _ in .init(body: #"{"deviceId":"phone","credential":"short"}"#) }
        #expect(await client(malformed).pair(secret: "secret", name: "iPhone", proof: nil)
            == .unreachable(.badServerResponse))
    }
}
