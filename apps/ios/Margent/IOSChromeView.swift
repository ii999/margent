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

        var id: String { rawValue }
    }

    @State private var activeSheet: ActiveSheet?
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
                            onOpenDisplay: { activeSheet = .libraryDisplay }
                        )
                    case .reader(let reader):
                        IOSReaderChromeView(
                            session: session,
                            model: model,
                            reader: reader,
                            preferences: prefs,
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
        .environment(\.colorScheme, prefs.theme.colorScheme)
        .tint(accentTint)
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case .index:
                if case .reader(let reader) = session.chromeState {
                    IOSIndexSheet(
                        chapters: reader.chapters,
                        currentChapterId: reader.chapterId,
                        isFileSet: reader.isFileSet,
                        preferences: prefs,
                        onSelect: { chapterId, blockId in
                            var payload: [String: Any] = [
                                "type": "openChapter",
                                "chapterId": chapterId,
                            ]
                            if let blockId {
                                payload["blockId"] = blockId
                            }
                            session.dispatchAction(payload)
                            session.hideReaderChrome()
                        },
                        onDismiss: { activeSheet = nil }
                    )
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
                    .presentationCornerRadius(28)
                }

            case .appearance:
                let currentView: String = if case .reader(let reader) = session.chromeState {
                    reader.view
                } else {
                    prefs.view
                }
                IOSAppearanceSheet(
                    session: session,
                    activeView: currentView,
                    onDismiss: { activeSheet = nil }
                )
                .presentationDetents([.medium, .large])
                .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)

            case .libraryDisplay:
                IOSLibraryDisplaySheet(
                    session: session,
                    onDismiss: { activeSheet = nil }
                )
                .presentationDetents([.height(360), .medium])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)
            }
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

    @State private var searchText = ""
    @FocusState private var searchFocused: Bool
    @Namespace private var glassNS
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let lang = preferences.language

        VStack(spacing: 0) {
            // Top floating Liquid Glass bar
            HStack(spacing: 10) {
                GlassEffectContainer(spacing: 8) {
                    Menu {
                        ForEach(LibraryFilter.allCases) { option in
                            Button {
                                session.dispatchAction([
                                    "type": "setLibraryFilter",
                                    "filter": option.rawValue,
                                ])
                            } label: {
                                Label {
                                    Text(verbatim: option.localizedTitle(language: lang))
                                } icon: {
                                    if option == library.filter {
                                        Image(systemName: "checkmark")
                                    } else {
                                        Image(systemName: option.symbolName)
                                    }
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: library.filter.symbolName)
                                .font(.subheadline.weight(.medium))
                            Text(verbatim: library.filter.localizedTitle(language: lang))
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 2)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.capsule)
                    .accessibilityLabel(IOSLocalized.string("toolbar.filter", language: lang))
                }
                .sensoryFeedback(.selection, trigger: library.filter)

                Spacer(minLength: 8)

                GlassEffectContainer(spacing: 10) {
                    HStack(spacing: 10) {
                        HStack(spacing: 2) {
                            chromeIconButton(
                                symbol: preferences.libraryLayout == "list" ? "list.bullet" : "square.grid.2x2",
                                label: IOSLocalized.string("toolbar.display", language: lang),
                                action: onOpenDisplay
                            )

                            chromeIconButton(
                                symbol: "desktopcomputer",
                                label: IOSLocalized.string("desktops.title", language: lang),
                                action: { model.showingComputers = true }
                            )

                            chromeIconButton(
                                symbol: "gearshape",
                                label: IOSLocalized.string("toolbar.settings", language: lang),
                                action: { session.dispatchAction(["type": "openLibrarySettings"]) }
                            )
                        }
                        .padding(.horizontal, 4)
                        .frame(height: 42)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .glassEffectID("libraryTools", in: glassNS)

                        Menu {
                            Button {
                                session.dispatchAction(["type": "import", "kind": "address"])
                            } label: {
                                Label(
                                    IOSLocalized.string("ios.importWebPage", language: lang),
                                    systemImage: "globe"
                                )
                            }

                            Button {
                                session.dispatchAction(["type": "openFind"])
                            } label: {
                                Label(
                                    IOSLocalized.string("ios.findInLibrary", language: lang),
                                    systemImage: "doc.text.magnifyingglass"
                                )
                            }

                            Divider()

                            Button {
                                session.dispatchAction(["type": "refreshLibrary"])
                            } label: {
                                Label(
                                    IOSLocalized.string("ios.refreshLibrary", language: lang),
                                    systemImage: "arrow.clockwise"
                                )
                            }
                        } label: {
                            Image(systemName: "plus")
                                .font(.system(size: 17, weight: .semibold))
                                .frame(width: 22, height: 22)
                        }
                        .buttonStyle(.glassProminent)
                        .buttonBorderShape(.circle)
                        .glassEffectID("libraryImport", in: glassNS)
                        .accessibilityLabel(IOSLocalized.string("toolbar.import", language: lang))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)

            Spacer(minLength: 0)

            // Bottom floating iOS 26 Liquid Glass search capsule (Apple Books / Safari pattern)
            GlassEffectContainer(spacing: 10) {
                HStack(spacing: 10) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)

                        TextField(
                            IOSLocalized.string("ios.searchLibraryPlaceholder", language: lang),
                            text: $searchText
                        )
                        .font(.subheadline)
                        .focused($searchFocused)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.search)

                        if !searchText.isEmpty {
                            Button {
                                session.dispatchAction(["type": "openFind"])
                            } label: {
                                Image(systemName: "doc.text.magnifyingglass")
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(.tint)
                                    .frame(width: 28, height: 28)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("ios.findInLibrary", language: lang))

                            Button {
                                searchText = ""
                                session.dispatchAction(["type": "setLibrarySearch", "query": ""])
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .frame(width: 26, height: 26)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("action.dismiss", language: lang))
                        }
                    }
                    .padding(.horizontal, 14)
                    .frame(height: 44)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .glassEffectID("librarySearch", in: glassNS)

                    if searchFocused || !searchText.isEmpty {
                        Button {
                            searchText = ""
                            searchFocused = false
                            session.dispatchAction(["type": "setLibrarySearch", "query": ""])
                        } label: {
                            Image(systemName: "xmark")
                                .font(.subheadline.weight(.semibold))
                                .frame(width: 44, height: 44)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .glassEffectID("librarySearchCancel", in: glassNS)
                        .accessibilityLabel(IOSLocalized.string("action.cancel", language: lang))
                    }
                }
                .animation(
                    reduceMotion ? nil : .snappy(duration: 0.22),
                    value: searchFocused || !searchText.isEmpty
                )
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 6)
        }
        .onAppear {
            searchText = library.search
        }
        .onChange(of: library.search) { _, external in
            // While the field has focus it owns the query; a late echo of an earlier keystroke
            // from the web core would otherwise overwrite newer input.
            if !searchFocused, external != searchText {
                searchText = external
            }
        }
        .onChange(of: searchText) { _, next in
            if next != library.search {
                session.dispatchAction(["type": "setLibrarySearch", "query": next])
            }
        }
    }
}

