import SwiftUI

/// Native iOS 26+ Liquid Glass floating navigation bars, morphing button groups, pull-down menus,
/// and translucent sheet presenters overlaid cleanly above the reader's `WKWebView`.
@available(iOS 26.0, *)
struct IOSChromeOverlay: View {
    let session: ReaderSession
    let model: AppModel

    enum ActiveSheet: String, Identifiable {
        case index
        case appearance
        case libraryDisplay
        case settings

        var id: String { rawValue }
    }

    @State private var activeSheet: ActiveSheet?
    @State private var afterDismiss: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let prefs = session.preferences
        let accentTint = prefs.accent.swiftUIColor(for: prefs.theme)

        ZStack {
            if session.phase == .live, let chrome = session.chromeState, !chrome.overlayOpen {
                Group {
                    switch chrome {
                    case .library(let library):
                        IOSLibraryChromeView(
                            session: session,
                            model: model,
                            library: library,
                            preferences: prefs,
                            onOpenDisplay: { activeSheet = .libraryDisplay },
                            onOpenSettings: { activeSheet = .settings }
                        )
                    case .reader(let reader):
                        IOSReaderChromeView(
                            session: session,
                            model: model,
                            reader: reader,
                            preferences: prefs,
                            onOpenSettings: { activeSheet = .settings },
                            onOpenIndex: {
                                session.cancelReaderChromeAutoHide()
                                activeSheet = .index
                            },
                            onOpenAppearance: {
                                session.cancelReaderChromeAutoHide()
                                activeSheet = .appearance
                            }
                        )
                    }
                }
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: session.chromeState?.overlayOpen)
        .onChange(of: activeSheet != nil || model.showingComputers) { _, modalOpen in
            if modalOpen {
                session.cancelReaderChromeAutoHide()
            } else if case .reader = session.chromeState, session.readerChromeVisible {
                session.keepReaderChromeAlive(after: .milliseconds(3500))
            }
        }
        .tint(accentTint)
        .onChange(of: session.returnToSettings) { _, requested in
            guard requested else { return }
            session.returnToSettings = false
            activeSheet = .settings
        }
        .sheet(item: $activeSheet, onDismiss: {
            let action = afterDismiss
            afterDismiss = nil
            action?()
        }) { sheet in
            sheetContent(sheet)
                .readerSheetStyle(session.preferences)
        }
    }

    @ViewBuilder
    private func sheetContent(_ sheet: ActiveSheet) -> some View {
        switch sheet {
        case .index:
            if case .reader(let reader) = session.chromeState {
                IOSIndexSheet(
                    chapters: reader.chapters,
                    currentChapterId: reader.chapterId,
                    isFileSet: reader.isFileSet,
                    preferences: session.preferences,
                    onSelect: { chapterId, blockId in
                        var payload: [String: Any] = ["type": "openChapter", "chapterId": chapterId]
                        if let blockId { payload["blockId"] = blockId }
                        session.dispatchAction(payload)
                        session.hideReaderChrome()
                    },
                    onDismiss: { activeSheet = nil }
                )
                .presentationDetents([.medium, .large])
            }
        case .appearance:
            NavigationStack {
                IOSAppearanceOptions(session: session)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            SheetDoneButton(preferences: session.preferences) { activeSheet = nil }
                        }
                    }
            }
            .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
            .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        case .libraryDisplay:
            NavigationStack {
                IOSLibraryDisplayOptions(session: session)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            SheetDoneButton(preferences: session.preferences) { activeSheet = nil }
                        }
                    }
            }
            .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(310), .large])
        case .settings:
            IOSSettingsHome(session: session, model: model, onSection: { destination in
                afterDismiss = {
                    var action: [String: Any] = ["type": "openLibrarySettings"]
                    if let destination { action["section"] = destination.rawValue }
                    session.dispatchAction(action)
                }
                activeSheet = nil
            }, onDismiss: { activeSheet = nil })
            .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(session.supportsSettingsSections ? 582 : 432), .large])
        }
    }
}

// MARK: - Library Floating Liquid Glass Chrome

@available(iOS 26.0, *)
private struct IOSLibraryChromeView: View {
    let session: ReaderSession
    let model: AppModel
    let library: IOSLibraryChromeState
    let preferences: IOSPreferences
    let onOpenDisplay: () -> Void
    let onOpenSettings: () -> Void

