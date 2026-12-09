import SwiftUI
import WebKit

/// The application is the reader. It opens the paired computer on its own; the computers
/// themselves are managed in a sheet that the web core's Settings and the connection screens open.
struct RootView: View {
    @Bindable var model: AppModel

    var body: some View {
        ZStack {
            if let session = model.session {
                ReaderScreen(session: session, model: model)
                    .transition(.opacity)
            } else {
                WelcomeScreen(model: model)
                    .transition(.opacity)
            }
        }
        .animation(.smooth(duration: 0.3), value: model.session?.desktop.pin)
        .sheet(isPresented: $model.showingComputers) {
            ComputersSheet(model: model)
        }
        .modifier(NoticeAlert(model: model))
    }

    static func describe(_ problem: AppModel.PairingProblem) -> String {
        switch problem {
        case .invalidCode: L("pair.problem.invalid")
        case .update(let target): updateMessage(target)
        case .refused: L("pair.problem.refused")
        case .identityChanged: L("pair.problem.identity")
        case .unreachable(true): L("network.denied")
        case .unreachable(false): L("pair.problem.unreachable")
        case .storageFailed: L("notice.storage")
        }
    }

    static func updateMessage(_ target: UpdateTarget) -> String {
        switch target {
        case .phone: L("update.phone")
        case .desktop: L("update.desktop")
        case .both: L("update.both")
        }
    }
}

func openSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
}

// MARK: - Alerts

/// Reports what happened to a computer outside the reader's own action: a removal by the
/// computer, an unconfirmed save when switching, or a Keychain failure.
private struct NoticeAlert: ViewModifier {
    @Bindable var model: AppModel

    func body(content: Content) -> some View {
        content.alert(
            title,
            isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } }),
            presenting: model.notice
        ) { _ in
            Button(L("action.ok"), role: .cancel) {}
        } message: { notice in
            Text(verbatim: message(notice))
        }
    }

    private var title: String {
        switch model.notice {
        case .revoked: L("notice.revoked.title")
        case .positionUnconfirmed: L("notice.positionUnconfirmed.title")
        case .storageFailed, nil: L("notice.storage.title")
        }
    }

    private func message(_ notice: AppModel.Notice) -> String {
        switch notice {
        case .revoked(let name): String(format: L("notice.revoked"), name)
        case .positionUnconfirmed(let name): String(format: L("notice.positionUnconfirmed"), name)
        case .storageFailed: L("notice.storage")
        }
    }
}

/// Presents the scanner and the pairing outcomes from whichever screen started pairing.
private struct PairingFlow: ViewModifier {
    @Bindable var model: AppModel

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $model.scanning) {
                PairingScanner(
                    onScan: { payload in Task { await model.scanned(payload) } },
                    onCancel: { model.scanning = false }
                )
            }
            .alert(
                L("pair.problem.title"),
                isPresented: Binding(get: { model.pairingProblem != nil }, set: { if !$0 { model.pairingProblem = nil } }),
                presenting: model.pairingProblem
            ) { problem in
                if case .unreachable(true) = problem {
                    Button(L("action.openSettings")) { openSettings() }
                }
                if problem == .refused || problem == .invalidCode {
                    Button(L("pair.scanAgain")) { model.scanning = true }
                }
                Button(L("action.ok"), role: .cancel) {}
            } message: { problem in
                Text(verbatim: RootView.describe(problem))
            }
            .alert(
                L("pair.identity.title"),
                isPresented: Binding(get: { model.identityChoice != nil }, set: { if !$0 { model.identityChoice = nil } }),
                presenting: model.identityChoice
            ) { choice in
                Button(L("pair.identity.confirm")) { Task { await model.pairWithNewIdentity(choice) } }
                Button(L("action.cancel"), role: .cancel) {}
            } message: { choice in
                Text(verbatim: String(format: L("pair.identity.body"), choice.previous.name))
            }
            .overlay {
                if model.pairing {
                    ProgressView(L("pair.inProgress"))
                        .padding(20)
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
                }
            }
    }
}