// MARK: - Reader Floating Liquid Glass Chrome

@available(iOS 26.0, *)
private struct IOSReaderChromeView: View {
    let session: ReaderSession
    let model: AppModel
    let reader: IOSReaderChromeState
    let preferences: IOSPreferences
    let onOpenIndex: () -> Void
    let onOpenAppearance: () -> Void

    @State private var pageTurnFeedback = 0
    @Namespace private var glassNS
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let readerAmber = Color(red: 0.81, green: 0.56, blue: 0.11)

    var body: some View {
        let lang = preferences.language
        let activeAccent = preferences.accent.swatchColor(for: preferences.theme)
        let showFilePicker = reader.isFileSet && reader.chapters.count > 1
        let currentChapterTitle = reader.chapters.first(where: { $0.id == reader.chapterId })?.title
            ?? reader.title
        let visible = session.readerChromeVisible

        VStack(spacing: 0) {
            // Top floating Liquid Glass bar
            HStack(spacing: 8) {
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        Button {
                            session.dispatchAction(["type": "navigateLibrary"])
                        } label: {
                            Image(systemName: "chevron.left")
                                .font(.system(size: 16, weight: .semibold))
                                .frame(width: 42, height: 42)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .circle)
                        .glassEffectID("readerBack", in: glassNS)
                        .accessibilityLabel(IOSLocalized.string("toolbar.backToLibrary", language: lang))

                        if reader.canGoBack {
                            Button {
                                session.dispatchAction(["type": "goBack"])
                            } label: {
                                Image(systemName: "arrow.uturn.backward")
                                    .font(.system(size: 15, weight: .semibold))
                                    .frame(width: 42, height: 42)
                                    .contentShape(Circle())
                            }
                            .buttonStyle(.plain)
                            .glassEffect(.regular.interactive(), in: .circle)
                            .glassEffectID("readerHistoryBack", in: glassNS)
                            .accessibilityLabel(IOSLocalized.string("toolbar.goBack", language: lang))
                        }

                        HStack(spacing: 2) {
                            chromeIconButton(
                                symbol: reader.isFileSet ? "folder" : "list.bullet",
                                label: IOSLocalized.string(
                                    reader.isFileSet ? "index.files" : "toolbar.contents",
                                    language: lang
                                ),
                                action: onOpenIndex
                            )

                            chromeIconButton(
                                symbol: "textformat.size",
                                label: IOSLocalized.string("toolbar.appearance", language: lang),
                                action: onOpenAppearance
                            )
                        }
                        .padding(.horizontal, 4)
                        .frame(height: 42)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .glassEffectID("readerPrimaryTools", in: glassNS)
                    }
                    .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: reader.canGoBack)
                }

