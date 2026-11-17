import AppKit
import SwiftUI

/// The window in which the reader adds and removes model credentials.
///
/// Adding the first credential for a provider shows the notice about content sent to that
/// provider. The credential is stored only when the reader agrees; cancelling stores nothing.
final class CredentialsWindow: NSObject, NSWindowDelegate {
    private let model = CredentialsModel()
    private var window: NSWindow?

    /// The providers the running service offers. Until the service reports them the window
    /// says that it is starting.
    func setProviders(_ providers: [ModelProvider]) {
        model.providers = providers
    }

    /// Shows the window, and the form to add a credential for `provider` when one is named.
    func show(adding provider: String? = nil) {
        model.refresh()
        let window = window ?? makeWindow()
        self.window = window
        window.title = Localized.string("credentials.title")
        window.makeKeyAndOrderFront(nil)
        if let provider, let match = model.providers.first(where: { $0.id == provider }) {
            model.adding = match
        }
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 520),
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
    }
}

@Observable
final class CredentialsModel {
    var providers: [ModelProvider] = []
    var withCredential: Set<String> = ModelCredentials.providersWithCredential()
    var agreed: Set<String> = ModelCredentials.agreed
    var adding: ModelProvider?
    var error: String?

    func refresh() {
        withCredential = ModelCredentials.providersWithCredential()
        agreed = ModelCredentials.agreed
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
            if let error = model.error {
                Text(verbatim: error).foregroundStyle(.red)
            }
        }
        .padding(20)
        .frame(minWidth: 480, minHeight: 360)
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
            HStack {
                Spacer()
                Button(Localized.string("notice.cancel"), role: .cancel, action: onCancel)
                    .keyboardShortcut(.cancelAction)
                Button(Localized.string(needsAgreement ? "notice.agree" : "credentials.add")) {
                    onAdd(key.trimmingCharacters(in: .whitespacesAndNewlines))
                }
                .keyboardShortcut(.defaultAction)
                .disabled(key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(20)
        .frame(width: 520)
    }
}
