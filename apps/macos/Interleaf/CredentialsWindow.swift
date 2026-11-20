import AppKit
import SwiftUI

/// The window in which the reader adds and removes model credentials, and adds, edits, and
/// removes OpenAI-compatible endpoints.
///
/// Adding the first credential for a provider shows the notice about content sent to that
/// provider. The credential is stored only when the reader agrees; cancelling stores nothing.
/// An endpoint shows the notice when it is added and whenever the origin of its address
/// changes.
final class CredentialsWindow: NSObject, NSWindowDelegate {
    /// The value of `show(adding:)` that opens the form for a new endpoint.
    static let newEndpoint = "endpoint"

    private let model = CredentialsModel()
    private var window: NSWindow?

    /// The providers the running service offers. Until the service reports them the window
    /// says that it is starting.
    func setProviders(_ providers: [ModelProvider]) {
        model.providers = providers
    }

    /// Shows the window, and the form for `provider` when one is named: the key of a built-in
    /// provider, an endpoint to edit, or `newEndpoint` for a new endpoint.
    func show(adding provider: String? = nil) {
        model.refresh()
        let window = window ?? makeWindow()
        self.window = window
        window.title = Localized.string("credentials.title")
        window.makeKeyAndOrderFront(nil)
        guard let provider else { return }
        if provider == Self.newEndpoint {
            model.editing = EndpointDraft(endpoint: nil)
        } else if let endpoint = model.endpoints.first(where: { $0.id == provider }) {
            model.editing = EndpointDraft(endpoint: endpoint)
        } else if let match = model.providers.first(where: { $0.id == provider }) {
            model.adding = match
        }
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 600, height: 640),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentViewController = NSHostingController(rootView: CredentialsView(model: model))
        window.setFrameAutosaveName("ModelProviders")
        window.center()
        window.delegate = self
        return window
    }

    func windowWillClose(_ notification: Notification) {
        model.adding = nil
        model.editing = nil
    }
}

@Observable
final class CredentialsModel {
    var providers: [ModelProvider] = []
    var withCredential: Set<String> = ModelCredentials.providersWithCredential()
    var agreed: Set<String> = ModelCredentials.agreed
    var endpoints: [ModelEndpoint] = ModelEndpoints.all()
    var agreedEndpoints: Set<String> = ModelEndpoints.agreed()
    var adding: ModelProvider?
    var editing: EndpointDraft?
    var error: String?

    func refresh() {
        withCredential = ModelCredentials.providersWithCredential()
        agreed = ModelCredentials.agreed
        endpoints = ModelEndpoints.all()
        agreedEndpoints = ModelEndpoints.agreed()
    }

    func save(_ endpoint: ModelEndpoint, key: String?, agreeing: Bool) {
        do {
            try ModelEndpoints.save(endpoint, key: key, agreeing: agreeing)
            editing = nil
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        refresh()
    }

    func remove(_ endpoint: ModelEndpoint) {
        do {
            try ModelEndpoints.remove(endpoint)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        refresh()
    }

    func add(_ key: String, for provider: ModelProvider) {
        do {
            try ModelCredentials.add(key, for: provider.id)
            adding = nil
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        refresh()
    }

    func remove(_ provider: ModelProvider) {
        do {
            try ModelCredentials.remove(for: provider.id)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        refresh()
    }
}

private struct CredentialsView: View {
    @Bindable var model: CredentialsModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: Localized.string("credentials.intro"))
                .fixedSize(horizontal: false, vertical: true)
            if model.providers.isEmpty {
                Text(verbatim: Localized.string("credentials.serviceStarting"))
                    .foregroundStyle(.secondary)
            }
            List(model.providers) { provider in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: provider.name)
                        Text(verbatim: Localized.string(
                            model.withCredential.contains(provider.id)
                                ? "credentials.stored" : "credentials.none"
                        ))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if model.withCredential.contains(provider.id) {
                        Button(Localized.string("credentials.remove")) { model.remove(provider) }
                    }
                    Button(Localized.string(
                        model.withCredential.contains(provider.id)
                            ? "credentials.replace" : "credentials.add"
                    )) {
                        model.adding = provider
                    }
                }
                .padding(.vertical, 2)
            }
            .frame(minHeight: 160)
            EndpointList(model: model)
            if let error = model.error {
                Text(verbatim: error).foregroundStyle(.red)
            }
        }
        .padding(20)
        .frame(minWidth: 520, minHeight: 520)
        .sheet(item: $model.editing) { draft in
            EndpointForm(
                draft: draft,
                hasStoredKey: draft.endpoint.map { model.withCredential.contains(ModelEndpoints.keyAccount(for: $0.id)) } ?? false,
                onSave: { endpoint, key, agreeing in model.save(endpoint, key: key, agreeing: agreeing) },
                onCancel: { model.editing = nil }
            )
        }
        .sheet(item: $model.adding) { provider in
            AddCredentialView(
                provider: provider,
                needsAgreement: !model.agreed.contains(provider.id),
                onAdd: { key in model.add(key, for: provider) },
                onCancel: { model.adding = nil }
            )
        }
    }
}

