import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// The desktop manages mobile access, codes and devices through the loopback service.
///
/// The pairing code carries a secret, so it lives only in memory, is never logged, and is dropped
/// when it expires, when a phone redeems it, or when the service restarts.
@Observable
final class MobileAccessModel {
    struct PairingCode: Equatable {
        let payload: String
        let image: NSImage
        let expires: Date
    }

    static let defaultPort = 48620
    static let codeLifetime: TimeInterval = 120

    private(set) var status: MobileHostStatusDTO?
    var draftAddress: String?
    var draftPort = String(MobileAccessModel.defaultPort)
    var automatic = true
    var useTunnel = false
    var publicAddress = ""
    private(set) var code: PairingCode?
    private(set) var codeCopied = false
    enum PairingResult: Equatable {
        case paired(MobileHostStatusDTO.Device)
        case inactive
    }

    private(set) var result: PairingResult?
    private(set) var statusUnavailable = false
    private(set) var busy = false
    var error: String?
    var revoking: MobileHostStatusDTO.Device?

    /// Called with whether access is enabled each time a status arrives from the service.
    var onHostingChange: ((Bool) -> Void)?

    private var client: ServiceClient?
    private var generation: UInt64 = 0
    private var watchTask: Task<Void, Never>?
    private var devicesAtCode = Set<String>()
    private var visibilityID = 0
    private var refreshID = 0
    private var copiedChangeCount: Int?
    private var copiedResetTask: Task<Void, Never>?

    var hosting: Bool { status?.enabled == true }

    var publicOrigin: String? {
        var text = publicAddress.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if text.hasSuffix("/") { text.removeLast() }
        guard text.utf8.count <= 261,
              text.wholeMatch(of: /https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/) != nil
        else { return nil }
        return text
    }

    var validPort: Int? {
        guard draftPort.wholeMatch(of: /[0-9]{1,5}/) != nil,
              let value = Int(draftPort), (1024...65535).contains(value) else { return nil }
        return value
    }

    var draftEndpoint: MobileEndpointDTO? {
        guard let port = validPort else { return nil }
        if useTunnel {
            guard let publicOrigin else { return nil }
            return MobileEndpointDTO(address: automatic ? "auto" : "127.0.0.1", port: port, publicOrigin: publicOrigin)
        }
        if automatic { return MobileEndpointDTO(address: "auto", port: port) }
        guard let address = draftAddress, status?.addresses.contains(address) == true else { return nil }
        return MobileEndpointDTO(address: address, port: port)
    }

    /// Whether the endpoint fields differ from the endpoint the service is using.
    var draftDiffers: Bool { draftEndpoint != status?.endpoint }

    func setClient(_ client: ServiceClient) {
        clearClient()
        self.client = client
        Task { await refresh() }
    }

    func clearClient() {
        generation &+= 1
        client = nil
        status = nil
        statusUnavailable = false
        error = nil
        result = nil
        clearCode()
        busy = false
        revoking = nil
    }

