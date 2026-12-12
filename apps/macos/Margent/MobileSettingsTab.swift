import SwiftUI

struct MobileSettingsTab: View {
    @Bindable var model: MobileAccessModel
    let accent: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    @State private var showTroubleshooting = false
    @FocusState private var editingDomain: Bool

    private var motion: Animation? { reduceMotion ? nil : .snappy(duration: 0.22) }
    private var disabled: Bool { model.busy || model.statusUnavailable }
    private var invalidAddress: Bool {
        !model.automatic && !model.useTunnel && model.draftAddress.map {
            model.status?.addresses.contains($0) == true
        } != true
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let status = model.status {
                        pairing(status).id("pairing")
                        access(status)
                        devices(status)
                    } else if model.statusUnavailable {
                        Label(Localized.string("settings.mobile.error.status"), systemImage: "exclamationmark.triangle")
                        Button(Localized.string("settings.mobile.retry")) { Task { await model.refresh() } }
                            .liquidGlassButton()
                    } else {
                        ProgressView(Localized.string("settings.mobile.loading"))
                            .controlSize(.small)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 48)
                    }
                }
                .frame(maxWidth: 700, alignment: .leading)
                .padding(.horizontal, 28)
                .padding(.top, 12)
                .padding(.bottom, 28)
                .frame(maxWidth: .infinity)
                .animation(motion, value: model.code != nil)
                .animation(motion, value: model.result)
                .animation(motion, value: model.useTunnel)
                .animation(motion, value: model.automatic)
            }
            .liquidGlassScrollEdge(.top)
            .onChange(of: model.code != nil) { _, displayed in
                if displayed { withAnimation(motion) { proxy.scrollTo("pairing", anchor: .top) } }
            }
        }
        .onAppear { model.watch(true) }
        .onDisappear { model.watch(false) }
        .onChange(of: model.status?.problem, initial: true) { _, problem in
            if problem != nil { expanded = true }
        }
        .onChange(of: expanded) { _, open in
            if !open { editingDomain = false }
        }
        .onChange(of: model.draftEndpoint) { _, _ in
            if model.draftDiffers { model.hideCode() }
        }
        .alert(Localized.string("settings.mobile.revoke.title"),
               isPresented: Binding(get: { model.revoking != nil }, set: { if !$0 { model.revoking = nil } }),
               presenting: model.revoking) { device in
            Button(Localized.string("settings.mobile.revoke.confirm"), role: .destructive) {
                Task { await model.revoke(device) }
            }
            Button(Localized.string("notice.cancel"), role: .cancel) {}
        } message: { device in
            Text(verbatim: Localized.string("settings.mobile.revoke.body", device.name))
        }
    }

    private func pairing(_ status: MobileHostStatusDTO) -> some View {
        HStack(spacing: 28) {
            if let code = model.code {
                Image(nsImage: code.image)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: 184, height: 184)
                    .padding(14)
                    .background(.white, in: .rect(cornerRadius: 13))
                    .overlay { RoundedRectangle(cornerRadius: 13).stroke(.black.opacity(0.08)) }
                    .accessibilityLabel(Localized.string("settings.mobile.codeLabel"))
                    .transition(.opacity)
            } else {
                MobilePairingArt(accent: accent, result: model.result)
                    .frame(width: 170, height: 130)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 8) {
                if let code = model.code {
                    title(Localized.string("settings.mobile.scan"))
                    detail(Localized.string("settings.mobile.scanHelp"))
                    countdown(code)
                    HStack(spacing: 10) {
                        Button { model.copyCode() } label: {
                            Label(Localized.string(model.codeCopied ? "settings.mobile.copiedCode" : "settings.mobile.copyCode"),
                                  systemImage: model.codeCopied ? "checkmark" : "doc.on.doc")
                        }
                        .liquidGlassButton()
                        Button { Task { await model.newCode() } } label: {
                            Label(Localized.string("settings.mobile.newCode"), systemImage: "arrow.clockwise")
                        }
                        .liquidGlassButton()
                    }
                    .padding(.top, 6)
                    .disabled(disabled)
                } else {
                    switch model.result {
                    case .paired(let device):
                        title(Localized.string("settings.mobile.paired", device.name))
                        detail(Localized.string("settings.mobile.success"))
                    case .inactive:
                        title(Localized.string("settings.mobile.inactive"))
                        detail(Localized.string("settings.mobile.inactiveHint"))
                    case nil:
                        title(Localized.string("settings.mobile.pair"))
                        detail(Localized.string(status.enabled && model.draftDiffers
                            ? "settings.mobile.applyFirst" : "settings.mobile.pairHelp"))
                    }
                    HStack(spacing: 10) {
                        Button {
                            Task { await model.newCode() }
                        } label: {
                            Label(pairAction(status), systemImage: "qrcode")
                                .padding(.horizontal, 3)
                        }
                        .controlSize(.large)
                        .liquidGlassButton(prominent: true)
                        .disabled(disabled || model.draftEndpoint == nil)
                        if model.busy { ProgressView().controlSize(.small) }
                    }
                    .padding(.top, 6)
                }
                if model.statusUnavailable {
                    warning(Localized.string("settings.mobile.error.status"))
                } else if let error = model.error {
                    warning(error)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 20)
        .padding(.horizontal, 26)
        .frame(maxWidth: .infinity)
        .background {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(LinearGradient(colors: [accent.opacity(0.105), accent.opacity(0.035)],
                                     startPoint: .topLeading, endPoint: .bottomTrailing))
                .strokeBorder(accent.opacity(0.12), lineWidth: 1)
        }
    }

    private func title(_ value: String) -> some View {
        Text(verbatim: value)
            .font(.system(size: 19, weight: .semibold))
            .lineLimit(3)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }

    private func pairAction(_ status: MobileHostStatusDTO) -> String {
        if !status.enabled { return Localized.string("settings.mobile.enablePair") }
        if model.draftDiffers { return Localized.string("settings.mobile.applyPair") }
        if !status.online { return Localized.string("settings.mobile.retryPair") }
        switch model.result {
        case .paired: return Localized.string("settings.mobile.another")
        case .inactive: return Localized.string("settings.mobile.newCode")
        case nil: return Localized.string("settings.mobile.showCode")
        }
    }

    private func countdown(_ code: MobileAccessModel.PairingCode) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { tick in
            let seconds = max(0, Int(ceil(code.expires.timeIntervalSince(tick.date))))
            let time = String(format: "%d:%02d", seconds / 60, seconds % 60)
            HStack(spacing: 7) {
                ZStack {
                    Circle().stroke(.tertiary, lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: min(1, Double(seconds) / MobileAccessModel.codeLifetime))
                        .stroke(style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 12, height: 12)
                .accessibilityHidden(true)
                Text(verbatim: Localized.string("settings.mobile.expires", time))
                    .monospacedDigit()
            }
            .foregroundStyle(seconds <= 20 ? .orange : accent)
            .font(.callout.weight(.medium))
            .onChange(of: seconds, initial: true) { _, value in
                if value == 0 { model.expireCode() }
            }
        }
    }

    private func access(_ status: MobileHostStatusDTO) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(verbatim: Localized.string("settings.mobile.enable")).fontWeight(.medium)
                        if status.enabled && !model.statusUnavailable {
                            let ready = status.online && status.problem == nil
                            Label(Localized.string(ready ? "settings.mobile.ready" : "settings.mobile.attention"),
                                  systemImage: ready ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(ready ? accent : .orange)
                        }
                    }
                    detail(Localized.string("settings.mobile.enableHelp"))
                }
                Spacer(minLength: 8)
                Toggle(Localized.string("settings.mobile.enable"), isOn: Binding(
                    get: { status.enabled },
                    set: { enabled in Task { await model.setEnabled(enabled) } }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .disabled(disabled || (!status.enabled && model.draftEndpoint == nil))
            }
            .padding(.vertical, 14)
            Divider()
            Button {
                withAnimation(motion) { expanded.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "network").foregroundStyle(.secondary)
                    Text(verbatim: Localized.string("settings.mobile.network")).fontWeight(.medium)
                    Spacer()
                    Text(verbatim: summary(status))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                }
                .padding(.vertical, 13)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(Localized.string(expanded ? "settings.mobile.expanded" : "settings.mobile.collapsed"))
            if expanded {
                network(status)
                    .padding(.bottom, 15)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 16)
        .background(.primary.opacity(0.04), in: .rect(cornerRadius: 14))
    }

    private func summary(_ status: MobileHostStatusDTO) -> String {
        if model.draftEndpoint == nil { return Localized.string("settings.mobile.attention") }
        if status.enabled && model.draftDiffers { return Localized.string("settings.mobile.unsaved") }
        if model.useTunnel && model.automatic { return Localized.string("settings.mobile.both") }
        if model.useTunnel { return model.publicOrigin ?? Localized.string("settings.mobile.tunnel") }
        if model.automatic { return Localized.string("settings.mobile.automatic") }
        return model.draftEndpoint.map(MobileAccessModel.origin) ?? Localized.string("settings.mobile.address")
    }

    private func network(_ status: MobileHostStatusDTO) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Divider()
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: Localized.string("settings.mobile.automatic"))
                    detail(Localized.string("settings.mobile.automaticHint"))
                }
                Spacer(minLength: 8)
                Toggle(Localized.string("settings.mobile.automatic"), isOn: $model.automatic)
                    .labelsHidden()
            }
            HStack {
                Text(verbatim: Localized.string("settings.mobile.tunnel"))
                Spacer()
                Toggle(Localized.string("settings.mobile.tunnel"), isOn: $model.useTunnel)
                    .labelsHidden()
            }
            if model.useTunnel {
                HStack(spacing: 16) {
                    Text(verbatim: Localized.string("settings.mobile.publicOrigin"))
                    Spacer()
                    TextField(Localized.string("settings.mobile.publicOrigin"), text: $model.publicAddress,
                              prompt: Text(verbatim: "https://books.example.com"))
                        .labelsHidden()
                        .focused($editingDomain)
                        .frame(maxWidth: 360)
                        .accessibilityLabel(Localized.string("settings.mobile.publicOrigin"))
                        .task {
                            await Task.yield()
                            if model.publicAddress.isEmpty { editingDomain = true }
                        }
                }
                if model.publicOrigin == nil && !model.publicAddress.isEmpty {
                    warning(Localized.string("settings.mobile.invalidOrigin"))
                }
                if let port = model.validPort {
                    detail(Localized.string("settings.mobile.tunnelHint", "http://127.0.0.1:\(port)"))
                        .textSelection(.enabled)
                }
            } else if !model.automatic {
                if status.addresses.isEmpty {
                    warning(Localized.string("settings.mobile.noAddresses"))
                } else {
                    HStack {
                        Text(verbatim: Localized.string("settings.mobile.address"))
                        Spacer()
                        Picker(Localized.string("settings.mobile.address"), selection: $model.draftAddress) {
                            if invalidAddress {
                                Text(verbatim: model.draftAddress ?? Localized.string("settings.mobile.address"))
                                    .tag(model.draftAddress)
                            }
                            ForEach(status.addresses, id: \.self) { address in
                                Text(verbatim: address).tag(Optional(address))
                            }
                        }
                        .labelsHidden()
                        .frame(maxWidth: 360)
                    }
                }
            }
            HStack {
                Text(verbatim: Localized.string("settings.mobile.port"))
                Spacer()
                TextField(Localized.string("settings.mobile.port"), text: $model.draftPort)
                    .labelsHidden()
                    .monospacedDigit()
                    .frame(width: 94)
                    .accessibilityLabel(Localized.string("settings.mobile.port"))
            }
            if model.validPort == nil { warning(Localized.string("settings.mobile.error.port")) }
            if let problem = status.problem {
                let waiting = status.endpoint?.address == "auto" && problem == "Selected address is unavailable."
                warning(waiting ? Localized.string("settings.mobile.waiting")
                    : (MobileAccessModel.describe(problem: problem) ?? problem))
            }
            if status.enabled && model.draftDiffers {
                HStack(spacing: 10) {
                    detail(Localized.string(model.automatic ? "settings.mobile.reconnectHelp" : "settings.mobile.applyHelp"))
                    Spacer()
                    Button(Localized.string("settings.mobile.reset")) { model.resetDraft() }.liquidGlassButton()
                    Button(Localized.string("settings.mobile.apply")) { Task { await model.applyDraft() } }
                        .liquidGlassButton(prominent: true)
                        .disabled(model.draftEndpoint == nil)
                }
            } else if status.enabled {
                if let local = status.localEndpoint {
                    Label(Localized.string("settings.mobile.online", MobileAccessModel.origin(local)), systemImage: "wifi")
                        .textSelection(.enabled)
                }
                if status.domainOnline == true, let domain = status.endpoint?.publicOrigin {
                    Label(Localized.string("settings.mobile.tunnelReady", domain), systemImage: "globe")
                        .textSelection(.enabled)
                }
                if !status.online {
                    Button(Localized.string("settings.mobile.retry")) { Task { await model.applyDraft() } }
                        .liquidGlassButton().disabled(model.draftEndpoint == nil)
                }
            }
            DisclosureGroup(Localized.string("settings.mobile.help"), isExpanded: $showTroubleshooting) {
                detail(Localized.string("settings.mobile.firewall")).padding(.top, 6)
            }
        }
        .toggleStyle(.switch)
        .textFieldStyle(.roundedBorder)
        .disabled(disabled)
    }

    private func devices(_ status: MobileHostStatusDTO) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(verbatim: Localized.string("settings.mobile.devices"))
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 4)
            if status.devices.isEmpty {
                detail(Localized.string("settings.mobile.noDevices")).padding(.horizontal, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(status.devices) { device in
                        if device.id != status.devices.first?.id { Divider() }
                        HStack(spacing: 11) {
                            Image(systemName: "iphone.gen3")
                                .font(.system(size: 17))
                                .frame(width: 22)
                                .foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                            Text(verbatim: device.name)
                                .lineLimit(2)
                                .truncationMode(.middle)
                                .help(device.name)
                            Spacer(minLength: 12)
                            Button(Localized.string("settings.mobile.revoke")) { model.revoking = device }
                                .liquidGlassButton()
                                .controlSize(.small)
                                .accessibilityLabel(Localized.string("settings.mobile.removeName", device.name))
                                .disabled(disabled)
                        }
                        .frame(minHeight: 46)
                    }
                }
                .padding(.horizontal, 16)
                .background(.primary.opacity(0.04), in: .rect(cornerRadius: 14))
            }
        }
    }

    private func detail(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.callout)
            .foregroundStyle(.secondary)
            .lineSpacing(2)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func warning(_ text: String) -> some View {
        Label {
            Text(verbatim: text)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .font(.callout)
        .fixedSize(horizontal: false, vertical: true)
    }
}
