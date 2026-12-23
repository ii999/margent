import SwiftUI

/// Observable provider and endpoint state on the Models & Credentials tab.
///
/// Saved keys never leave `DesktopCredentials` except over `ServiceProcess`'s standard input
/// pipe; neither `WKWebView` nor `ServiceClient` HTTP requests ever receive an API key.
@Observable
final class CredentialsModel {
    /// Special provider value that opens the form for a new OpenAI-compatible endpoint.
    static let newEndpoint = "endpoint"

    var providers: [ModelProvider] = []
    let access = DesktopCredentials.shared
    let login = SubscriptionLogin.shared
    var withCredential: Set<String> { access.accounts }
    /// Saved keys of providers that this version no longer offers. The reader can only remove them.
    var retired: [ModelProvider] {
        guard !providers.isEmpty else { return [] }
        let offered = Set(providers.map(\.id))
        return withCredential
            .filter { !offered.contains($0) && !$0.hasPrefix("endpoint-") }
            .sorted()
            .map { ModelProvider(id: $0, name: $0 == "zai" ? "Z.AI" : $0, subscription: nil) }
    }
    var agreed: Set<String> = DesktopCredentials.agreed
    var endpoints: [ModelEndpoint] = ModelEndpoints.all()
    var agreedEndpoints: Set<String> = ModelEndpoints.agreed()
    var adding: ModelProvider? {
        didSet { error = nil }
    }
    var editing: EndpointDraft? {
        didSet { error = nil }
    }
    var error: String?

    func refresh() {
        agreed = DesktopCredentials.agreed
        endpoints = ModelEndpoints.all()
        agreedEndpoints = ModelEndpoints.agreed()
    }

    func openForm(for provider: String) {
        guard access.ready else { return }
        refresh()
        if provider == Self.newEndpoint {
            editing = EndpointDraft(endpoint: nil)
        } else if let endpoint = endpoints.first(where: { $0.id == provider }) {
            editing = EndpointDraft(endpoint: endpoint)
        } else if let match = providers.first(where: { $0.id == provider }) {
            if match.subscription == true {
                login.show(match)
            } else {
                adding = match
            }
        }
    }

    func save(_ endpoint: ModelEndpoint, key: String?, agreeing: Bool) {
        change { try await ModelEndpoints.save(endpoint, key: key, agreeing: agreeing) }
    }

    func remove(_ endpoint: ModelEndpoint) {
        change { try await ModelEndpoints.remove(endpoint) }
    }

    func add(_ key: String, for provider: ModelProvider) {
        change { try await self.access.add(key, for: provider.id) }
    }

    func remove(_ provider: ModelProvider) {
        change { try await self.access.store(nil, for: provider.id) }
    }

    private func change(_ action: @escaping () async throws -> Void) {
        access.edit {
            do {
                try await action()
                self.adding = nil
                self.editing = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

/// The frame of every sheet over the Settings window: a title, grouped rows like those of the tabs
/// below it, and the actions. The rows scroll when they outgrow the sheet, and the sheet's own
/// material shows between them.
struct SettingsSheet<Content: View>: View {
    let title: String
    let confirm: String
    let canConfirm: Bool
    let onConfirm: () -> Void
    let onCancel: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: title)
                .font(.headline)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 28)
                .padding(.top, 20)
            Form { content }
                .formStyle(.grouped)
                .scrollContentBackground(.hidden)
                .scrollBounceBehavior(.basedOnSize)
                .liquidGlassScrollEdge()
                .frame(maxHeight: 560)
                .fixedSize(horizontal: false, vertical: true)
            AdaptiveGlassContainer(spacing: 8) {
                HStack(spacing: 8) {
                    Spacer()
                    Button(Localized.string("notice.cancel"), role: .cancel, action: onCancel)
                        .liquidGlassButton()
                        .keyboardShortcut(.cancelAction)
                    Button(confirm, action: onConfirm)
                        .liquidGlassButton(prominent: true)
                        .keyboardShortcut(.defaultAction)
                        .disabled(!canConfirm)
                }
                .controlSize(.large)
            }
            .padding(20)
        }
    }
}