/// The form to add a credential. For a provider the reader has not agreed to, it holds the
/// notice, and its button is the agreement.
private struct AddCredentialView: View {
    let provider: ModelProvider
    let needsAgreement: Bool
    let onAdd: (String) -> Void
    let onCancel: () -> Void
    @State private var key = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if needsAgreement {
                Text(verbatim: Localized.string("notice.title", provider.name))
                    .font(.headline)
                ScrollView {
                    Text(verbatim: Localized.string("notice.body", provider.name, provider.name))
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .frame(minHeight: 220)
            } else {
                Text(verbatim: Localized.string("credentials.addFor", provider.name))
                    .font(.headline)
            }
            SecureField(Localized.string("credentials.keyField"), text: $key)
                .textFieldStyle(.roundedBorder)
            if key.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > ModelCredentials.maximumKeyLength {
                Text(verbatim: Localized.string("credentials.invalid.keyLength"))
                    .font(.caption).foregroundStyle(.red)
            }
            HStack {
                Spacer()
                Button(Localized.string("notice.cancel"), role: .cancel, action: onCancel)
                    .keyboardShortcut(.cancelAction)
                Button(Localized.string(needsAgreement ? "notice.agree" : "credentials.add")) {
                    onAdd(key.trimmingCharacters(in: .whitespacesAndNewlines))
                }
                .keyboardShortcut(.defaultAction)
                .disabled(
                    key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        || key.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
                            > ModelCredentials.maximumKeyLength
                )
            }
        }
        .padding(20)
        .frame(width: 520)
    }
}

/// The endpoint the form edits: an existing one, or a new one when `endpoint` is nil.
struct EndpointDraft: Identifiable {
    let id = UUID()
    let endpoint: ModelEndpoint?
}

/// The endpoints the reader added, with their address and whether they are in use.
private struct EndpointList: View {
    @Bindable var model: CredentialsModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(verbatim: Localized.string("credentials.endpoints")).font(.headline)
                Spacer()
                Button(Localized.string("credentials.endpoint.add")) {
                    model.editing = EndpointDraft(endpoint: nil)
                }
                .disabled(model.endpoints.count >= ModelEndpoints.limit)
            }
            Text(verbatim: Localized.string("credentials.endpoints.intro"))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if model.endpoints.isEmpty {
                Text(verbatim: Localized.string("credentials.endpoints.none"))
                    .foregroundStyle(.secondary)
            } else {
                List(model.endpoints) { endpoint in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: endpoint.name)
                            Text(verbatim: status(of: endpoint))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(Localized.string("credentials.remove")) { model.remove(endpoint) }
                        Button(Localized.string("credentials.endpoint.edit")) {
                            model.editing = EndpointDraft(endpoint: endpoint)
                        }
                    }
                    .padding(.vertical, 2)
                }
                .frame(minHeight: 120)
            }
        }
    }

    private func status(of endpoint: ModelEndpoint) -> String {
        let state = !model.withCredential.contains(ModelEndpoints.keyAccount(for: endpoint.id))
            ? "credentials.none"
            : model.agreedEndpoints.contains(endpoint.id) ? "credentials.stored" : "credentials.endpoint.unagreed"
        return "\(endpoint.baseUrl) · \(Localized.string(state))"
    }
}

/// The form to add or edit an endpoint. When the endpoint is new or its address has a new
/// origin, it holds the notice naming the endpoint and its host, and its button is the
/// agreement.
private struct EndpointForm: View {
    let draft: EndpointDraft
    let hasStoredKey: Bool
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
    private var keyTooLong: Bool { trimmedKey.utf16.count > ModelCredentials.maximumKeyLength }