// MARK: - Welcome

/// The first screen before any computer is paired.
private struct WelcomeScreen: View {
    @Bindable var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            VStack(spacing: 18) {
                Image(systemName: "book.closed")
                    .font(.system(size: 56, weight: .light))
                    .foregroundStyle(.tint)
                Text(verbatim: "Margent")
                    .font(.system(.largeTitle, design: .serif).weight(.semibold))
                Text(verbatim: L("welcome.body"))
                    .font(.body)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 340)
            }
            Spacer()
            VStack(spacing: 12) {
                Button {
                    model.scanning = true
                } label: {
                    Text(verbatim: L("desktops.pair"))
                        .font(.headline)
                        .frame(maxWidth: 340)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.pairing)
                Text(verbatim: L("welcome.footer"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 340)
            }
            .padding(.bottom, 24)
        }
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .modifier(PairingFlow(model: model))
    }
}

// MARK: - Computers

/// The paired computers: which one the reader reads from, pairing another, renaming and
/// forgetting.
private struct ComputersSheet: View {
    @Bindable var model: AppModel
    @State private var renaming: PairedDesktop?
    @State private var newName = ""
    @State private var forgetting: PairedDesktop?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(model.desktops) { desktop in
                        row(desktop)
                    }
                    Button {
                        model.scanning = true
                    } label: {
                        Label(L("desktops.pair"), systemImage: "qrcode.viewfinder")
                    }
                    .disabled(model.pairing)
                } footer: {
                    Text(verbatim: L("desktops.footer"))
                }
            }
            .navigationTitle(Text(verbatim: L("desktops.title")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("action.done")) { model.showingComputers = false }
                }
            }
        }
        .modifier(PairingFlow(model: model))
        .alert(
            L("desktops.rename.title"),
            isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }),
            presenting: renaming
        ) { desktop in
            TextField(L("desktops.rename.placeholder"), text: $newName)
            Button(L("action.save")) { model.rename(desktop, to: newName) }
            Button(L("action.cancel"), role: .cancel) {}
        }
        .confirmationDialog(
            L("desktops.forget.title"),
            isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
            titleVisibility: .visible,
            presenting: forgetting
        ) { desktop in
            Button(L("desktops.forget"), role: .destructive) { model.forget(desktop) }
        } message: { desktop in
            Text(verbatim: String(format: L("desktops.forget.body"), desktop.name))
        }
    }

    private func row(_ desktop: PairedDesktop) -> some View {
        let current = model.session?.desktop.pin == desktop.pin
        return Button {
            Task { await model.switchTo(desktop) }
        } label: {
            HStack(spacing: 14) {
                Image(systemName: "desktopcomputer")
                    .font(.title3)
                    .foregroundStyle(.tint)
                    .frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: desktop.name).foregroundStyle(.primary)
                    Text(verbatim: desktop.endpoint.displayHost)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if current {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.tint)
                        .accessibilityLabel(Text(verbatim: L("desktops.current")))
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions {
            Button(L("desktops.forget"), role: .destructive) { forgetting = desktop }
            Button(L("desktops.rename")) {
                newName = desktop.name
                renaming = desktop
            }
        }
        .contextMenu {
            Button {
                newName = desktop.name
                renaming = desktop
            } label: {
                Label(L("desktops.rename"), systemImage: "pencil")
            }
            Button(role: .destructive) {
                forgetting = desktop
            } label: {
                Label(L("desktops.forget"), systemImage: "trash")
            }
        }
    }
}

// MARK: - Reader

/// The web core fills the screen edge to edge with no native bar; the status bar follows its
/// paper color.
private struct ReaderScreen: View {
    let session: ReaderSession
    let model: AppModel