/// The endpoint the form edits: an existing one, or a new one when `endpoint` is nil.
struct EndpointDraft: Identifiable {
    let id = UUID()
    let endpoint: ModelEndpoint?
}

/// The form to add a credential. For a provider the reader has not agreed to, it holds the
/// notice, and its button is the agreement.
struct AddCredentialView: View {
    let provider: ModelProvider
    let needsAgreement: Bool
    let error: String?
    let onAdd: (String) -> Void
    let onCancel: () -> Void
    @State private var key = ""

    private var trimmedKey: String {
        key.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        SettingsSheet(
            title: Localized.string(needsAgreement ? "notice.title" : "credentials.addFor", provider.name),
            confirm: Localized.string(needsAgreement ? "notice.agree" : "credentials.add"),
            canConfirm: !trimmedKey.isEmpty && trimmedKey.utf16.count <= DesktopCredentials.maximumKeyLength,
            onConfirm: { onAdd(trimmedKey) },
            onCancel: onCancel
        ) {
            if let risk = ProviderRiskNotice(providerID: provider.id) {
                Section { risk }
            }
            if needsAgreement {
                Section {
                    Text(verbatim: Localized.string("notice.body", provider.name, provider.name))
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
            Section {
                SecureField(Localized.string("credentials.keyField"), text: $key)
                    .textFieldStyle(.roundedBorder)
            } footer: {
                if trimmedKey.utf16.count > DesktopCredentials.maximumKeyLength {
                    Text(verbatim: Localized.string("credentials.invalid.keyLength"))
                        .foregroundStyle(.red)
                } else if let error {
                    Text(verbatim: error).foregroundStyle(.red)
                }
            }
        }
        .frame(width: 520)
    }
}

/// The form to add or edit an OpenAI-compatible endpoint. When the endpoint is new or its address
/// has a new origin, it holds the notice naming the endpoint and its host, and its button is the
/// agreement.
struct EndpointForm: View {
    let draft: EndpointDraft
    let hasStoredKey: Bool
    let error: String?
    let onSave: (ModelEndpoint, String?, Bool) -> Void
    let onCancel: () -> Void

    @State private var name = ""
    @State private var baseUrl = ""
    @State private var key = ""
    @State private var models: [ModelRow] = [ModelRow()]

    private struct ModelRow: Identifiable {
        let id = UUID()
        var modelID = ""
        var contextWindow = String(ModelEndpoint.defaultContextWindow)
        var maxTokens = String(ModelEndpoint.defaultMaxTokens)
    }

    private var endpoint: ModelEndpoint {
        ModelEndpoint(
            id: draft.endpoint?.id ?? ModelEndpoint.newID(),
            name: name,
            baseUrl: baseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
            models: models.map { row in
                ModelEndpoint.Model(
                    id: row.modelID.trimmingCharacters(in: .whitespacesAndNewlines),
                    contextWindow: Self.integer(row.contextWindow),
                    maxTokens: Self.integer(row.maxTokens)
                )
            }
        )
    }

    private var trimmedKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var keyMissing: Bool { trimmedKey.isEmpty && !hasStoredKey }
    private var keyTooLong: Bool { trimmedKey.utf16.count > DesktopCredentials.maximumKeyLength }

    var body: some View {
        let endpoint = endpoint
        let problems = endpoint.problems()
        let needsAgreement = problems.isEmpty && ModelEndpoints.needsAgreement(endpoint)
        SettingsSheet(
            title: draft.endpoint.map { Localized.string("endpoint.title.edit", $0.name) }
                ?? Localized.string("endpoint.title.add"),
            confirm: Localized.string(needsAgreement ? "endpoint.agreeAndSave" : "endpoint.save"),
            canConfirm: problems.isEmpty && !keyMissing && !keyTooLong,
            onConfirm: { onSave(endpoint, trimmedKey.isEmpty ? nil : trimmedKey, needsAgreement) },
            onCancel: onCancel
        ) {
            Section {
                TextField(Localized.string("endpoint.name"), text: $name)
                TextField(
                    Localized.string("endpoint.baseUrl"),
                    text: $baseUrl,
                    prompt: Text(verbatim: "https://api.example.com/v1")
                )
                SecureField(
                    Localized.string("credentials.keyField"),
                    text: $key,
                    prompt: Text(verbatim: Localized.string(hasStoredKey ? "endpoint.key.keep" : "endpoint.key.help"))
                )
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: Localized.string("endpoint.baseUrl.help"))
                        .foregroundStyle(.secondary)
                    if endpoint.isUnencryptedRemote {
                        Text(verbatim: Localized.string("endpoint.unencrypted"))
                            .foregroundStyle(.orange)
                    }
                    if let error {
                        Text(verbatim: error).foregroundStyle(.red)
                    }
                }
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Section(Localized.string("endpoint.models")) {
                Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 6) {
                    GridRow {
                        Text(verbatim: Localized.string("endpoint.model.id"))
                        Text(verbatim: Localized.string("endpoint.model.contextWindow"))
                        Text(verbatim: Localized.string("endpoint.model.maxTokens"))
                        Color.clear.frame(width: 1, height: 1)
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    ForEach($models) { $row in
                        GridRow {
                            TextField(Localized.string("endpoint.model.id"), text: $row.modelID)
                                .frame(minWidth: 200)
                            TextField(Localized.string("endpoint.model.contextWindow"), text: $row.contextWindow)
                                .frame(width: 100)
                            TextField(Localized.string("endpoint.model.maxTokens"), text: $row.maxTokens)
                                .frame(width: 90)
                            Button {
                                models.removeAll { $0.id == row.id }
                            } label: {
                                Image(systemName: "minus.circle")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(Localized.string("endpoint.model.remove"))
                            .disabled(models.count == 1)
                        }
                    }
                }
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                Button(Localized.string("endpoint.model.add")) { models.append(ModelRow()) }
                    .liquidGlassButton()
                    .disabled(models.count >= 50)
            }
            let messages = messages(for: problems)
            if !messages.isEmpty {
                Section {
                    ForEach(messages, id: \.self) { message in
                        Text(verbatim: message)
                            .font(.callout)
                            .foregroundStyle(.red)
                    }
                }
            }
            if needsAgreement {
                let named = Localized.string("endpoint.noticeName", endpoint.name, endpoint.host)
                Section(Localized.string("notice.title", named)) {
                    Text(verbatim: Localized.string("notice.body", named, named))
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
        }
        .frame(width: 600)
        .onAppear {
            guard let existing = draft.endpoint else { return }
            name = existing.name
            baseUrl = existing.baseUrl
            models = existing.models.map { model in
                ModelRow(
                    modelID: model.id,
                    contextWindow: String(model.contextWindow),
                    maxTokens: String(model.maxTokens)
                )
            }
        }
    }

    private func messages(for problems: Set<ModelEndpoint.Problem>) -> [String] {
        var messages: [String] = []
        if problems.contains(.name) && !name.isEmpty { messages.append(Localized.string("endpoint.invalid.name")) }
        if problems.contains(.baseUrl) && !baseUrl.isEmpty {
            messages.append(Localized.string("endpoint.invalid.baseUrl"))
        }
        if problems.contains(.models) && models.contains(where: { !$0.modelID.isEmpty }) {
            messages.append(Localized.string("endpoint.invalid.models"))
        }
        if keyMissing && !name.isEmpty && !baseUrl.isEmpty {
            messages.append(Localized.string("endpoint.invalid.key"))
        }
        if keyTooLong { messages.append(Localized.string("credentials.invalid.keyLength")) }
        return messages
    }

    private static func integer(_ text: String) -> Int {
        Int(text.filter { !",_ ' \u{00A0}\u{202F}".contains($0) }) ?? 0
    }
}
