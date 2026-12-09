import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

/// The desktop side of phone access: the listener's endpoint, the pairing code, and the enrolled
/// phones, administered over the loopback routes described in `docs/mobile-pairing-protocol.md`.
///
/// The pairing code carries a secret, so it lives only in memory, is never logged, and is dropped
/// when it expires, when a phone redeems it, or when the service restarts.
@Observable
final class MobileAccessModel {
    struct PairingCode: Equatable {
        let image: NSImage
        let expires: Date
    }

    static let defaultPort = 48620
    static let codeLifetime: TimeInterval = 120

    private(set) var status: MobileHostStatusDTO?
    var draftAddress: String?
    var draftPort = String(MobileAccessModel.defaultPort)
    private(set) var code: PairingCode?
    private(set) var busy = false
    var error: String?
    var revoking: MobileHostStatusDTO.Device?

    /// Called with whether access is enabled each time a status arrives from the service.
    var onHostingChange: ((Bool) -> Void)?

    private var client: ServiceClient?
    private var generation: UInt64 = 0
    private var watchTask: Task<Void, Never>?
    private var deviceCountAtCode: Int?

    var hosting: Bool { status?.enabled == true }

    var draftEndpoint: MobileEndpointDTO? {
        guard let address = draftAddress, let port = Int(draftPort), (1024...65535).contains(port)
        else { return nil }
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
        code = nil
        busy = false
        revoking = nil
    }

