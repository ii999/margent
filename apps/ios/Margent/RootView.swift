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
        .preferredColorScheme(model.session?.phase == .live && model.session?.chromeState != nil
            ? model.session?.preferences.theme.colorScheme : nil)
        .sheet(isPresented: $model.showingComputers) {
            NavigationStack {
                ComputersList(model: model, onSelect: { model.showingComputers = false })
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            SheetDoneButton(preferences: model.session?.preferences) {
                                model.showingComputers = false
                            }
                        }
                    }
            }
            .presentationDetents([.medium, .large])
            .readerSheetStyle(model.session?.preferences)
        }
        .sensoryFeedback(.success, trigger: model.successfulPairings)
        .sensoryFeedback(.error, trigger: model.pairingProblem) { _, problem in problem != nil }
        .modifier(NoticeAlert(model: model))
    }

    static func describe(_ problem: AppModel.PairingProblem) -> String {
        switch problem {
        case .missingClipboardCode: L("pair.problem.clipboard")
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
            .disabled(model.pairing)
            .sheet(isPresented: $model.scanning) {
                PairingScanner(
                    onScan: { payload in Task { await model.scanned(payload) } },
                    onMissingCode: {
                        model.scanning = false
                        model.pairingProblem = .missingClipboardCode
                    },
                    onCancel: { model.scanning = false }
                )
                .readerSheetStyle(model.session?.preferences)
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
                            .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.95)))
                    }
                }
                .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: model.pairing)
            }
    }
}

// MARK: - Welcome