                if showFilePicker {
                    Button(action: onOpenIndex) {
                        HStack(spacing: 4) {
                            Text(verbatim: currentChapterTitle)
                                .font(.footnote.weight(.semibold))
                                .lineLimit(1)
                            Image(systemName: "chevron.down")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(.secondary)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: 38)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .frame(maxWidth: .infinity)
                    .accessibilityLabel(IOSLocalized.string("toolbar.switchFile", language: lang))
                } else {
                    Spacer(minLength: 4)
                }

                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 2) {
                        folioButton(lang: lang, activeAccent: activeAccent)

                        if !reader.readOnly {
                            Button {
                                session.hideReaderChrome()
                                session.dispatchAction(["type": "toggleChat"])
                            } label: {
                                Image(systemName: reader.chatOpen ? "bubble.left.fill" : "bubble.left")
                                    .font(.system(size: 16, weight: .medium))
                                    .foregroundStyle(reader.chatOpen ? activeAccent : .primary)
                                    .frame(width: 38, height: 36)
                                    .background(
                                        reader.chatOpen ? activeAccent.opacity(0.16) : Color.clear,
                                        in: Circle()
                                    )
                                    .contentShape(Circle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("toolbar.chat", language: lang))
                        }

                        moreMenu(lang: lang)
                    }
                    .padding(.horizontal, 4)
                    .frame(height: 42)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .glassEffectID("readerTrailingTools", in: glassNS)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .opacity(visible ? 1 : 0)
            .offset(y: reduceMotion || visible ? 0 : -14)
            .scaleEffect(reduceMotion || visible ? 1 : 0.96, anchor: .top)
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
                                .frame(width: 36, height: 36)
                                .contentShape(Circle())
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
                                .contentTransition(.numericText())
                                .padding(.horizontal, 10)
                                .frame(minWidth: 112, minHeight: 36)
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
                                .frame(width: 36, height: 36)
                                .contentShape(Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!page.canTurnForward)
                        .opacity(page.canTurnForward ? 1 : 0.35)
                        .accessibilityLabel(IOSLocalized.string("ios.nextPage", language: lang))
                    }
                    .padding(.horizontal, 5)
                    .frame(height: 40)
                    .glassEffect(.regular.interactive(), in: .capsule)
                    .glassEffectTransition(.materialize)
                }
                .sensoryFeedback(.impact(weight: .light), trigger: pageTurnFeedback)
                .padding(.horizontal, 16)
                .padding(.bottom, 6)
                .opacity(visible ? 1 : 0)
                .offset(y: reduceMotion || visible ? 0 : 14)
                .scaleEffect(reduceMotion || visible ? 1 : 0.96, anchor: .bottom)
                .allowsHitTesting(visible)
                .accessibilityHidden(!visible)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.16) : .smooth(duration: 0.26), value: visible)
        .animation(reduceMotion ? nil : .snappy(duration: 0.22), value: reader.view)
    }

    private func folioButton(lang: String, activeAccent: Color) -> some View {
        let primaryTab: FolioTab = reader.detachedCount > 0 ? .detached : .patches
        return Button {
            session.hideReaderChrome()
            session.dispatchAction(["type": "openFolio", "tab": primaryTab.rawValue])
        } label: {
            ZStack(alignment: .topTrailing) {
                Image(systemName: reader.detachedCount > 0
                    ? "exclamationmark.triangle.fill"
                    : "square.3.layers.3d")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(reader.detachedCount > 0 ? Self.readerAmber : .primary)
                    .frame(width: 38, height: 36)

                if reader.detachedCount > 0 {
                    badgePill(
                        count: reader.detachedCount,
                        background: Self.readerAmber,
                        foreground: preferences.theme.paperColor
                    )
                } else if reader.ruleCount > 0 {
                    badgePill(
                        count: reader.ruleCount,
                        background: activeAccent,
                        foreground: preferences.accent.swatchForeground(for: preferences.theme)
                    )
                } else if reader.patchCount > 0 {
                    Circle()
                        .fill(Self.readerAmber)
                        .frame(width: 6, height: 6)
                        .offset(x: -5, y: 5)
                }
            }
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(IOSLocalized.string("menu.folio", language: lang))
    }

    private func badgePill(count: Int, background: Color, foreground: Color) -> some View {
        Text(verbatim: "\(count)")
            .font(.system(size: 9.5, weight: .bold).monospacedDigit())
            .foregroundStyle(foreground)
            .padding(.horizontal, 4.5)
            .frame(minWidth: 15, minHeight: 15)
            .background(background, in: Capsule())
            .offset(x: -1, y: 2)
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
                session.hideReaderChrome()
                session.dispatchAction(["type": "openLibrarySettings"])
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
            Image(systemName: "ellipsis")
                .font(.system(size: 16, weight: .semibold))
                .frame(width: 38, height: 36)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(IOSLocalized.string("ios.moreTools", language: lang))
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
            .frame(width: 38, height: 36)
            .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(label)
}
