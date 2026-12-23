import SwiftUI

/// Only the access method named here carries the warning. A separate API key
/// from the same provider can have different terms.
struct ProviderRiskNotice: View {
    private let message: String

    init?(providerID: String) {
        switch providerID {
        case "plan-openai-codex": message = Localized.string("providerRisk.codex")
        case "plan-github-copilot": message = Localized.string("providerRisk.copilot")
        case "plan-xai": message = Localized.string("providerRisk.grok")
        case "plan-kimi-coding": message = Localized.string("providerRisk.kimiLogin")
        case "kimi-coding": message = Localized.string("providerRisk.kimiKey")
        case "opencode-go": message = Localized.string("providerRisk.go")
        default: return nil
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .accessibilityLabel(Localized.string("providerRisk.title"))
            Text(verbatim: message)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

struct SubscriptionSection: View {
    @Bindable var credentials: CredentialsModel

    var body: some View {
        let providers = credentials.providers.filter { $0.subscription == true }
        if !providers.isEmpty {
            Section {
                ForEach(providers) { provider in
                    let connected = credentials.withCredential.contains(provider.id)
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: provider.name).font(.body.weight(.medium))
                            if connected {
                                if credentials.login.needsSignIn.contains(provider.id) {
                                    Label(Localized.string("subscription.refreshFailed"), systemImage: "exclamationmark.triangle")
                                        .font(.caption)
                                        .foregroundStyle(.orange)
                                } else {
                                    Label(Localized.string("subscription.connected"), systemImage: "checkmark.circle.fill")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                        Spacer()
                        if connected {
                            Button(Localized.string("subscription.signOut")) { credentials.remove(provider) }
                                .liquidGlassButton()
                        }
                        Button(Localized.string(connected ? "subscription.reconnect" : "subscription.signIn")) {
                            credentials.login.show(provider)
                        }
                        .liquidGlassButton()
                    }
                }
            } header: {
                Text(verbatim: Localized.string("subscription.title"))
            } footer: {
                Text(verbatim: Localized.string("subscription.footer"))
                    .font(.caption)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct SubscriptionLoginSheet: View {
    @Bindable var login: SubscriptionLogin
    let provider: ModelProvider

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(verbatim: Localized.string("subscription.with", provider.name))
                .font(.title2.weight(.semibold))
            switch login.step {
            case .consent:
                ProviderRiskNotice(providerID: provider.id)
                ScrollView {
                    Text(verbatim: Localized.string("notice.body", provider.name, provider.name))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: 320)
                .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: Localized.string("subscription.privacy"))
                    .font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            case .choose:
                Text(verbatim: Localized.string("subscription.choose"))
                Button(Localized.string("subscription.useCode")) { login.answer("device_code") }
                    .liquidGlassButton()
            case .domain:
                Text(verbatim: Localized.string("subscription.domain"))
                TextField("company.ghe.com", text: $login.input)
                    .textFieldStyle(.roundedBorder)
            case .device:
                Text(verbatim: Localized.string("subscription.deviceInstructions", provider.name))
                if let code = login.code {
                    HStack {
                        Text(verbatim: code)
                            .font(.system(size: 24, weight: .semibold, design: .monospaced))
                            .textSelection(.enabled)
                        Spacer()
                        Button(Localized.string("subscription.copyCode")) { login.copyCode() }
                            .liquidGlassButton()
                    }
                }
                if let host = login.browser?.host {
                    Text(verbatim: host).foregroundStyle(.secondary)
                }
            case .browser:
                Text(verbatim: Localized.string("subscription.browser"))
                Button(Localized.string("subscription.reopen")) { login.openBrowser() }
                    .liquidGlassButton()
                if login.prompt != nil {
                    Text(verbatim: Localized.string("subscription.manual"))
                        .font(.callout).foregroundStyle(.secondary)
                    SecureField(Localized.string("subscription.code"), text: $login.input)
                        .textFieldStyle(.roundedBorder)
                }
            case .waiting, .saving:
                HStack {
                    ProgressView().controlSize(.small)
                    Text(verbatim: Localized.string(login.step == .saving ? "subscription.saving" : "subscription.waiting"))
                }
            case .failed:
                EmptyView()
            }
            if let message = login.message {
                Text(verbatim: message).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(Localized.string("notice.cancel"), role: .cancel) { login.cancel() }
                    .liquidGlassButton()
                    .keyboardShortcut(.cancelAction)
                    .disabled(login.step == .saving)
                switch login.step {
                case .consent:
                    primary("subscription.continue", action: login.start)
                case .domain:
                    primary("subscription.next") { login.answer() }
                case .choose:
                    primary("subscription.open") { login.answer("browser") }
                case .device:
                    primary("subscription.open", action: login.openBrowser)
                case .browser:
                    if login.prompt != nil {
                        primary("subscription.submit") { login.answer() }
                            .disabled(login.input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                case .failed:
                    primary("credentials.retry", action: login.start)
                case .waiting, .saving:
                    EmptyView()
                }
            }
            .controlSize(.large)
        }
        .padding(24)
        .frame(width: 510)
    }

    private func primary(_ label: String, action: @escaping () -> Void) -> some View {
        Button(Localized.string(label), action: action)
            .liquidGlassButton(prominent: true)
            .keyboardShortcut(.defaultAction)
    }
}