    @State private var searchText = ""
    @State private var pendingSearch: String?
    @FocusState private var searchFocused: Bool
    @Namespace private var glassNS
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let lang = preferences.language

        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Menu {
                    Picker(IOSLocalized.string("toolbar.filter", language: lang), selection: Binding(
                        get: { library.filter },
                        set: { session.dispatchAction(["type": "setLibraryFilter", "filter": $0.rawValue]) }
                    )) {
                        ForEach(LibraryFilter.allCases) { option in
                            Label(option.localizedTitle(language: lang), systemImage: option.symbolName)
                                .tag(option)
                        }
                    }
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: library.filter.symbolName)
                        Text(verbatim: library.filter.localizedTitle(language: lang))
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .accessibilityLabel(IOSLocalized.string("toolbar.filter", language: lang))
                .accessibilityValue(library.filter.localizedTitle(language: lang))
                .sensoryFeedback(.selection, trigger: library.filter)

                Spacer(minLength: 0)
                HStack(spacing: 0) {
                    chromeIconButton(
                        symbol: preferences.libraryLayout == "list" ? "list.bullet" : "square.grid.2x2",
                        label: IOSLocalized.string("toolbar.display", language: lang),
                        action: onOpenDisplay
                    )
                    Menu {
                        Button {
                            searchFocused = false
                            session.dispatchAction(["type": "openFind", "query": searchText])
                        } label: {
                            Label(IOSLocalized.string("ios.findInLibrary", language: lang), systemImage: "doc.text.magnifyingglass")
                        }
                        Button {
                            session.dispatchAction(["type": "refreshLibrary"])
                        } label: {
                            Label(IOSLocalized.string("ios.refreshLibrary", language: lang), systemImage: "arrow.clockwise")
                        }
                        Divider()
                        Button {
                            model.showingComputers = true
                        } label: {
                            Label(IOSLocalized.string("desktops.title", language: lang), systemImage: "desktopcomputer")
                        }
                        Button {
                            searchFocused = false
                            onOpenSettings()
                        } label: {
                            Label(IOSLocalized.string("toolbar.settings", language: lang), systemImage: "gearshape")
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.body.weight(.semibold))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(IOSLocalized.string("ios.moreTools", language: lang))
                }
                .padding(.horizontal, 3)
                .glassEffect(.regular, in: .capsule)

                Button {
                    searchFocused = false
                    session.dispatchAction(["type": "import", "kind": "address"])
                } label: {
                    Image(systemName: "plus")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(preferences.accent.swatchForeground(for: preferences.theme))
                        .frame(width: 28, height: 32)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.circle)
                .accessibilityLabel(IOSLocalized.string("ios.importWebPage", language: lang))
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .padding(.horizontal, 16)
            .padding(.top, 8)

            Spacer(minLength: 0)

            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    HStack(spacing: 9) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                        TextField(
                            IOSLocalized.string("ios.searchLibraryPlaceholder", language: lang),
                            text: Binding(get: { searchText }, set: updateSearch)
                        )
                        .focused($searchFocused)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.search)
                        .onSubmit { searchFocused = false }

                        if !searchText.isEmpty {
                            Button {
                                updateSearch("")
                                searchFocused = true
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("action.clearSearch", language: lang))
                        }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, searchText.isEmpty ? 16 : 2)
                    .frame(minHeight: 48)
                    .glassEffect(.regular, in: .capsule)
                    .glassEffectID("librarySearch", in: glassNS)

                    if searchFocused {
                        chromeIconButton(symbol: "xmark", label: IOSLocalized.string("action.cancel", language: lang)) {
                            updateSearch("")
                            searchFocused = false
                        }
                        .glassEffect(.regular.interactive(), in: .circle)
                        .glassEffectID("librarySearchCancel", in: glassNS)
                    }
                }
                .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: searchFocused)
            }
            .frame(maxWidth: 560)
            .padding(.horizontal, 16)
            .padding(.bottom, 6)
            .background(alignment: .bottom) {
                LinearGradient(
                    colors: [.clear, preferences.theme.paperColor.opacity(0.88)],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 86)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .onChange(of: library.search, initial: true) { _, external in
            // Avoid replacing newer keystrokes with an earlier echo from the page.
            guard pendingSearch == nil || pendingSearch == external else { return }
            pendingSearch = nil
            searchText = external
        }
    }

    private func updateSearch(_ query: String) {
        guard query != searchText else { return }
        searchText = query
        pendingSearch = query == library.search ? nil : query
        session.dispatchAction(["type": "setLibrarySearch", "query": query])
    }
}