    var body: some View {
        ZStack {
            Color(uiColor: session.phase == .live ? session.pageColor ?? .systemBackground : .systemBackground)
                .ignoresSafeArea()
            // The web core keeps its layout clear of the safe areas itself, so that its dialogs
            // can dim the whole screen.
            ReaderWebContainer(webView: session.webView)
                .ignoresSafeArea()
            status
        }
    }

    @ViewBuilder
    private var status: some View {
        switch session.phase {
        case .checking, .loading:
            ConnectionScreen(model: model) {
                VStack(spacing: 14) {
                    ProgressView()
                    Text(verbatim: String(format: L("reader.connecting"), session.desktop.name))
                        .foregroundStyle(.secondary)
                }
            }
        case .live:
            EmptyView()
        case .unreachable:
            ConnectionScreen(model: model) {
                ContentUnavailableView {
                    Label {
                        Text(verbatim: String(format: L("reader.unreachable.title"), session.desktop.name))
                    } icon: {
                        Image(systemName: "wifi.exclamationmark")
                    }
                } description: {
                    Text(verbatim: session.localNetworkDenied ? L("network.denied") : L("reader.unreachable.body"))
                } actions: {
                    if session.localNetworkDenied {
                        Button(L("action.openSettings"), action: openSettings).buttonStyle(.borderedProminent)
                    }
                    Button(L("action.retry")) { session.retry() }
                }
            }
        case .incompatible(let target):
            ConnectionScreen(model: model) {
                ContentUnavailableView {
                    Label {
                        Text(verbatim: L("update.title"))
                    } icon: {
                        Image(systemName: "arrow.down.app")
                    }
                } description: {
                    Text(verbatim: RootView.updateMessage(target))
                } actions: {
                    Button(L("update.check")) { session.retry() }
                }
            }
        case .failed:
            ConnectionScreen(model: model) {
                ContentUnavailableView {
                    Label {
                        Text(verbatim: L("reader.failed.title"))
                    } icon: {
                        Image(systemName: "exclamationmark.triangle")
                    }
                } description: {
                    Text(verbatim: L("reader.failed.body"))
                } actions: {
                    Button(L("action.retry")) { session.retry() }
                }
            }
        case .identityChanged:
            ConnectionScreen(model: model) {
                ContentUnavailableView {
                    Label {
                        Text(verbatim: L("reader.identity.title"))
                    } icon: {
                        Image(systemName: "lock.trianglebadge.exclamationmark")
                    }
                } description: {
                    Text(verbatim: String(format: L("reader.identity.body"), session.desktop.endpoint.displayHost))
                } actions: {
                    Button(L("action.retry")) { session.retry() }
                }
            }
        }
    }
}

/// A full-screen state shown in place of the reader while it cannot read. The computers stay one
/// tap away, since the web core's Settings is not on screen.
private struct ConnectionScreen<Content: View>: View {
    let model: AppModel
    @ViewBuilder let content: Content

    var body: some View {
        ZStack(alignment: .topTrailing) {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Button {
                model.showingComputers = true
            } label: {
                Label(L("desktops.title"), systemImage: "desktopcomputer")
            }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
            .padding(.horizontal, 20)
            .padding(.top, 8)
        }
        .background(Color(uiColor: .systemBackground))
    }
}

/// Places the session's web view; the session keeps the view alive across SwiftUI updates.
private struct ReaderWebContainer: UIViewRepresentable {
    let webView: WKWebView?

    func makeUIView(context: Context) -> UIView {
        let host = UIView()
        host.backgroundColor = .clear
        return host
    }

    func updateUIView(_ host: UIView, context: Context) {
        guard let webView else {
            host.subviews.forEach { $0.removeFromSuperview() }
            return
        }
        guard webView.superview !== host else { return }
        host.subviews.forEach { $0.removeFromSuperview() }
        webView.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: host.topAnchor),
            webView.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: host.bottomAnchor),
        ])
    }
}
