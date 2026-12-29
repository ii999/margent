import Foundation
import Testing
@testable import Margent

struct PairingCodeTests {
    private static let pin = String(repeating: "a", count: 64)
    private static let secret = String(repeating: "0123456789abcdef", count: 4)

    private func scan(_ version: Int, _ endpoint: String) -> PairingCode.Scan {
        decode(#"{"version":\#(version),"endpoint":"\#(endpoint)","pin":"\#(Self.pin)","secret":"\#(Self.secret)"}"#)
    }

    private func decode(_ text: String) -> PairingCode.Scan { PairingCode.decode(Data(text.utf8)) }

    @Test(arguments: [
        (1, "https://192.168.1.42:4318", "192.168.1.42", "192.168.1.42"),
        (1, "https://[fd00::1]:8443", "fd00::1", "[fd00::1]"),
        (2, "https://books.example.com", "books.example.com", "books.example.com"),
    ])
    func readsTheEndpointOfAValidCode(version: Int, endpoint: String, host: String, shown: String) throws {
        guard case .pair(let code) = scan(version, endpoint) else {
            Issue.record("The code was refused")
            return
        }
        #expect(code.endpoint.absoluteString == endpoint)
        #expect(code.endpoint.bareHost == host)
        #expect(code.endpoint.displayHost == shown)
        #expect(code.pin == Self.pin)
        #expect(code.secret == Self.secret)
    }

    @Test func namesTheApplicationToUpdateBeforeReadingOtherFields() {
        #expect(decode(#"{"version":3}"#) == .update(.phone))
        #expect(decode(#"{"version":0,"endpoint":"not-even-a-url"}"#) == .update(.desktop))
    }

    @Test(arguments: [
        #"{"version":"1"}"#, #"{"version":true}"#, #"{"version":1.5}"#, #"{"version":-1}"#, "not json",
    ])
    func refusesAMalformedVersion(text: String) {
        #expect(decode(text) == .invalid)
    }

    @Test(arguments: [
        "http://192.168.1.1:4318", "https://example.com:4318", "https://192.168.1.1:443",
        "https://192.168.1.1:65536", "https://192.168.1.256:4318", "https://192.168.1.1:4318/",
        "https://user@192.168.1.1:4318", "https://books.example.com",
    ])
    func acceptsOnlyAnAddressWithAPortInALocalCode(endpoint: String) {
        #expect(scan(1, endpoint) == .invalid)
    }

    @Test(arguments: [
        "https://127.0.0.1:8443", "https://127.0.0.1", "https://a..com", "http://example.com",
        "https://user@example.com", "https://books.example.com:443", "https://books.example.com/",
        "https://books.example.com?q",
    ])
    func acceptsOnlyABareDomainInADomainCode(endpoint: String) {
        #expect(scan(2, endpoint) == .invalid)
    }
}
