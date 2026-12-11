import SwiftUI
import WebKit

/// The application is the reader. It opens the paired computer on its own; the computers
/// themselves are managed in a sheet that the web core's Settings and the connection screens open.
struct RootView: View {
    @Bindable var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .animation(reduceMotion ? nil : .smooth(duration: 0.28), value: model.session?.desktop.pin)
        .sheet(isPresented: $model.showingComputers) {
            ComputersSheet(model: model)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)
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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $model.scanning) {
                PairingScanner(
                    onScan: { payload in Task { await model.scanned(payload) } },
                    onCancel: { model.scanning = false }
                )
                .presentationCornerRadius(28)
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
                AdaptiveGlassContainer {
                    if model.pairing {
                        ProgressView(L("pair.inProgress"))
                            .padding(.horizontal, 24)
                            .padding(.vertical, 20)
                            .liquidGlassCard(cornerRadius: 20)
                            .transition(.opacity.combined(with: .scale(scale: 0.95)))
                    }
                }
                .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: model.pairing)
            }
    }
}

// MARK: - Welcome

/// The first screen before any computer is paired.
private struct WelcomeScreen: View {
    @Bindable var model: AppModel

    var body: some View {
        ViewThatFits(in: .vertical) {
            VStack(spacing: 24) {
                Spacer(minLength: 16)
                hero
                Spacer(minLength: 16)
                actions
                    .padding(.bottom, 24)
            }
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            ScrollView {
                VStack(spacing: 28) {
                    hero
                        .padding(.top, 28)
                    actions
                        .padding(.bottom, 24)
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(uiColor: .systemBackground))
        .modifier(PairingFlow(model: model))
    }

    private var hero: some View {
        VStack(spacing: 18) {
            AdaptiveGlassContainer {
                Image(systemName: "book.closed")
                    .font(.system(size: 42, weight: .light))
                    .foregroundStyle(.tint)
                    .frame(width: 92, height: 92)
                    .interactiveLiquidGlassCircle()
            }
            Text(verbatim: "Margent")
                .font(.system(.largeTitle, design: .serif).weight(.semibold))
                .multilineTextAlignment(.center)
            Text(verbatim: L("welcome.body"))
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
        }
    }

    private var actions: some View {
        VStack(spacing: 12) {
            AdaptiveGlassContainer {
                Button {
                    model.scanning = true
                } label: {
                    Text(verbatim: L("desktops.pair"))
                        .font(.headline)
                        .frame(maxWidth: 340)
                        .padding(.vertical, 6)
                }
                .liquidGlassButton(prominent: true)
                .buttonBorderShape(.capsule)
                .disabled(model.pairing)
            }
            Text(verbatim: L("welcome.footer"))
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
        }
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
            .scrollContentBackground(.hidden)
            .liquidGlassScrollEdge(.top)
            .sensoryFeedback(.selection, trigger: model.session?.desktop.pin)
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
        return HStack(spacing: 10) {
            Button {
                Task { await model.switchTo(desktop) }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "desktopcomputer")
                        .font(.title3)
                        .foregroundStyle(.tint)
                        .frame(width: 28)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: desktop.name)
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                        Text(verbatim: desktop.endpoint.displayHost)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 6)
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

            Menu {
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
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 36, minHeight: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text(verbatim: desktop.name))
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                forgetting = desktop
            } label: {
                Label(L("desktops.forget"), systemImage: "trash")
            }
            Button {
                newName = desktop.name
                renaming = desktop
            } label: {
                Label(L("desktops.rename"), systemImage: "pencil")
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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .animation(reduceMotion ? nil : .smooth(duration: 0.24), value: session.phase == .live)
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
            if #available(iOS 26.0, *) {
                IOSChromeOverlay(session: session, model: model)
            } else {
                EmptyView()
            }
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
                    AdaptiveGlassContainer(spacing: 10) {
                        if session.localNetworkDenied {
                            Button(L("action.openSettings"), action: openSettings)
                                .liquidGlassButton(prominent: true)
                                .buttonBorderShape(.capsule)
                            Button(L("action.retry")) { session.retry() }
                                .liquidGlassButton()
                                .buttonBorderShape(.capsule)
                        } else {
                            Button(L("action.retry")) { session.retry() }
                                .liquidGlassButton(prominent: true)
                                .buttonBorderShape(.capsule)
                        }
                    }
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
                    AdaptiveGlassContainer {
                        Button(L("update.check")) { session.retry() }
                            .liquidGlassButton(prominent: true)
                            .buttonBorderShape(.capsule)
                    }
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
                    AdaptiveGlassContainer {
                        Button(L("action.retry")) { session.retry() }
                            .liquidGlassButton(prominent: true)
                            .buttonBorderShape(.capsule)
                    }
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
                    AdaptiveGlassContainer {
                        Button(L("action.retry")) { session.retry() }
                            .liquidGlassButton(prominent: true)
                            .buttonBorderShape(.capsule)
                    }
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
        Group {
            if #available(iOS 26.0, *) {
                content
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .safeAreaBar(edge: .top, alignment: .trailing) {
                        computersButton
                    }
            } else {
                content
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .safeAreaInset(edge: .top, alignment: .trailing) {
                        computersButton
                    }
            }
        }
        .background(Color(uiColor: .systemBackground))
    }

    private var computersButton: some View {
        AdaptiveGlassContainer {
            Button {
                model.showingComputers = true
            } label: {
                Label(L("desktops.title"), systemImage: "desktopcomputer")
            }
            .liquidGlassButton()
            .buttonBorderShape(.capsule)
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 4)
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

// MARK: - Shared iOS 26+ Liquid Glass Adaptation Helpers

struct AdaptiveGlassContainer<Content: View>: View {
    var spacing: CGFloat?
    @ViewBuilder var content: Content

    var body: some View {
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) {
                content
            }
        } else {
            content
        }
    }
}

extension View {
    @ViewBuilder
    func liquidGlassButton(prominent: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if prominent {
                buttonStyle(.glassProminent)
            } else {
                buttonStyle(.glass)
            }
        } else {
            if prominent {
                buttonStyle(.borderedProminent)
            } else {
                buttonStyle(.bordered)
            }
        }
    }

    @ViewBuilder
    func liquidGlassScrollEdge(_ edges: Edge.Set = .top) -> some View {
        if #available(iOS 26.0, *) {
            scrollEdgeEffectStyle(.soft, for: edges)
        } else {
            self
        }
    }

    @ViewBuilder
    func liquidGlassCard(cornerRadius: CGFloat = 20) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
                .glassEffectTransition(.materialize)
        } else {
            background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
    }

    @ViewBuilder
    func liquidGlassCapsule() -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(.regular, in: .capsule)
                .glassEffectTransition(.materialize)
        } else {
            background(.regularMaterial, in: Capsule(style: .continuous))
        }
    }

    @ViewBuilder
    func interactiveLiquidGlassCircle() -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(.regular.interactive(), in: .circle)
        } else {
            background(.tint.opacity(0.10), in: Circle())
        }
    }
}