private struct WelcomeScreen: View {
    @Bindable var model: AppModel
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let paper: PaperTheme = scheme == .dark ? .dark : .light
        GeometryReader { bounds in
            ScrollView {
                let compact = bounds.size.height < 660
                VStack(spacing: compact ? 20 : 32) {
                    Spacer(minLength: 0)
                    VStack(spacing: 12) {
                        FoldedBook()
                            .frame(width: compact ? 66 : 88, height: compact ? 64 : 86)
                            .shadow(color: .black.opacity(0.09), radius: 8, y: 5)
                            .padding(.bottom, 6)
                        Text(verbatim: "Margent")
                            .font(.system(.largeTitle, design: .serif).weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                        Text(verbatim: L("welcome.body"))
                            .font(.body)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .lineSpacing(3)
                            .frame(maxWidth: 310)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    VStack(alignment: .leading, spacing: 20) {
                        instruction("desktopcomputer", "welcome.settingsTitle", "welcome.settings")
                        instruction("qrcode", "welcome.codeTitle", "welcome.footer")
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 21)
                    .background(.tint.opacity(0.065), in: .rect(cornerRadius: 22))
                    Spacer(minLength: 0)
                    VStack(spacing: 13) {
                        Button {
                            model.scanning = true
                        } label: {
                            Label(L("scan.title"), systemImage: "qrcode.viewfinder")
                                .font(.headline)
                                .frame(maxWidth: .infinity, minHeight: 38)
                        }
                        .liquidGlassButton(prominent: true)
                        .buttonBorderShape(.capsule)

                        PairingPasteButton(
                            onPaste: { data in Task { await model.scanned(data) } },
                            onMissingCode: { model.pairingProblem = .missingClipboardCode }
                        )
                        .controlSize(.large)
                        .buttonBorderShape(.capsule)
                    }
                }
                .frame(maxWidth: 396)
                .padding(.horizontal, 24)
                .padding(.vertical, 20)
                .frame(maxWidth: .infinity, minHeight: bounds.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(paper.paperColor.ignoresSafeArea())
        .tint(ColorPreset.teal.color(for: paper))
        .modifier(PairingFlow(model: model))
    }

    private func instruction(_ symbol: String, _ title: String, _ hint: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .foregroundStyle(.tint)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: L(title)).font(.subheadline.weight(.semibold))
                Text(verbatim: L(hint))
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineSpacing(2)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The folded pages and bookmark from Margent’s app icon, without its icon background.
struct FoldedBook: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let dark = scheme == .dark
        Canvas { context, size in
            context.scaleBy(x: size.width / 160, y: size.height / 156)
            func fill(_ rgb: Int, _ points: [(CGFloat, CGFloat)]) {
                let color = Color(
                    red: Double(rgb >> 16) / 255,
                    green: Double((rgb >> 8) & 255) / 255,
                    blue: Double(rgb & 255) / 255
                )
                var path = Path()
                path.addLines(points.map { CGPoint(x: $0.0, y: $0.1) })
                path.closeSubpath()
                context.fill(path, with: .color(color))
            }
            fill(dark ? 0x37564c : 0x15443e, [(0,133), (0,30), (50,6), (104,54), (160,22), (160,128), (104,156), (50,109)])
            fill(dark ? 0xe4f3df : 0x19645e, [(0,127), (0,24), (50,0), (50,104)])
            fill(dark ? 0x99c8b7 : 0x419489, [(50,0), (104,47), (104,150), (50,104)])
            fill(dark ? 0xf4f7e8 : 0x104e49, [(104,47), (160,16), (160,121), (104,150)])
            fill(dark ? 0x087161 : 0xf7efcf, [(129,33), (142,26), (142,73), (135,71), (129,81)])
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Computers

/// The paired computers: which one the reader reads from, pairing another, renaming and
/// forgetting.
struct ComputersList: View {
    @Bindable var model: AppModel
    let onSelect: () -> Void
    @State private var renaming: PairedDesktop?
    @State private var newName = ""
    @State private var forgetting: PairedDesktop?

    var body: some View {
        List {
            Section {
                ForEach(model.desktops) { desktop in
                    row(desktop)
                }
                Button {
                    model.scanning = true
                } label: {
                    Label(localized("desktops.pair"), systemImage: "qrcode.viewfinder")
                }
                .disabled(model.pairing)
                PairingPasteButton(
                    onPaste: { data in Task { await model.scanned(data) } },
                    onMissingCode: { model.pairingProblem = .missingClipboardCode }
                )
                .accessibilityLabel(localized("scan.pasteCode"))
            } footer: {
                Text(verbatim: localized("desktops.footer"))
            }
            .readerSettingsRows()
        }
        .navigationTitle(Text(verbatim: localized("desktops.title")))
        .navigationBarTitleDisplayMode(.inline)
        .readerSettingsList()
        .sensoryFeedback(.selection, trigger: model.session?.desktop.pin)
        .modifier(PairingFlow(model: model))
        .alert(
            localized("desktops.rename.title"),
            isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }),
            presenting: renaming
        ) { desktop in
            TextField(localized("desktops.rename.placeholder"), text: $newName)
            Button(localized("action.save")) { model.rename(desktop, to: newName) }
                .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button(localized("action.cancel"), role: .cancel) {}
        }
        .confirmationDialog(
            localized("desktops.forget.title"),
            isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
            titleVisibility: .visible,
            presenting: forgetting
        ) { desktop in
            Button(localized("desktops.forget"), role: .destructive) { model.forget(desktop) }
        } message: { desktop in
            Text(verbatim: String(format: localized("desktops.forget.body"), desktop.name))
        }
    }

    private func localized(_ key: String) -> String {
        IOSLocalized.string(key, language: model.session?.preferences.language)
    }

    private func status(_ desktop: PairedDesktop) -> String {
        guard let session = model.session, session.desktop.pin == desktop.pin else { return localized("desktops.paired") }
        if session.findingDesktop { return localized("desktops.finding") }
        switch session.phase {
        case .live where !session.streamOffline: return localized("desktops.connected")
        case .loading, .checking: return localized("desktops.finding")
        default: return localized("desktops.offline")
        }
    }

    private func row(_ desktop: PairedDesktop) -> some View {
        let current = model.session?.desktop.pin == desktop.pin
        let connected = current && model.session?.phase == .live && model.session?.streamOffline == false
        return HStack(spacing: 10) {
            Button {
                onSelect()
                Task { await model.switchTo(desktop) }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "desktopcomputer")
                        .font(.title3)
                        .foregroundStyle(.tint)
                        .frame(width: 28)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: desktop.name)
                            .font(.body.weight(current ? .semibold : .regular))
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                        Text(verbatim: status(desktop))
                            .font(.footnote)
                            .foregroundStyle(connected ? Color.accentColor : Color.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 6)
                    if current {
                        Image(systemName: "checkmark")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(.tint)
                            .accessibilityLabel(Text(verbatim: localized("desktops.current")))
                    }
                }
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(current ? .isSelected : [])

            Menu {
                Text(verbatim: desktop.endpoint.absoluteString)
                Button {
                    newName = desktop.name
                    renaming = desktop
                } label: {
                    Label(localized("desktops.rename"), systemImage: "pencil")
                }
                Button(role: .destructive) {
                    forgetting = desktop
                } label: {
                    Label(localized("desktops.forget"), systemImage: "trash")
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Text(verbatim: String(format: localized("desktops.actions"), desktop.name)))
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button(role: .destructive) {
                forgetting = desktop
            } label: {
                Label(localized("desktops.forget"), systemImage: "trash")
            }
            Button {
                newName = desktop.name
                renaming = desktop
            } label: {
                Label(localized("desktops.rename"), systemImage: "pencil")
            }
        }
        .contextMenu {
            Button {
                newName = desktop.name
                renaming = desktop
            } label: {
                Label(localized("desktops.rename"), systemImage: "pencil")
            }
            Button(role: .destructive) {
                forgetting = desktop
            } label: {
                Label(localized("desktops.forget"), systemImage: "trash")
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
    @State private var placement = ChromePlacement()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if #available(iOS 27.1, *) {
                ChromePlacementReader(placement: $placement)
                    .ignoresSafeArea()
            }
            Color(uiColor: session.phase == .live ? session.pageColor ?? .systemBackground : .systemBackground)
                .ignoresSafeArea()
            // The web core keeps its layout clear of the safe areas itself, so that its dialogs
            // can dim the whole screen.
            ReaderWebContainer(webView: session.webView)
                .ignoresSafeArea()
            status
        }
        .animation(reduceMotion ? nil : .smooth(duration: 0.24), value: session.phase == .live)
        .onChange(of: placement) { _, next in session.chromePlacement = next }
        .onChange(of: ObjectIdentifier(session), initial: true) {
            session.chromePlacement = placement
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
            if #available(iOS 26.0, *) {
                IOSChromeOverlay(session: session, model: model, placement: placement)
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
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let paper: PaperTheme = scheme == .dark ? .dark : .light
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
        .background(paper.paperColor.ignoresSafeArea())
        .tint(ColorPreset.teal.color(for: paper))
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
                buttonStyle(.glass).tint(nil as Color?)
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
}