    var body: some View {
        let endpoint = endpoint
        let problems = endpoint.problems()
        let needsAgreement = problems.isEmpty && ModelEndpoints.needsAgreement(endpoint)
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: draft.endpoint.map { Localized.string("endpoint.title.edit", $0.name) }
                ?? Localized.string("endpoint.title.add"))
                .font(.headline)
            Form {
                TextField(Localized.string("endpoint.name"), text: $name)
                TextField(Localized.string("endpoint.baseUrl"), text: $baseUrl, prompt: Text(verbatim: "https://api.example.com/v1"))
                Text(verbatim: Localized.string("endpoint.baseUrl.help"))
                    .font(.caption).foregroundStyle(.secondary)
                SecureField(
                    Localized.string("credentials.keyField"), text: $key,
                    prompt: Text(verbatim: Localized.string(hasStoredKey ? "endpoint.key.keep" : "endpoint.key.help"))
                )
            }
            if endpoint.isUnencryptedRemote {
                Text(verbatim: Localized.string("endpoint.unencrypted")).foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(verbatim: Localized.string("endpoint.models")).font(.subheadline.weight(.semibold))
            Grid(alignment: .leading, horizontalSpacing: 8, verticalSpacing: 6) {
                GridRow {
                    Text(verbatim: Localized.string("endpoint.model.id"))
                    Text(verbatim: Localized.string("endpoint.model.contextWindow"))
                    Text(verbatim: Localized.string("endpoint.model.maxTokens"))
                    Color.clear.frame(width: 1, height: 1)
                }
                .font(.caption).foregroundStyle(.secondary)
                ForEach($models) { $row in
                    GridRow {
                        TextField("", text: $row.modelID).frame(minWidth: 200)
                        TextField("", text: $row.contextWindow).frame(width: 100)
                        TextField("", text: $row.maxTokens).frame(width: 90)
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
            .textFieldStyle(.roundedBorder)
            Button(Localized.string("endpoint.model.add")) { models.append(ModelRow()) }
                .disabled(models.count >= 50)
            ForEach(messages(for: problems), id: \.self) { message in
                Text(verbatim: message).font(.caption).foregroundStyle(.red)
            }
            if needsAgreement {
                let named = Localized.string("endpoint.noticeName", endpoint.name, endpoint.host)
                Divider()
                Text(verbatim: Localized.string("notice.title", named)).font(.headline)
                ScrollView {
                    Text(verbatim: Localized.string("notice.body", named, named))
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .frame(minHeight: 160)
            }
            HStack {
                Spacer()
                Button(Localized.string("notice.cancel"), role: .cancel, action: onCancel)
                    .keyboardShortcut(.cancelAction)
                Button(Localized.string(needsAgreement ? "endpoint.agreeAndSave" : "endpoint.save")) {
                    onSave(endpoint, trimmedKey.isEmpty ? nil : trimmedKey, needsAgreement)
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!problems.isEmpty || keyMissing || keyTooLong)
            }
        }
        .padding(20)
        .frame(width: 600)
        .onAppear {
            guard let existing = draft.endpoint else { return }
            name = existing.name
            baseUrl = existing.baseUrl
            models = existing.models.map { model in
                ModelRow(modelID: model.id, contextWindow: String(model.contextWindow), maxTokens: String(model.maxTokens))
            }
        }
    }

    /// The problems to name, leaving out those of fields the reader has not filled in yet.
    private func messages(for problems: Set<ModelEndpoint.Problem>) -> [String] {
        var messages: [String] = []
        if problems.contains(.name) && !name.isEmpty { messages.append(Localized.string("endpoint.invalid.name")) }
        if problems.contains(.baseUrl) && !baseUrl.isEmpty { messages.append(Localized.string("endpoint.invalid.baseUrl")) }
        if problems.contains(.models) && models.contains(where: { !$0.modelID.isEmpty }) {
            messages.append(Localized.string("endpoint.invalid.models"))
        }
        if keyMissing && !name.isEmpty && !baseUrl.isEmpty { messages.append(Localized.string("endpoint.invalid.key")) }
        if keyTooLong { messages.append(Localized.string("credentials.invalid.keyLength")) }
        return messages
    }

    /// A whole number the reader typed, with any grouping separators; 0 when it is not one,
    /// which the model's rules then refuse.
    private static func integer(_ text: String) -> Int {
        Int(text.filter { !",_ ' \u{00A0}\u{202F}".contains($0) }) ?? 0
    }
}
