import AppKit
import SwiftUI

/// One window of the application, fusing a full-bleed warm paper `WKWebView` with native macOS 27
/// Liquid Glass `NSToolbar` controls and native `NSPopover` navigation/appearance surfaces.
///
/// Every window shows the web core of the same service run. A window gives its web core a moment
/// to store what it has not yet sent to the service before it closes, offers the Edit menu's Undo
/// and Redo to the web core first, and switches its toolbar seamlessly between the Library Reading
/// Room and the zero-sidebar Reader.
final class ReaderWindow: NSObject, NSWindowDelegate, NSToolbarDelegate, NSSearchFieldDelegate, NSMenuItemValidation {
    /// The frame name under which the first window keeps its size and position.
    private static let frameName = "Main"
    private static let toolbarIdentifier = NSToolbar.Identifier("MargentMainToolbar")

    private enum ToolbarMode {
        case library
        case reader
    }

    let webCore = WebCoreView()
    let window: NSWindow
    /// Called after the window has closed.
    var onClose: ((ReaderWindow) -> Void)?
    /// Called when the reader clicks Settings in the native toolbar.
    var onOpenSettings: ((SettingsTab) -> Void)?
    /// Called when the reader adjusts appearance settings inside the native `Aa` popover.
    var onLocalPreferencesChange: ((DevicePreferences.Change) -> Void)?

    private var isPreparedToClose = false
    private var toolbar: NSToolbar!
    private var toolbarMode: ToolbarMode = .library
    private var chromeState: ChromeState = .library(LibraryChromeState(filter: .all, search: "", totalCount: 0))
    private var isSyncingSearch = false

    // Retained toolbar items for in-place updates without tearing down the toolbar.
    private var libraryFilterGroup: NSToolbarItemGroup?
    private var librarySearchItem: NSSearchToolbarItem?
    private var libraryDisplayItem: NSToolbarItem?
    private var libraryDisplaySymbol: String?
    private var libraryImportItem: NSMenuToolbarItem?
    private var librarySettingsItem: NSToolbarItem?

    private var readerBackItem: NSToolbarItem?
    private var readerGoBackItem: NSToolbarItem?
    private var readerContentsItem: NSToolbarItem?
    private var readerContentsSymbol: String?
    private var readerAppearanceItem: NSToolbarItem?
    private var readerLocationItem: NSToolbarItem?
    private var readerLocationButton: NSButton?
    private var readerDetachedItem: NSToolbarItem?
    private var readerPatchesItem: NSToolbarItem?
    private var readerRulesItem: NSToolbarItem?
    private var readerVersionsItem: NSToolbarItem?
    private var readerChatItem: NSToolbarItem?
    private var readerCommandsItem: NSToolbarItem?

    // Native Liquid Glass popovers (no custom NSVisualEffectView backgrounds).
    private let indexModel = IndexPopoverModel()
    private let appearanceModel = AppearancePopoverModel()
    private let libraryDisplayModel = LibraryDisplayPopoverModel()
    private lazy var indexPopover: NSPopover = {
        let popover = NSPopover()
        popover.behavior = .transient
        let controller = NSHostingController(rootView: IndexPopoverView(model: indexModel))
        controller.sizingOptions = .preferredContentSize
        popover.contentViewController = controller
        return popover
    }()
    private lazy var appearancePopover: NSPopover = {
        let popover = NSPopover()
        popover.behavior = .transient
        let controller = NSHostingController(rootView: AppearancePopoverView(model: appearanceModel))
        controller.sizingOptions = .preferredContentSize
        popover.contentViewController = controller
        return popover
    }()
    private lazy var libraryDisplayPopover: NSPopover = {
        let popover = NSPopover()
        popover.behavior = .transient
        let controller = NSHostingController(
            rootView: LibraryDisplayPopoverView(model: libraryDisplayModel)
        )
        controller.sizingOptions = .preferredContentSize
        popover.contentViewController = controller
        return popover
    }()

    /// Creates a window. The first window of a launch restores the saved frame; a later one is
    /// placed below and to the right of `cascadingFrom`.
    init(cascadingFrom previous: NSWindow?) {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        super.init()
        window.title = "Margent"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.toolbarStyle = .unified
        window.isMovableByWindowBackground = false
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 640, height: 480)
        let container = NSView(frame: window.contentRect(forFrameRect: window.frame))
        container.autoresizingMask = [.width, .height]

        let webView = webCore.webView
        webView.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(webView)