    /// Polls while the Phones tab is on screen, so the online state and a newly paired phone appear
    /// without a manual reload.
    func watch(_ active: Bool) {
        watchTask?.cancel()
        watchTask = nil
        guard active else { return }
        watchTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    func refresh() async {
        guard let client else { return }
        let current = generation
        do {
            let next = try await client.mobileStatus()
            guard current == generation else { return }
            apply(next)
        } catch {
            guard current == generation else { return }
            self.error = Localized.string("settings.mobile.error.status")
        }
    }

    private func apply(_ next: MobileHostStatusDTO) {
        let wasHosting = status?.enabled
        if status == nil, let endpoint = next.endpoint {
            // The fields start at the saved endpoint; later polls leave the reader's edits alone.
            draftAddress = endpoint.address
            draftPort = String(endpoint.port)
        }
        status = next
        if draftAddress.map(next.addresses.contains) != true {
            draftAddress = next.addresses.first(where: { !$0.contains(":") }) ?? next.addresses.first
        }
        if !next.online { code = nil }
        if let count = deviceCountAtCode, next.devices.count > count {
            // A phone redeemed the code, which the service has already invalidated.
            code = nil
            deviceCountAtCode = nil
        }
        if wasHosting != next.enabled { onHostingChange?(next.enabled) }
    }

    func setEnabled(_ enabled: Bool) async {
        if enabled {
            guard let endpoint = draftEndpoint else {
                error = Localized.string("settings.mobile.error.port")
                return
            }
            await put(endpoint)
        } else {
            await put(nil)
        }
    }

    func applyDraft() async {
        guard let endpoint = draftEndpoint else {
            error = Localized.string("settings.mobile.error.port")
            return
        }
        await put(endpoint)
    }

    private func put(_ endpoint: MobileEndpointDTO?) async {
        guard let client, !busy else { return }
        let current = generation
        busy = true
        code = nil
        defer { if current == generation { busy = false } }
        do {
            try await client.setMobileEndpoint(endpoint)
            guard current == generation else { return }
            error = nil
        } catch ServiceClientError.httpStatus(409, let problem) {
            guard current == generation else { return }
            error = Self.describe(problem: problem) ?? Localized.string("settings.mobile.problem.endpoint")
        } catch {
            guard current == generation else { return }
            self.error = Localized.string("settings.mobile.error.change")
        }
        await refresh()
    }

    func newCode() async {
        guard let client, !busy else { return }
        let current = generation
        busy = true
        defer { if current == generation { busy = false } }
        do {
            let payload = try await client.mobilePairingCode()
            guard current == generation else { return }
            guard let image = Self.qrImage(payload) else { throw ServiceClientError.invalidResponse }
            code = PairingCode(image: image, expires: Date().addingTimeInterval(Self.codeLifetime))
            deviceCountAtCode = status?.devices.count
            error = nil
        } catch {
            guard current == generation else { return }
            code = nil
            self.error = Localized.string("settings.mobile.error.code")
            await refresh()
        }
    }

    func expireCode() {
        code = nil
        deviceCountAtCode = nil
    }

    func revoke(_ device: MobileHostStatusDTO.Device) async {
        guard let client else { return }
        let current = generation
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

struct MobileSettingsTab: View {
    @Bindable var store: SettingsStore

    private var model: MobileAccessModel { store.mobile }

    var body: some View {
        Form {
            if let status = model.status {
                accessSection(status)
                if status.enabled {
                    pairingSection(status)
                }
                devicesSection(status)
            } else {
                Section {
                    HStack {
                        ProgressView().controlSize(.small)
                        Text(verbatim: Localized.string("settings.mobile.loading"))
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
        .formStyle(.grouped)
        .onAppear { model.watch(true) }
        .onDisappear { model.watch(false) }
        .alert(
            Localized.string("settings.mobile.revoke.title"),
            isPresented: Binding(get: { model.revoking != nil }, set: { if !$0 { model.revoking = nil } }),
            presenting: model.revoking
        ) { device in
            Button(Localized.string("settings.mobile.revoke.confirm"), role: .destructive) {
                Task { await model.revoke(device) }
            }
            Button(Localized.string("notice.cancel"), role: .cancel) {}
        } message: { device in
            Text(verbatim: Localized.string("settings.mobile.revoke.body", device.name))
        }
    }

    @ViewBuilder
    private func accessSection(_ status: MobileHostStatusDTO) -> some View {
        Section {
            Toggle(isOn: Binding(
                get: { status.enabled },
                set: { enabled in Task { await model.setEnabled(enabled) } }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: Localized.string("settings.mobile.enable"))
                    Text(verbatim: Localized.string("settings.mobile.enableHelp"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .disabled(model.busy || (!status.enabled && model.draftEndpoint == nil))

            if status.addresses.isEmpty {
                Text(verbatim: Localized.string("settings.mobile.noAddresses"))
                    .foregroundStyle(.secondary)
            } else {
                Picker(Localized.string("settings.mobile.address"), selection: Binding(
                    get: { model.draftAddress ?? "" },
                    set: { model.draftAddress = $0 }
                )) {
                    ForEach(status.addresses, id: \.self) { address in
                        Text(verbatim: address).tag(address)
                    }
                }
            }
            HStack {
                Text(verbatim: Localized.string("settings.mobile.port"))
                Spacer()
                TextField("", text: Binding(get: { model.draftPort }, set: { model.draftPort = $0 }))
                    .labelsHidden()
                    .multilineTextAlignment(.trailing)
                    .frame(width: 90)
            }
            if status.enabled && model.draftDiffers {
                HStack {
                    Text(verbatim: Localized.string("settings.mobile.applyHelp"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(Localized.string("settings.mobile.apply")) {
                        Task { await model.applyDraft() }
                    }
                    .disabled(model.busy || model.draftEndpoint == nil)
                }
            }
            if status.enabled {
                statusLine(status)
            }
            if let error = model.error {
                Label {
                    Text(verbatim: error).fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
                .font(.callout)
            }
        } header: {
            Text(verbatim: Localized.string("settings.mobile.access"))
        } footer: {
            Text(verbatim: Localized.string("settings.mobile.firewall"))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func statusLine(_ status: MobileHostStatusDTO) -> some View {
        HStack(spacing: 8) {
            Circle()
                .fill(status.online ? Color.green : Color.orange)
                .frame(width: 8, height: 8)
            if status.online, let endpoint = status.endpoint {
                Text(verbatim: Localized.string("settings.mobile.online", MobileAccessModel.origin(endpoint)))
                    .textSelection(.enabled)
            } else {
                Text(verbatim: MobileAccessModel.describe(problem: status.problem)
                    ?? Localized.string("settings.mobile.offline"))
            }
        }
        .font(.callout)
    }

    @ViewBuilder
    private func pairingSection(_ status: MobileHostStatusDTO) -> some View {
        Section(Localized.string("settings.mobile.pair")) {
            if let code = model.code {
                HStack(alignment: .top, spacing: 20) {
                    Image(nsImage: code.image)
                        .interpolation(.none)
                        .resizable()
                        .frame(width: 184, height: 184)
                        .padding(8)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                        .accessibilityLabel(Text(verbatim: Localized.string("settings.mobile.codeLabel")))
                    VStack(alignment: .leading, spacing: 10) {
                        Text(verbatim: Localized.string("settings.mobile.scanHelp"))
                            .fixedSize(horizontal: false, vertical: true)
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            let remaining = Int(code.expires.timeIntervalSince(context.date).rounded(.up))
                            Text(verbatim: Localized.string(
                                "settings.mobile.expires",
                                String(format: "%d:%02d", max(0, remaining) / 60, max(0, remaining) % 60)
                            ))
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .onChange(of: remaining <= 0) { _, expired in
                                if expired { model.expireCode() }
                            }
                        }
                        Button(Localized.string("settings.mobile.newCode")) {
                            Task { await model.newCode() }
                        }
                        .disabled(model.busy || !status.online)
                    }
                }
                .padding(.vertical, 4)
            } else {
                HStack {
                    Text(verbatim: Localized.string("settings.mobile.pairHelp"))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(Localized.string("settings.mobile.showCode")) {
                        Task { await model.newCode() }
                    }
                    .disabled(model.busy || !status.online)
                }
            }
        }
    }

    @ViewBuilder
    private func devicesSection(_ status: MobileHostStatusDTO) -> some View {
        Section(Localized.string("settings.mobile.devices")) {
            if status.devices.isEmpty {
                Text(verbatim: Localized.string("settings.mobile.noDevices"))
                    .foregroundStyle(.secondary)
            } else {
                ForEach(status.devices) { device in
                    HStack {
                        Image(systemName: "iphone")
                            .foregroundStyle(.secondary)
                        Text(verbatim: device.name)
                        Spacer()
                        Button(Localized.string("settings.mobile.revoke")) {
                            model.revoking = device
                        }
                    }
                }
            }
        }
    }
}
