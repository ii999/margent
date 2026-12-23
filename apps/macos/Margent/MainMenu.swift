import AppKit

/// The application's menu bar, built in code because the shell has no storyboard. It is
/// built again when the reader changes the interface language.
enum MainMenu {
    static func make() -> NSMenu {
        let menu = NSMenu()
        menu.addItem(submenuItem(applicationMenu()))
        menu.addItem(submenuItem(fileMenu()))
        menu.addItem(submenuItem(editMenu()))
        menu.addItem(submenuItem(viewMenu()))
        menu.addItem(submenuItem(documentMenu()))
        let window = windowMenu()
        menu.addItem(submenuItem(window))
        NSApp.windowsMenu = window
        return menu
    }

    private static func applicationMenu() -> NSMenu {
        let menu = NSMenu(title: "Margent")
        menu.addItem(
            withTitle: Localized.string("menu.about"),
            action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.settings"),
            action: #selector(AppDelegate.showSettings(_:)),
            keyEquivalent: ","
        )
        menu.addItem(
            withTitle: Localized.string("menu.modelProviders"),
            action: #selector(AppDelegate.showModelProviders(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        menu.addItem(withTitle: Localized.string("menu.hide"), action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = menu.addItem(
            withTitle: Localized.string("menu.hideOthers"),
            action: #selector(NSApplication.hideOtherApplications(_:)),
            keyEquivalent: "h"
        )
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        menu.addItem(
            withTitle: Localized.string("menu.showAll"),
            action: #selector(NSApplication.unhideAllApplications(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.quit"),
            action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q"
        )
        return menu
    }

    private static func fileMenu() -> NSMenu {
        let menu = NSMenu(title: Localized.string("menu.file"))
        menu.addItem(
            withTitle: Localized.string("menu.newWindow"),
            action: #selector(AppDelegate.newWindow(_:)),
            keyEquivalent: "n"
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.importFile"),
            action: #selector(ReaderWindow.importFile(_:)),
            keyEquivalent: "i"
        )
        menu.addItem(
            withTitle: Localized.string("menu.importFolder"),
            action: #selector(ReaderWindow.importFolder(_:)),
            keyEquivalent: ""
        )
        menu.addItem(
            withTitle: Localized.string("menu.importAddress"),
            action: #selector(ReaderWindow.importAddress(_:)),
            keyEquivalent: ""
        )
        return menu
    }

    /// Undo and Redo reach the window's `ReaderWindow`, which offers them to the web core
    /// before the web view's text editing.
    private static func editMenu() -> NSMenu {
        let menu = NSMenu(title: Localized.string("menu.edit"))
        menu.addItem(
            withTitle: Localized.string("menu.undo"),
            action: #selector(ReaderWindow.undoInReader(_:)),
            keyEquivalent: "z"
        )
        let redo = menu.addItem(
            withTitle: Localized.string("menu.redo"),
            action: #selector(ReaderWindow.redoInReader(_:)),
            keyEquivalent: "z"
        )
        redo.keyEquivalentModifierMask = [.command, .shift]
        menu.addItem(.separator())
        let searchLibrary = menu.addItem(
            withTitle: Localized.string("toolbar.search.placeholder"),
            action: #selector(ReaderWindow.focusLibrarySearch(_:)),
            keyEquivalent: "f"
        )
        searchLibrary.keyEquivalentModifierMask = [.command, .option]
        menu.addItem(
            withTitle: Localized.string("menu.find"),
            action: #selector(ReaderWindow.openFind(_:)),
            keyEquivalent: "f"
        )
        menu.addItem(.separator())
        menu.addItem(withTitle: Localized.string("menu.cut"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        menu.addItem(withTitle: Localized.string("menu.copy"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        menu.addItem(withTitle: Localized.string("menu.paste"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        menu.addItem(
            withTitle: Localized.string("menu.selectAll"),
            action: #selector(NSText.selectAll(_:)),
            keyEquivalent: "a"
        )
        return menu
    }

    private static func viewMenu() -> NSMenu {
        let menu = NSMenu(title: Localized.string("menu.view"))
        menu.addItem(
            withTitle: Localized.string("menu.libraryDisplay"),
            action: #selector(ReaderWindow.toggleLibraryDisplay(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.toggleTools"),
            action: #selector(ReaderWindow.toggleReaderTools(_:)),
            keyEquivalent: ""
        )
        let contents = menu.addItem(
            withTitle: Localized.string("menu.contents"),
            action: #selector(ReaderWindow.toggleContents(_:)),
            keyEquivalent: "o"
        )
        contents.keyEquivalentModifierMask = [.command, .shift]
        menu.addItem(
            withTitle: Localized.string("menu.appearance"),
            action: #selector(ReaderWindow.showAppearance(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.folio"),
            action: #selector(ReaderWindow.openFolio(_:)),
            keyEquivalent: "/"
        )
        menu.addItem(
            withTitle: Localized.string("menu.chat"),
            action: #selector(ReaderWindow.toggleChat(_:)),
            keyEquivalent: "j"
        )
        menu.addItem(
            withTitle: Localized.string("menu.commandPalette"),
            action: #selector(ReaderWindow.openCommandPalette(_:)),
            keyEquivalent: "k"
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.largerText"),
            action: #selector(ReaderWindow.largerText(_:)),
            keyEquivalent: "+"
        )
        menu.addItem(
            withTitle: Localized.string("menu.smallerText"),
            action: #selector(ReaderWindow.smallerText(_:)),
            keyEquivalent: "-"
        )
        menu.addItem(.separator())
        menu.addItem(
            withTitle: Localized.string("menu.view.scroll"),
            action: #selector(ReaderWindow.useScrollingView(_:)),
            keyEquivalent: ""
        )
        menu.addItem(
            withTitle: Localized.string("menu.view.pages"),
            action: #selector(ReaderWindow.usePagesView(_:)),
            keyEquivalent: ""
        )
        menu.addItem(.separator())
        let fullScreen = menu.addItem(
            withTitle: Localized.string("menu.enterFullScreen"),
            action: #selector(ReaderWindow.toggleWindowFullScreen(_:)),
            keyEquivalent: "f"
        )
        fullScreen.keyEquivalentModifierMask = [.control, .command]
        return menu
    }

    private static func documentMenu() -> NSMenu {
        let menu = NSMenu(title: Localized.string("menu.document"))
        menu.addItem(
            withTitle: Localized.string("menu.backToLibrary"),
            action: #selector(ReaderWindow.backToLibrary(_:)),
            keyEquivalent: ""
        )
        menu.addItem(
            withTitle: Localized.string("menu.checkUpdates"),
            action: #selector(ReaderWindow.checkDocumentUpdates(_:)),
            keyEquivalent: ""
        )
        return menu
    }

    private static func windowMenu() -> NSMenu {
        let menu = NSMenu(title: Localized.string("menu.window"))
        menu.addItem(
            withTitle: Localized.string("menu.minimize"),
            action: #selector(NSWindow.performMiniaturize(_:)),
            keyEquivalent: "m"
        )
        menu.addItem(withTitle: Localized.string("menu.zoom"), action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        menu.addItem(
            withTitle: Localized.string("menu.close"),
            action: #selector(NSWindow.performClose(_:)),
            keyEquivalent: "w"
        )
        return menu
    }

    private static func submenuItem(_ submenu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
        item.submenu = submenu
        return item
    }
}
