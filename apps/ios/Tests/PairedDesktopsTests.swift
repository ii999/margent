import Foundation
import Testing
@testable import Margent

struct PairedDesktopsTests {
    private func desktop(
        pin: String = UUID().uuidString, endpoint: String = "https://192.168.1.42:4318", routes: DesktopRoutes? = nil
    ) -> PairedDesktop {
        PairedDesktop(
            pin: pin, endpoint: URL(string: endpoint)!, name: "Study", deviceID: "phone", credential: "secret",
            routes: routes)
    }

    /// Uses the simulator's Keychain and touches only the item that it adds.
    @Test func keepsOneKeychainItemForEachDesktop() throws {
        var saved = desktop()
        defer { try? PairedDesktops.remove(pin: saved.pin) }
        func stored() throws -> [PairedDesktop] { try PairedDesktops.all().filter { $0.pin == saved.pin } }

        try PairedDesktops.save(saved)
        #expect(try stored() == [saved])
        saved.endpoint = URL(string: "https://192.168.1.43:4318")!
        saved.credential = "renewed"
        try PairedDesktops.save(saved)
        #expect(try stored() == [saved])
        try PairedDesktops.remove(pin: saved.pin)
        #expect(try stored().isEmpty)
        try PairedDesktops.remove(pin: saved.pin)
    }

    @Test func triesTheLocalAddressBeforeDiscoveryAndTheDomain() {
        let local = URL(string: "https://192.168.1.42:4318")!
        let domain = URL(string: "https://books.example.com")!
        func routes(automatic: Bool, local: URL?) -> DesktopRoutes {
            DesktopRoutes(name: "Study", automatic: automatic, local: local?.absoluteString, domain: domain.absoluteString)
        }
        #expect(desktop().connectionPlan == [.saved(local), .discovery])
        #expect(desktop(routes: routes(automatic: true, local: local)).connectionPlan
            == [.saved(local), .discovery, .saved(domain)])
        #expect(desktop(endpoint: domain.absoluteString).connectionPlan == [.saved(domain), .discovery])
        #expect(desktop(endpoint: domain.absoluteString, routes: routes(automatic: true, local: nil)).connectionPlan
            == [.discovery, .saved(domain)])
    }
}