        let dragStrip = TitlebarDragView()
        dragStrip.translatesAutoresizingMaskIntoConstraints = false
        dragStrip.scrollTarget = webView
        container.addSubview(dragStrip)

        window.contentView = container
        window.initialFirstResponder = webView
        window.delegate = self

        let toolbar = NSToolbar(identifier: Self.toolbarIdentifier)
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        self.toolbar = toolbar
        window.toolbar = toolbar

        var constraints: [NSLayoutConstraint] = [
            webView.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor),
            webView.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            dragStrip.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            dragStrip.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            dragStrip.topAnchor.constraint(equalTo: container.topAnchor),
        ]
        if let contentLayoutGuide = window.contentLayoutGuide as? NSLayoutGuide {
            constraints.append(dragStrip.bottomAnchor.constraint(equalTo: contentLayoutGuide.topAnchor))
        } else {
            constraints.append(dragStrip.heightAnchor.constraint(equalToConstant: 52))
        }
        NSLayoutConstraint.activate(constraints)

        applyAppearance(theme: .current, accent: .current)

        if let previous {
            window.setFrame(previous.frame, display: false)
            let topLeft = NSPoint(x: previous.frame.minX, y: previous.frame.maxY)
            window.setFrameTopLeftPoint(window.cascadeTopLeft(from: topLeft))
        } else {
            window.setFrameAutosaveName(Self.frameName)
            if !window.setFrameUsingName(Self.frameName) {
                window.center()
            }
        }

        indexModel.onSelect = { [weak self] chapterId, blockId in
            guard let self else { return }
            self.indexPopover.performClose(nil)
            var payload: [String: Any] = ["type": "openChapter", "chapterId": chapterId]
            if let blockId {
                payload["blockId"] = blockId
            }
            self.dispatch(payload)
        }

        appearanceModel.onApply = { [weak self] changes in
            guard let self else { return }
            let diff = DevicePreferences.update(changes)
            if diff.appearance {
                self.applyAppearance(theme: .current, accent: .current)
            }
            self.onLocalPreferencesChange?(diff)
        }
        appearanceModel.onSetView = { [weak self] value in
            self?.setReaderView(value)
        }
        libraryDisplayModel.onApply = { [weak self] changes in
            guard let self else { return }
            let diff = DevicePreferences.update(changes)
            self.syncLibraryDisplayItem()
            self.onLocalPreferencesChange?(diff)
        }

        webCore.onTitleChange = { [weak self] title in
            self?.window.title = title.isEmpty ? "Margent" : title
        }
        webCore.onChromeStateChange = { [weak self] state in
            self?.applyChromeState(state)
        }
    }

    /// Syncs window appearance, paper backing color, web view under-page color, popover tint,
    /// and prominent toolbar tint to the active paper theme and accent color.
    func applyAppearance(theme: PaperTheme, accent: AccentColorChoice) {
        window.appearance = NSAppearance(named: theme.appearanceName)
        window.backgroundColor = theme.paperNSColor
        webCore.applyTheme(theme)
        appearanceModel.syncFromPreferences(view: currentReaderView)
        libraryDisplayModel.syncFromPreferences()
        syncLibraryDisplayItem()
        indexModel.syncAppearance(theme: theme, accent: accent)
        if #available(macOS 26.0, *) {
            libraryImportItem?.backgroundTintColor = accent.toolbarTintNSColor(for: theme)
            if case .reader(let reader) = chromeState {
                readerChatItem?.backgroundTintColor = reader.chatOpen
                    ? accent.toolbarTintNSColor(for: theme)
                    : nil
            }
        }
    }

    /// Refreshes native toolbar and popover copy after an interface language switch.
    func refreshLocalization() {
        indexModel.languageRevision += 1
        appearanceModel.languageRevision += 1
        libraryDisplayModel.languageRevision += 1
        rebuildToolbar(for: toolbarMode)
        syncChromeControls(for: chromeState)
    }

    /// Refreshes popover controls after device preferences changed elsewhere.
    func syncAppearanceControls() {
        appearanceModel.syncFromPreferences(view: currentReaderView)
        libraryDisplayModel.syncFromPreferences()
        syncLibraryDisplayItem()
    }

    private func syncLibraryDisplayItem() {
        let symbol = DevicePreferences.libraryLayout == "list" ? "list.bullet" : "square.grid.2x2"
        guard symbol != libraryDisplaySymbol else { return }
        libraryDisplaySymbol = symbol
        libraryDisplayItem?.image = NSImage(
            systemSymbolName: symbol,
            accessibilityDescription: Localized.string("toolbar.display")
        )
    }

    private var currentReaderView: String {
        if case .reader(let reader) = chromeState {
            return reader.view
        }
        return DevicePreferences.view
    }

    private func setReaderView(_ value: String) {
        guard case .reader(let reader) = chromeState else { return }
        appearanceModel.view = value
        if reader.isBook {
            let change = DevicePreferences.update(["view": value])
            appearanceModel.syncFromPreferences(view: value)
            onLocalPreferencesChange?(change)
        } else {
            dispatch(["type": "setView", "view": value])
        }
    }

    // MARK: - Chrome State Sync

    private func applyChromeState(_ state: ChromeState) {
        chromeState = state
        let targetMode: ToolbarMode = switch state {
        case .library: .library
        case .reader: .reader
        }
        if targetMode != toolbarMode {
            indexPopover.performClose(nil)
            appearancePopover.performClose(nil)
            libraryDisplayPopover.performClose(nil)
            toolbarMode = targetMode
            rebuildToolbar(for: targetMode)
        }
        syncChromeControls(for: state)
    }

    private func syncChromeControls(for state: ChromeState) {
        switch state {
        case .library(let lib):
            if !toolbar.isVisible { toolbar.isVisible = true }
            if let index = LibraryFilter.allCases.firstIndex(of: lib.filter) {
                libraryFilterGroup?.selectedIndex = index
            }
            if let field = librarySearchItem?.searchField,
               field.stringValue != lib.search,
               window.firstResponder !== field.currentEditor()
            {
                isSyncingSearch = true
                field.stringValue = lib.search
                isSyncingSearch = false
            }

        case .reader(let reader):
            indexModel.chapters = reader.chapters
            indexModel.currentChapterId = reader.chapterId
            indexModel.isFileSet = reader.isFileSet
            appearanceModel.view = reader.view
            appearanceModel.canSpread = reader.canSpread
            appearanceModel.twoPage = reader.twoPage
            let showTools = reader.toolsVisible || NSWorkspace.shared.isVoiceOverEnabled
            if toolbar.isVisible != showTools {
                toolbar.isVisible = showTools
            }

            let contentsSymbol = reader.isFileSet ? "folder" : "list.bullet"
            let contentsLabel = Localized.string(reader.isFileSet ? "index.files" : "toolbar.contents")
            if contentsSymbol != readerContentsSymbol {
                readerContentsSymbol = contentsSymbol
                readerContentsItem?.image = NSImage(
                    systemSymbolName: contentsSymbol,
                    accessibilityDescription: contentsLabel
                )
            }
            readerContentsItem?.label = contentsLabel
            readerContentsItem?.toolTip = contentsLabel

            let activeIndex = reader.chapters.firstIndex { $0.id == reader.chapterId }
            let chapter = activeIndex.map { reader.chapters[$0] }
            let title = reader.chapters.count > 1 ? chapter?.title ?? reader.title : reader.title
            let locationLabel = reader.isFileSet ? Localized.string("toolbar.switchFile") : contentsLabel
            let path = chapter?.path ?? chapter?.title
            let position = activeIndex.map { "\($0 + 1) / \(reader.chapters.count)" }
            let tooltip = [reader.title, path != reader.title ? path : nil, reader.chapters.count > 1 ? position : nil]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
                .joined(separator: " · ")
            readerLocationItem?.label = title
            readerLocationItem?.isHidden = title.isEmpty || reader.chapters.isEmpty
            readerLocationButton?.title = title
            readerLocationButton?.setAccessibilityLabel(locationLabel + " · " + title)
            readerLocationButton?.toolTip = tooltip
            readerLocationItem?.toolTip = tooltip

            readerGoBackItem?.isHidden = !reader.canGoBack

            readerDetachedItem?.isHidden = reader.detachedCount == 0
            readerDetachedItem?.toolTip = Localized.string("toolbar.detached.tooltip", reader.detachedCount)
            if #available(macOS 26.0, *) {
                readerDetachedItem?.badge = reader.detachedCount > 0 ? .count(reader.detachedCount) : nil
                readerPatchesItem?.badge = reader.patchCount > 0 ? .count(reader.patchCount) : nil
                readerRulesItem?.badge = reader.ruleCount > 0 ? .count(reader.ruleCount) : nil
            }

            readerRulesItem?.isHidden = reader.readOnly
            readerChatItem?.isHidden = reader.readOnly
            let chatSymbol = reader.chatOpen ? "bubble.left.fill" : "bubble.left"
            readerChatItem?.image = NSImage(
                systemSymbolName: chatSymbol,
                accessibilityDescription: Localized.string("toolbar.chat")
            )
            if #available(macOS 26.0, *) {
                readerChatItem?.backgroundTintColor = reader.chatOpen
                    ? AccentColorChoice.current.toolbarTintNSColor(for: .current)
                    : nil
            }
        }
    }

    private func rebuildToolbar(for mode: ToolbarMode) {
        while !toolbar.items.isEmpty {
            toolbar.removeItem(at: 0)
        }
        for (index, identifier) in itemIdentifiers(for: mode).enumerated() {
            toolbar.insertItem(withItemIdentifier: identifier, at: index)
        }
    }

    private func itemIdentifiers(for mode: ToolbarMode) -> [NSToolbarItem.Identifier] {
        switch mode {
        case .library:
            [
                .libraryFilter,
                .flexibleSpace,
                .librarySearch,
                .space,
                .libraryDisplay,
                .librarySettings,
                .space,
                .libraryImport,
            ]
        case .reader:
            [
                .readerBack,
                .readerGoBack,
                .space,
                .readerContents,
                .readerAppearance,
                .flexibleSpace,
                .readerLocation,
                .flexibleSpace,
                .readerDetached,
                .space,
                .readerPatches,
                .readerRules,
                .readerVersions,
                .space,
                .readerChat,
                .readerVoice,
                .readerCommands,
            ]
        }
    }

    // MARK: - NSToolbarDelegate

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        itemIdentifiers(for: toolbarMode)
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            .libraryFilter,
            .librarySearch,
            .libraryDisplay,
            .libraryImport,
            .librarySettings,
            .readerBack,
            .readerGoBack,
            .readerContents,
            .readerAppearance,
            .readerLocation,
            .readerDetached,
            .readerPatches,
            .readerRules,
            .readerVersions,
            .readerChat,
            .readerVoice,
            .readerCommands,
            .flexibleSpace,
            .space,
        ]
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        switch itemIdentifier {
        case .libraryFilter:
            let titles = LibraryFilter.allCases.map(\.localizedTitle)
            let group = NSToolbarItemGroup(
                itemIdentifier: itemIdentifier,
                titles: titles,
                selectionMode: .selectOne,
                labels: titles,
                target: self,
                action: #selector(libraryFilterChanged(_:))
            )
            group.label = Localized.string("toolbar.filter")
            group.paletteLabel = Localized.string("toolbar.filter")
            group.controlRepresentation = .automatic
            group.visibilityPriority = .high
            group.selectedIndex = 0
            if #available(macOS 27.0, *) {
                group.role = .tabs
            }
            libraryFilterGroup = group
            return group

        case .librarySearch:
            let item = NSSearchToolbarItem(itemIdentifier: itemIdentifier)
            item.label = Localized.string("toolbar.search")
            item.paletteLabel = Localized.string("toolbar.search")
            item.resignsFirstResponderWithCancel = true
            item.preferredWidthForSearchField = 208
            item.visibilityPriority = .high
            item.searchField.placeholderString = Localized.string("toolbar.search.placeholder")
            item.searchField.delegate = self
            librarySearchItem = item
            return item

        case .libraryDisplay:
            let symbol = DevicePreferences.libraryLayout == "list" ? "list.bullet" : "square.grid.2x2"
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: symbol,
                title: Localized.string("toolbar.display"),
                action: #selector(toggleLibraryDisplay(_:))
            )
            libraryDisplaySymbol = symbol
            libraryDisplayItem = item
            return item

        case .libraryImport:
            let item = NSMenuToolbarItem(itemIdentifier: itemIdentifier)
            item.label = Localized.string("toolbar.import")
            item.paletteLabel = Localized.string("toolbar.import")
            item.toolTip = Localized.string("toolbar.import")
            item.title = Localized.string("toolbar.import")
            item.image = makeImportButtonImage(accessibilityDescription: Localized.string("toolbar.import"))
            item.showsIndicator = true
            item.isBordered = true
            item.menu = makeImportMenu()
            item.visibilityPriority = .high
            if #available(macOS 26.0, *) {
                item.style = .prominent
                item.backgroundTintColor = AccentColorChoice.current.toolbarTintNSColor(for: .current)
            }
            libraryImportItem = item
            return item

        case .librarySettings:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "gearshape",
                title: Localized.string("toolbar.settings"),
                action: #selector(openGeneralSettings(_:))
            )
            librarySettingsItem = item
            return item

        case .readerBack:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "chevron.left",
                title: Localized.string("toolbar.backToLibrary"),
                action: #selector(backToLibrary(_:))
            )
            item.isNavigational = true
            item.visibilityPriority = .high
            readerBackItem = item
            return item

        case .readerGoBack:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "arrow.uturn.backward",
                title: Localized.string("toolbar.goBack"),
                action: #selector(goBackHistory(_:))
            )
            item.isHidden = true
            readerGoBackItem = item
            return item

        case .readerContents:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "list.bullet",
                title: Localized.string("toolbar.contents"),
                action: #selector(toggleContents(_:))
            )
            item.visibilityPriority = .high
            readerContentsSymbol = "list.bullet"
            readerContentsItem = item
            return item

        case .readerAppearance:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "textformat.size",
                title: Localized.string("toolbar.appearance"),
                action: #selector(showAppearance(_:))
            )
            item.visibilityPriority = .high
            readerAppearanceItem = item
            return item

        case .readerLocation:
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            let label = Localized.string("toolbar.contents")
            item.visibilityPriority = .low
            item.label = label
            item.paletteLabel = label
            item.toolTip = label
            let button = NSButton(title: "", target: self, action: #selector(toggleLocation(_:)))
            button.translatesAutoresizingMaskIntoConstraints = false
            button.bezelStyle = .toolbar
            button.isBordered = false
            button.font = .systemFont(ofSize: 13, weight: .medium)
            button.lineBreakMode = .byTruncatingTail
            button.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            button.widthAnchor.constraint(lessThanOrEqualToConstant: 280).isActive = true
            let chevronConfig = NSImage.SymbolConfiguration(pointSize: 10, weight: .semibold)
            button.image = NSImage(
                systemSymbolName: "chevron.down",
                accessibilityDescription: label
            )?.withSymbolConfiguration(chevronConfig)
            button.imagePosition = .imageTrailing
            button.imageHugsTitle = true
            item.view = button
            item.isHidden = true
            readerLocationButton = button
            readerLocationItem = item
            return item

        case .readerDetached:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "exclamationmark.triangle",
                title: Localized.string("toolbar.detached"),
                action: #selector(openDetachedFolio(_:))
            )
            item.isHidden = true
            readerDetachedItem = item
            return item

        case .readerPatches:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "square.3.layers.3d",
                title: Localized.string("toolbar.patches"),
                action: #selector(openFolio(_:))
            )
            readerPatchesItem = item
            return item

        case .readerRules:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "slider.horizontal.3",
                title: Localized.string("toolbar.rules"),
                action: #selector(openRulesFolio(_:))
            )
            readerRulesItem = item
            return item

        case .readerVersions:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "clock.arrow.circlepath",
                title: Localized.string("toolbar.versions"),
                action: #selector(openVersionsFolio(_:))
            )
            readerVersionsItem = item
            return item

        case .readerChat:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "bubble.left",
                title: Localized.string("toolbar.chat"),
                action: #selector(toggleChat(_:))
            )
            readerChatItem = item
            return item

        case .readerVoice:
            return makeIconItem(
                identifier: itemIdentifier,
                symbol: "mic",
                title: Localized.string("toolbar.voice"),
                action: #selector(toggleVoice(_:))
            )

        case .readerCommands:
            let item = makeIconItem(
                identifier: itemIdentifier,
                symbol: "command",
                title: Localized.string("toolbar.commands"),
                action: #selector(openCommandPalette(_:))
            )
            item.visibilityPriority = .low
            readerCommandsItem = item
            return item

        default:
            return nil
        }
    }

    private func makeIconItem(
        identifier: NSToolbarItem.Identifier,
        symbol: String,
        title: String,
        action: Selector
    ) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.label = title
        item.paletteLabel = title
        item.toolTip = title
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: title)
        item.isBordered = true
        item.target = self
        item.action = action
        return item
    }

    /// Produces a resolution-independent template `plus` symbol sized and optically centered to
    /// match the title font and dropdown chevron inside an `NSMenuToolbarItem` pill.
    private func makeImportButtonImage(accessibilityDescription: String) -> NSImage? {
        let config = NSImage.SymbolConfiguration(pointSize: 12, weight: .semibold, scale: .medium)
        guard let symbol = NSImage(
            systemSymbolName: "plus",
            accessibilityDescription: accessibilityDescription
        )?.withSymbolConfiguration(config) else {
            return nil
        }
        let image = NSImage(size: symbol.size, flipped: false) { rect in
            symbol.draw(in: rect.offsetBy(dx: 0, dy: -0.5))
            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = accessibilityDescription
        return image
    }

    private func makeImportMenu() -> NSMenu {
        let menu = NSMenu()
        let entries: [(String, String, Selector)] = [
            ("toolbar.import.file", "doc", #selector(importFile(_:))),
            ("toolbar.import.folder", "folder", #selector(importFolder(_:))),
            ("toolbar.import.address", "globe", #selector(importAddress(_:))),
        ]
        for (key, symbol, selector) in entries {
            let item = NSMenuItem(title: Localized.string(key), action: selector, keyEquivalent: "")
            item.target = self
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            menu.addItem(item)
        }
        return menu
    }

    // MARK: - NSSearchFieldDelegate

    func controlTextDidChange(_ notification: Notification) {
        guard !isSyncingSearch, let field = notification.object as? NSSearchField else { return }
        dispatch(["type": "setLibrarySearch", "query": field.stringValue])
    }

    func searchFieldDidEndSearching(_ sender: NSSearchField) {
        guard !isSyncingSearch else { return }
        dispatch(["type": "setLibrarySearch", "query": ""])
    }

    // MARK: - Toolbar & Menu Actions

    @objc func focusLibrarySearch(_ sender: Any?) {
        guard toolbarMode == .library, let item = librarySearchItem else { return }
        libraryDisplayPopover.performClose(nil)
        item.beginSearchInteraction()
        item.searchField.selectText(nil)
    }

    @objc private func libraryFilterChanged(_ sender: NSToolbarItemGroup) {
        let index = sender.selectedIndex
        guard LibraryFilter.allCases.indices.contains(index) else { return }
        dispatch(["type": "setLibraryFilter", "filter": LibraryFilter.allCases[index].rawValue])
    }

    @objc private func openGeneralSettings(_ sender: Any?) {
        libraryDisplayPopover.performClose(nil)
        onOpenSettings?(.general)
    }

    private var animatePopover: Bool {
        !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion && NSApp.currentEvent?.type != .keyDown
    }

    @objc func toggleLibraryDisplay(_ sender: Any?) {
        guard toolbarMode == .library else { return }
        libraryDisplayPopover.animates = animatePopover
        if libraryDisplayPopover.isShown {
            libraryDisplayPopover.performClose(nil)
            return
        }
        libraryDisplayModel.syncFromPreferences()
        if let item = libraryDisplayItem, toolbar.visibleItems?.contains(item) == true {
            libraryDisplayPopover.show(relativeTo: item)
        } else if let view = window.contentView {
            libraryDisplayPopover.show(
                relativeTo: NSRect(x: view.bounds.width - 180, y: view.bounds.height - 60, width: 1, height: 1),
                of: view,
                preferredEdge: .minY
            )
        }
    }

    @objc func importFile(_ sender: Any?) {
        dispatch(["type": "import", "kind": "file"])
    }

    @objc func importFolder(_ sender: Any?) {
        dispatch(["type": "import", "kind": "folder"])
    }

    @objc func importAddress(_ sender: Any?) {
        dispatch(["type": "import", "kind": "address"])
    }

    @objc func backToLibrary(_ sender: Any?) {
        indexPopover.performClose(nil)
        appearancePopover.performClose(nil)
        dispatch(["type": "navigateLibrary"])
    }

    @objc private func goBackHistory(_ sender: Any?) {
        dispatch(["type": "goBack"])
    }

    @objc func toggleContents(_ sender: Any?) {
        toggleIndexPopover(anchoredTo: readerContentsItem)
    }

    @objc private func toggleLocation(_ sender: Any?) {
        toggleIndexPopover(anchoredTo: readerLocationItem ?? readerContentsItem)
    }

    private func toggleIndexPopover(anchoredTo item: NSToolbarItem?) {
        guard toolbarMode == .reader else { return }
        indexPopover.animates = animatePopover
        if indexPopover.isShown {
            indexPopover.performClose(nil)
            return
        }
        appearancePopover.performClose(nil)
        let availableListHeight = ReaderPopoverLayout.availableIndexListHeight(
            forWindowHeight: window.frame.height
        )
        indexModel.prepareToShow(availableListHeight: availableListHeight)
        indexPopover.contentViewController?.view.layoutSubtreeIfNeeded()
        if toolbar.isVisible, let item, toolbar.visibleItems?.contains(item) == true {
            indexPopover.show(relativeTo: item)
        } else if let view = window.contentView {
            indexPopover.show(
                relativeTo: NSRect(x: 24, y: view.bounds.height - 60, width: 1, height: 1),
                of: view,
                preferredEdge: .minY
            )
        }
    }

    @objc func showAppearance(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        appearancePopover.animates = animatePopover
        if appearancePopover.isShown {
            appearancePopover.performClose(nil)
            return
        }
        indexPopover.performClose(nil)
        let availablePopoverHeight = ReaderPopoverLayout.appearanceHeight(
            forWindowHeight: window.frame.height
        )
        appearanceModel.prepareToShow(
            view: currentReaderView,
            availablePopoverHeight: availablePopoverHeight
        )
        appearancePopover.contentViewController?.view.layoutSubtreeIfNeeded()
        if toolbar.isVisible, let item = readerAppearanceItem, toolbar.visibleItems?.contains(item) == true {
            appearancePopover.show(relativeTo: item)
        } else if let view = window.contentView {
            appearancePopover.show(
                relativeTo: NSRect(x: 72, y: view.bounds.height - 60, width: 1, height: 1),
                of: view,
                preferredEdge: .minY
            )
        }
    }

    @objc func openFolio(_ sender: Any?) {
        dispatch(["type": "openFolio", "tab": FolioTab.patches.rawValue])
    }

    @objc private func openDetachedFolio(_ sender: Any?) {
        dispatch(["type": "openFolio", "tab": FolioTab.detached.rawValue])
    }

    @objc private func openRulesFolio(_ sender: Any?) {
        dispatch(["type": "openFolio", "tab": FolioTab.rules.rawValue])
    }

    @objc private func openVersionsFolio(_ sender: Any?) {
        dispatch(["type": "openFolio", "tab": FolioTab.versions.rawValue])
    }

    @objc func toggleWindowFullScreen(_ sender: Any?) {
        window.toggleFullScreen(sender)
    }

    @objc func toggleReaderTools(_ sender: Any?) {
        dispatch(["type": "toggleReaderTools"])
    }

    @objc func toggleVoice(_ sender: Any?) {
        dispatch(["type": "toggleVoice"])
    }

    @objc func toggleChat(_ sender: Any?) {
        guard case .reader(let reader) = chromeState, !reader.readOnly else { return }
        dispatch(["type": "toggleChat"])
    }

    @objc func openFind(_ sender: Any?) {
        libraryDisplayPopover.performClose(nil)
        indexPopover.performClose(nil)
        appearancePopover.performClose(nil)
        window.makeFirstResponder(webCore.webView)
        if case .library = chromeState, let query = librarySearchItem?.searchField.stringValue, !query.isEmpty {
            dispatch(["type": "openFind", "query": query])
        } else {
            dispatch(["type": "openFind"])
        }
    }

    @objc func openCommandPalette(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        indexPopover.performClose(nil)
        appearancePopover.performClose(nil)
        dispatch(["type": "openCommandPalette"])
    }

    @objc func largerText(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        stepTextSize(direction: 1)
    }

    @objc func smallerText(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        stepTextSize(direction: -1)
    }

    @objc func useScrollingView(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        setReaderView("scroll")
    }

    @objc func usePagesView(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        setReaderView("pages")
    }

    @objc func checkDocumentUpdates(_ sender: Any?) {
        guard toolbarMode == .reader else { return }
        dispatch(["type": "checkForUpdates"])
    }

    private func stepTextSize(direction: Int) {
        let next = DevicePreferences.steppedTextSize(direction: direction)
        let change = DevicePreferences.update(["textSize": next])
        appearanceModel.syncFromPreferences(view: currentReaderView)
        onLocalPreferencesChange?(change)
    }

    private func dispatch(_ action: [String: Any]) {
        Task { await webCore.dispatchAction(action) }
    }

    // MARK: - Edit Menu

    @objc func undoInReader(_ sender: Any?) {
        Task { await performHistory(undo: true) }
    }

    @objc func redoInReader(_ sender: Any?) {
        Task { await performHistory(undo: false) }
    }

    private func performHistory(undo: Bool) async {
        let handled = undo ? await webCore.undo() : await webCore.redo()
        guard !handled, let manager = window.firstResponder?.undoManager else { return }
        if undo, manager.canUndo {
            manager.undo()
        } else if !undo, manager.canRedo {
            manager.redo()
        }
    }

    // MARK: - NSMenuItemValidation

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        switch menuItem.action {
        case #selector(focusLibrarySearch(_:)),
             #selector(importFile(_:)),
             #selector(importFolder(_:)),
             #selector(importAddress(_:)),
             #selector(toggleLibraryDisplay(_:)):
            return toolbarMode == .library

        case #selector(toggleWindowFullScreen(_:)):
            menuItem.title = Localized.string(window.styleMask.contains(.fullScreen)
                ? "menu.exitFullScreen" : "menu.enterFullScreen")
            return true

        case #selector(toggleContents(_:)),
             #selector(toggleReaderTools(_:)),
             #selector(toggleVoice(_:)),
             #selector(showAppearance(_:)),
             #selector(openFolio(_:)),
             #selector(openCommandPalette(_:)),
             #selector(largerText(_:)),
             #selector(smallerText(_:)),
             #selector(backToLibrary(_:)),
             #selector(checkDocumentUpdates(_:)):
            return toolbarMode == .reader

        case #selector(toggleChat(_:)):
            if case .reader(let reader) = chromeState {
                return !reader.readOnly
            }
            return false

        case #selector(useScrollingView(_:)):
            menuItem.state = currentReaderView == "scroll" ? .on : .off
            return toolbarMode == .reader

        case #selector(usePagesView(_:)):
            menuItem.state = currentReaderView == "pages" ? .on : .off
            return toolbarMode == .reader

        default:
            return true
        }
    }

    // MARK: - NSWindowDelegate

    func windowDidResignKey(_ notification: Notification) {
        webCore.webView.cancelActiveWheelGesture()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isPreparedToClose {
            return true
        }
        Task {
            await webCore.prepareToClose()
            isPreparedToClose = true
            window.performClose(nil)
        }
        return false
    }

    func windowWillClose(_ notification: Notification) {
        indexPopover.performClose(nil)
        appearancePopover.performClose(nil)
        libraryDisplayPopover.performClose(nil)
        indexModel.onSelect = nil
        appearanceModel.onApply = nil
        appearanceModel.onSetView = nil
        libraryDisplayModel.onApply = nil
        onOpenSettings = nil
        onLocalPreferencesChange = nil
        webCore.tearDown()
        window.contentView = nil
        onClose?(self)
    }
}

/// Transparent drag strip pinned to the window's titlebar/toolbar band (above
/// `contentLayoutGuide.topAnchor`). Because `titlebarAppearsTransparent` allows clicks in empty
/// toolbar space to fall through to `contentView`—where `WKWebView` would otherwise swallow them—
/// this view initiates native window drags and titlebar double-clicks while letting AppKit's
/// higher-z `NSTitlebarContainerView` handle traffic lights and toolbar controls first.
private final class TitlebarDragView: NSView {
    weak var scrollTarget: NSView?

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func mouseDown(with event: NSEvent) {
        guard let window else {
            super.mouseDown(with: event)
            return
        }
        if event.clickCount == 2 {
            performTitlebarDoubleClick(on: window)
            return
        }
        window.performDrag(with: event)
    }

    override func scrollWheel(with event: NSEvent) {
        if let scrollTarget {
            scrollTarget.scrollWheel(with: event)
        } else {
            super.scrollWheel(with: event)
        }
    }

    private func performTitlebarDoubleClick(on window: NSWindow) {
        let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
        switch action {
        case "Minimize":
            window.miniaturize(nil)
        case "None":
            break
        default:
            window.performZoom(nil)
        }
    }
}

private extension NSToolbarItem.Identifier {
    static let libraryFilter = NSToolbarItem.Identifier("margent.library.filter")
    static let librarySearch = NSToolbarItem.Identifier("margent.library.search")
    static let libraryDisplay = NSToolbarItem.Identifier("margent.library.display")
    static let libraryImport = NSToolbarItem.Identifier("margent.library.import")
    static let librarySettings = NSToolbarItem.Identifier("margent.library.settings")

    static let readerBack = NSToolbarItem.Identifier("margent.reader.back")
    static let readerGoBack = NSToolbarItem.Identifier("margent.reader.goBack")
    static let readerContents = NSToolbarItem.Identifier("margent.reader.contents")
    static let readerAppearance = NSToolbarItem.Identifier("margent.reader.appearance")
    static let readerLocation = NSToolbarItem.Identifier("margent.reader.filePicker")
    static let readerDetached = NSToolbarItem.Identifier("margent.reader.detached")
    static let readerPatches = NSToolbarItem.Identifier("margent.reader.patches")
    static let readerRules = NSToolbarItem.Identifier("margent.reader.rules")
    static let readerVersions = NSToolbarItem.Identifier("margent.reader.versions")
    static let readerVoice = NSToolbarItem.Identifier("margent.reader.voice")
    static let readerChat = NSToolbarItem.Identifier("margent.reader.chat")
    static let readerCommands = NSToolbarItem.Identifier("margent.reader.commands")
}