// MARK: - Reader Floating Liquid Glass Chrome

@available(iOS 26.0, *)
private struct IOSReaderChromeView: View {
    let session: ReaderSession
    let model: AppModel
    let reader: IOSReaderChromeState
    let preferences: IOSPreferences
    let onOpenSettings: () -> Void
    let onOpenIndex: () -> Void
    let onOpenAppearance: () -> Void

    @State private var pageTurnFeedback = 0
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let readerAmber = Color(red: 0.81, green: 0.56, blue: 0.11)

    var body: some View {
        let lang = preferences.language
        let current = reader.chapters.first { $0.id == reader.chapterId }
        let title = reader.chapters.count > 1 ? current?.title ?? reader.title : reader.title
        let visible = session.readerChromeVisible || voiceOver
        let indexLabel = IOSLocalized.string(reader.isFileSet ? "index.files" : "toolbar.contents", language: lang)

        VStack(spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 0) {
                    chromeIconButton(
                        symbol: "chevron.left",
                        label: IOSLocalized.string("toolbar.backToLibrary", language: lang)
                    ) {
                        session.dispatchAction(["type": "navigateLibrary"])
                    }
                    if reader.canGoBack {
                        chromeIconButton(
                            symbol: "arrow.uturn.backward",
                            label: IOSLocalized.string("toolbar.goBack", language: lang)
                        ) {
                            session.dispatchAction(["type": "goBack"])
                        }
                    }
                }
                .glassEffect(.regular, in: .capsule)

                Button(action: onOpenIndex) {
                    ViewThatFits(in: .horizontal) {
                        if !title.isEmpty {
                            indexTitle(title)
                        }
                        indexTitle(indexLabel)
                        Image(systemName: reader.isFileSet ? "folder" : "list.bullet")
                    }
                    .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .accessibilityLabel(indexLabel)
                .accessibilityValue(title)
                .disabled(reader.chapters.isEmpty)

                HStack(spacing: 0) {
                    chromeIconButton(
                        symbol: "textformat.size",
                        label: IOSLocalized.string("toolbar.appearance", language: lang),
                        action: onOpenAppearance
                    )
                    if !reader.readOnly {
                        chromeIconButton(
                            symbol: "bubble.left",
                            label: IOSLocalized.string("toolbar.chat", language: lang)
                        ) {
                            session.hideReaderChrome()
                            session.dispatchAction(["type": "toggleChat"])
                        }
                    }
                    moreMenu(lang: lang)
                }
                .padding(.horizontal, 3)
                .glassEffect(.regular, in: .capsule)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .padding(.horizontal, 14)
            .padding(.top, 8)
            .opacity(visible ? 1 : 0)
            .offset(y: reduceMotion || visible ? 0 : -8)
            .allowsHitTesting(visible)
            .accessibilityHidden(!visible)

            Spacer(minLength: 0)

            // Bottom floating iOS 26 Liquid Glass pagination capsule
            if reader.ready, reader.view == "pages", let page = reader.page {
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 2) {
                        Button {
                            pageTurnFeedback += 1
                            session.keepReaderChromeAlive()
                            session.dispatchAction(["type": "turnPage", "direction": -1])
                        } label: {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 14, weight: .semibold))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!page.canTurnBack)
                        .opacity(page.canTurnBack ? 1 : 0.35)
                        .accessibilityLabel(IOSLocalized.string("ios.previousPage", language: lang))

                        Button(action: onOpenIndex) {
                            Text(verbatim: page.label)
                                .font(.footnote.weight(.medium).monospacedDigit())
                                .foregroundStyle(.primary.opacity(0.84))
                                .lineLimit(1)
                                .contentTransition(reduceMotion ? .identity : .numericText())
                                .padding(.horizontal, 10)
                                .frame(minWidth: 112, minHeight: 44)
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint(IOSLocalized.string("toolbar.contents", language: lang))

                        Button {
                            pageTurnFeedback += 1
                            session.keepReaderChromeAlive()
                            session.dispatchAction(["type": "turnPage", "direction": 1])
                        } label: {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 14, weight: .semibold))
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!page.canTurnForward)
                        .opacity(page.canTurnForward ? 1 : 0.35)
                        .accessibilityLabel(IOSLocalized.string("ios.nextPage", language: lang))
                    }
                    .padding(.horizontal, 5)
                    .frame(minHeight: 44)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .glassEffectTransition(.materialize)
                }
                .sensoryFeedback(.impact(weight: .light), trigger: pageTurnFeedback)
                .padding(.horizontal, 16)
                .padding(.bottom, 6)
                .opacity(visible ? 1 : 0)
                .offset(y: reduceMotion || visible ? 0 : 8)
                .allowsHitTesting(visible)
                .accessibilityHidden(!visible)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 8)))
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.12) : .easeOut(duration: visible ? 0.2 : 0.15), value: visible)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: reader.view)
    }

    private func indexTitle(_ title: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: reader.isFileSet ? "folder" : "list.bullet")
            Text(verbatim: title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
        }
        .padding(.horizontal, 10)
        .fixedSize(horizontal: true, vertical: false)
    }

    private func moreMenu(lang: String) -> some View {
        Menu {
            Button {
                session.hideReaderChrome()
                session.dispatchAction(["type": "openFind"])
            } label: {
                Label(
                    IOSLocalized.string("ios.findInDocument", language: lang),
                    systemImage: "magnifyingglass"
                )
            }

            Divider()

            if reader.detachedCount > 0 {
                Button {
                    session.hideReaderChrome()
                    session.dispatchAction(["type": "openFolio", "tab": FolioTab.detached.rawValue])
                } label: {
                    Label(
                        String(
                            format: IOSLocalized.string("toolbar.detached.tooltip", language: lang),
                            reader.detachedCount
                        ),
                        systemImage: "exclamationmark.triangle"
                    )
                }
            }

            Button {
                session.hideReaderChrome()
                session.dispatchAction(["type": "openFolio", "tab": FolioTab.patches.rawValue])
            } label: {
                let patchesLabel = IOSLocalized.string("toolbar.patches", language: lang)
                Label(
                    reader.patchCount > 0 ? "\(patchesLabel) (\(reader.patchCount))" : patchesLabel,
                    systemImage: "square.3.layers.3d"
                )
            }

            if !reader.readOnly {
                Button {
                    session.hideReaderChrome()
                    session.dispatchAction(["type": "openFolio", "tab": FolioTab.rules.rawValue])
                } label: {
                    let rulesLabel = IOSLocalized.string("toolbar.rules", language: lang)
                    Label(
                        reader.ruleCount > 0 ? "\(rulesLabel) (\(reader.ruleCount))" : rulesLabel,
                        systemImage: "slider.horizontal.3"
                    )
                }
            }

            Button {
                session.hideReaderChrome()
                session.dispatchAction(["type": "openFolio", "tab": FolioTab.versions.rawValue])
            } label: {
                Label(
                    IOSLocalized.string("toolbar.versions", language: lang),
                    systemImage: "clock.arrow.circlepath"
                )
            }

            Divider()

            Button {
                session.hideReaderChrome()
                session.dispatchAction(["type": "openCommandPalette"])
            } label: {
                Label(
                    IOSLocalized.string("toolbar.commands", language: lang),
                    systemImage: "command"
                )
            }

            Button {
                onOpenSettings()
            } label: {
                Label(
                    IOSLocalized.string("toolbar.settings", language: lang),
                    systemImage: "gearshape"
                )
            }

            Button {
                model.showingComputers = true
            } label: {
                Label(
                    IOSLocalized.string("desktops.title", language: lang),
                    systemImage: "desktopcomputer"
                )
            }
        } label: {
            Image(systemName: reader.detachedCount > 0 ? "exclamationmark.triangle.fill" : "ellipsis")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(reader.detachedCount > 0 ? Self.readerAmber : .primary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(IOSLocalized.string("ios.moreTools", language: lang))
        .accessibilityValue(reader.detachedCount > 0 ? String(format: IOSLocalized.string("toolbar.detached.tooltip", language: lang), reader.detachedCount) : "")
    }
}

@available(iOS 26.0, *)
private func chromeIconButton(
    symbol: String,
    label: String,
    action: @escaping () -> Void
) -> some View {
    Button(action: action) {
        Image(systemName: symbol)
            .font(.system(size: 16, weight: .medium))
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
}
