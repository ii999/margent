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
        let payload: String
        let image: NSImage
        let expires: Date
    }

    static let defaultPort = 48620
    static let codeLifetime: TimeInterval = 120

    private(set) var status: MobileHostStatusDTO?
    var draftAddress: String?
    var draftPort = String(MobileAccessModel.defaultPort)
    var useTunnel = false
    var publicAddress = ""
    private(set) var code: PairingCode?
    private(set) var codeCopied = false
    private(set) var busy = false
    var error: String?
    var revoking: MobileHostStatusDTO.Device?

    /// Called with whether access is enabled each time a status arrives from the service.
    var onHostingChange: ((Bool) -> Void)?

    private var client: ServiceClient?
    private var generation: UInt64 = 0
    private var watchTask: Task<Void, Never>?
    private var deviceCountAtCode: Int?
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

    var draftEndpoint: MobileEndpointDTO? {
        guard let port = Int(draftPort), (1024...65535).contains(port) else { return nil }
        if useTunnel {
            guard let publicOrigin else { return nil }
            return MobileEndpointDTO(address: "127.0.0.1", port: port, publicOrigin: publicOrigin)
        }
        guard let address = draftAddress else { return nil }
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
        clearCode()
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
        let shown = code
        do {
            let next = try await client.mobileStatus()
            guard current == generation else { return }
            // An answer requested before the code on screen was issued says nothing about that code.
            apply(next, codeIsCurrent: shown == code)
        } catch {
            guard current == generation else { return }
            self.error = Localized.string("settings.mobile.error.status")
        }
    }

    private func apply(_ next: MobileHostStatusDTO, codeIsCurrent: Bool) {
        let wasHosting = status?.enabled
        if status == nil, let endpoint = next.endpoint {
            // The fields start at the saved endpoint; later polls leave the reader's edits alone.
            draftAddress = endpoint.address
            draftPort = String(endpoint.port)
            useTunnel = endpoint.publicOrigin != nil
            publicAddress = endpoint.publicOrigin ?? ""
        }
        status = next
        if draftAddress.map(next.addresses.contains) != true {
            draftAddress = next.addresses.first(where: { !$0.contains(":") }) ?? next.addresses.first
        }
        if !next.online || (codeIsCurrent && !next.pairingCodeActive) { clearCode() }
        if let count = deviceCountAtCode, next.devices.count > count {
            // A phone redeemed the code, which the service has already invalidated.
            clearCode()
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
        clearCode()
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
            guard let text = String(data: payload, encoding: .utf8),
                  let image = Self.qrImage(payload)
            else { throw ServiceClientError.invalidResponse }
            clearCopiedPasteboardIfUnchanged()
            copiedResetTask?.cancel()
            copiedResetTask = nil
            codeCopied = false
            code = PairingCode(
                payload: text,
                image: image,
                expires: Date().addingTimeInterval(Self.codeLifetime)
            )
            deviceCountAtCode = status?.devices.count
            error = nil
        } catch {
            guard current == generation else { return }
            clearCode()
            self.error = Localized.string("settings.mobile.error.code")
            await refresh()
        }
    }

    func copyCode() {
        guard let payload = code?.payload else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        guard pasteboard.setString(payload, forType: .string) else { return }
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
        deviceCountAtCode = nil
        copiedResetTask?.cancel()
        copiedResetTask = nil
        codeCopied = false
        clearCopiedPasteboardIfUnchanged()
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

struct MobileSettingsTab: View {
    @Bindable var store: SettingsStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .liquidGlassScrollEdge(.top)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: model.code != nil)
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

            Toggle(Localized.string("settings.mobile.tunnel"), isOn: Binding(
                get: { model.useTunnel }, set: { model.useTunnel = $0 }
            ))
            .disabled(model.busy)
            if model.useTunnel {
                TextField(Localized.string("settings.mobile.publicOrigin"), text: Binding(
                    get: { model.publicAddress }, set: { model.publicAddress = $0 }
                ), prompt: Text(verbatim: "https://books.example.com"))
                if model.publicOrigin == nil && !model.publicAddress.isEmpty {
                    Text(verbatim: Localized.string("settings.mobile.invalidOrigin"))
                        .foregroundStyle(.orange)
                }
                if let port = Int(model.draftPort), (1024...65535).contains(port) {
                    Text(verbatim: Localized.string("settings.mobile.tunnelHint", "http://127.0.0.1:\(port)"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if status.addresses.isEmpty {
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
                    .liquidGlassButton(prominent: true)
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
                Text(verbatim: Localized.string(
                    endpoint.publicOrigin == nil ? "settings.mobile.online" : "settings.mobile.tunnelReady",
                    MobileAccessModel.origin(endpoint)))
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
            if model.draftDiffers {
                Text(verbatim: Localized.string("settings.mobile.applyFirst"))
                    .foregroundStyle(.secondary)
            } else if let code = model.code {
                HStack(alignment: .top, spacing: 20) {
                    Image(nsImage: code.image)
                        .interpolation(.none)
                        .resizable()
                        .frame(width: 184, height: 184)
                        .padding(10)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .shadow(color: .black.opacity(0.08), radius: 8, y: 2)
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
                            .contentTransition(.numericText())
                            .onChange(of: remaining <= 0) { _, expired in
                                if expired { model.expireCode() }
                            }
                        }
                        AdaptiveGlassContainer(spacing: 8) {
                            HStack(spacing: 8) {
                                Button {
                                    model.copyCode()
                                } label: {
                                    Label(
                                        Localized.string(
                                            model.codeCopied
                                                ? "settings.mobile.copiedCode"
                                                : "settings.mobile.copyCode"
                                        ),
                                        systemImage: model.codeCopied ? "checkmark" : "doc.on.doc"
                                    )
                                }
                                .liquidGlassButton()
                                .disabled(model.busy || !status.online)

                                Button(Localized.string("settings.mobile.newCode")) {
                                    Task { await model.newCode() }
                                }
                                .liquidGlassButton()
                                .disabled(model.busy || !status.online)
                            }
                        }
                    }
                }
                .padding(.vertical, 4)
                .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else {
                HStack {
                    Text(verbatim: Localized.string("settings.mobile.pairHelp"))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(Localized.string("settings.mobile.showCode")) {
                        Task { await model.newCode() }
                    }
                    .liquidGlassButton(prominent: true)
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
                        .liquidGlassButton()
                    }
                }
            }
        }
    }
}