    func watch(_ active: Bool) {
        watchTask?.cancel()
        watchTask = nil
        guard active else {
            visibilityID &+= 1
            hideCode()
            return
        }
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                if let self, !self.busy { await self.refresh() }
                try? await Task.sleep(for: .seconds(self?.code == nil ? 2 : 1))
            }
        }
    }

    func refresh() async {
        guard let client else { return }
        refreshID &+= 1
        let request = refreshID
        let current = generation
        do {
            let next = try await client.mobileStatus()
            guard current == generation, request == refreshID, !Task.isCancelled else { return }
            statusUnavailable = false
            let wasHosting = status?.enabled
            let initial = status == nil
            status = next
            if initial { resetDraft() }
            if draftAddress == nil || (automatic && draftAddress.map(next.addresses.contains) != true) {
                draftAddress = preferredAddress
            }
            if let code, !next.online || !next.pairingCodeActive || code.expires <= Date() {
                let added = next.devices.first { !devicesAtCode.contains($0.id) }
                result = added.map(PairingResult.paired) ?? .inactive
                clearCode()
            }
            if case .paired(let device) = result, !next.devices.contains(where: { $0.id == device.id }) {
                result = nil
            }
            if wasHosting != next.enabled { onHostingChange?(next.enabled) }
        } catch {
            guard current == generation, request == refreshID, !Task.isCancelled else { return }
            statusUnavailable = true
            hideCode()
        }
    }

    private var preferredAddress: String? {
        status?.addresses.first(where: { !$0.contains(":") }) ?? status?.addresses.first
    }

    func resetDraft() {
        let selected = status?.endpoint
        automatic = selected == nil || selected?.address == "auto"
        useTunnel = selected?.publicOrigin != nil
        draftAddress = automatic || useTunnel ? preferredAddress : selected?.address
        draftPort = String(selected?.port ?? Self.defaultPort)
        publicAddress = selected?.publicOrigin ?? ""
        error = nil
    }

    func setEnabled(_ enabled: Bool) async {
        guard !enabled || draftEndpoint != nil else { return }
        await put(enabled ? draftEndpoint : nil)
    }

    func applyDraft() async {
        guard let endpoint = draftEndpoint else { return }
        await put(endpoint)
    }

    private func put(_ endpoint: MobileEndpointDTO?) async {
        guard let client, !busy else { return }
        let current = generation
        refreshID &+= 1
        busy = true
        error = nil
        hideCode()
        defer { if current == generation { busy = false } }
        do {
            if endpoint != nil {
                await DesktopCredentials.shared.retryPairingIfNeeded()
                guard current == generation, !Task.isCancelled else { return }
            }
            try await client.setMobileEndpoint(endpoint)
        } catch ServiceClientError.httpStatus(409, let problem) {
            guard current == generation else { return }
            await refresh()
            // The service saves a valid selection even if the network is temporarily unavailable.
            if status?.problem == nil {
                self.error = Self.describe(problem: problem) ?? Localized.string("settings.mobile.problem.endpoint")
            }
            return
        } catch {
            guard current == generation else { return }
            self.error = Localized.string("settings.mobile.error.change")
        }
        guard current == generation else { return }
        await refresh()
    }

    func newCode() async {
        guard let client, !busy, !statusUnavailable, draftEndpoint != nil else { return }
        let current = generation
        let visible = visibilityID
        if !hosting || draftDiffers || status?.online != true {
            await applyDraft()
            guard current == generation, visible == visibilityID, error == nil,
                  hosting, status?.online == true, !draftDiffers, !statusUnavailable else { return }
        }
        refreshID &+= 1
        busy = true
        hideCode()
        let requested = Date()
        defer { if current == generation { busy = false } }
        do {
            let payload = try await client.mobilePairingCode()
            guard current == generation, visible == visibilityID else { return }
            guard let text = String(data: payload, encoding: .utf8),
                  let image = Self.qrImage(payload)
            else { throw ServiceClientError.invalidResponse }
            code = PairingCode(
                payload: text,
                image: image,
                expires: requested.addingTimeInterval(Self.codeLifetime)
            )
            devicesAtCode = Set(status?.devices.map(\.id) ?? [])
            error = nil
        } catch {
            guard current == generation, visible == visibilityID else { return }
            self.error = Localized.string("settings.mobile.error.code")
            await refresh()
        }
    }

    func hideCode() {
        clearCode()
        result = nil
    }

    func copyCode() {
        guard let code, !busy, !statusUnavailable else { return }
        guard code.expires > Date() else {
            expireCode()
            return
        }
        let payload = code.payload
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        guard pasteboard.setString(payload, forType: .string) else {
            error = Localized.string("settings.mobile.error.copy")
            return
        }
        error = nil
        copiedChangeCount = pasteboard.changeCount
        codeCopied = true
        copiedResetTask?.cancel()
        copiedResetTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            self?.codeCopied = false
        }
    }

    func expireCode() {
        guard code != nil else { return }
        result = .inactive
        clearCode()
    }

    private func clearCopiedPasteboardIfUnchanged() {
        guard let copiedChangeCount else { return }
        self.copiedChangeCount = nil
        let pasteboard = NSPasteboard.general
        if pasteboard.changeCount == copiedChangeCount {
            pasteboard.clearContents()
        }
    }

    private func clearCode() {
        code = nil
        devicesAtCode = []
        copiedResetTask?.cancel()
        copiedResetTask = nil
        codeCopied = false
        clearCopiedPasteboardIfUnchanged()
    }

    func revoke(_ device: MobileHostStatusDTO.Device) async {
        guard let client, !busy else { return }
        let current = generation
        refreshID &+= 1
        busy = true
        defer { if current == generation { busy = false } }
        do {
            try await client.revokeMobileDevice(id: device.id)
            guard current == generation else { return }
            error = nil
        } catch {
            guard current == generation else { return }
            self.error = Localized.string("settings.mobile.error.revoke")
        }
        await refresh()
    }

    /// The service reports problems as fixed English sentences; the shell shows them in the
    /// reader's language.
    static func describe(problem: String?) -> String? {
        guard let problem else { return nil }
        let key: String? = switch problem {
        case "Cannot read mobile access settings.", "Cannot commit mobile access settings.":
            "settings.mobile.problem.storage"
        case "Invalid desktop TLS identity.", "Desktop TLS identity is unavailable.":
            "settings.mobile.problem.identity"
        case "Cannot inspect network addresses.": "settings.mobile.problem.addresses"
        case "Selected address is unavailable.": "settings.mobile.problem.addressGone"
        case "Selected port is already in use.": "settings.mobile.problem.portInUse"
        case "Mobile listener failed.", "Cannot start mobile access.",
             "Cannot open the selected network endpoint.":
            "settings.mobile.problem.endpoint"
        default: nil
        }
        return key.map(Localized.string) ?? problem
    }

    static func origin(_ endpoint: MobileEndpointDTO) -> String {
        if let publicOrigin = endpoint.publicOrigin { return publicOrigin }
        let host = endpoint.address.contains(":") ? "[\(endpoint.address)]" : endpoint.address
        return "https://\(host):\(endpoint.port)"
    }

    private static func qrImage(_ payload: Data) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = payload
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else {
            return nil
        }
        let representation = NSCIImageRep(ciImage: output)
        let image = NSImage(size: representation.size)
        image.addRepresentation(representation)
        return image
    }
}
