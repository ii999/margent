import AppKit

/// One window of the application, holding its own web view of the web core.
///
/// Every window shows the web core of the same service run. A window gives its web core a
/// moment to store what it has not yet sent to the service before it closes, and it offers the
/// Edit menu's Undo and Redo to the web core first, so that they revert the reader's changes to
/// the document made in this window. The web core declines while the reader edits text, and the
/// web view's own text editing then undoes the typing.
final class ReaderWindow: NSObject, NSWindowDelegate {
    /// The frame name under which the first window keeps its size and position.
    private static let frameName = "Main"

    let webCore = WebCoreView()
    let window: NSWindow
    /// Called after the window has closed.
    var onClose: ((ReaderWindow) -> Void)?

    private var isPreparedToClose = false

    /// Creates a window. The first window of a launch restores the saved frame; a later one is
    /// placed below and to the right of `cascadingFrom`.
    init(cascadingFrom previous: NSWindow?) {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        super.init()
        window.title = "Interleaf"
        window.isReleasedWhenClosed = false
        window.contentView = webCore.webView
        window.delegate = self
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
        webCore.onTitleChange = { [weak self] title in
            self?.window.title = title.isEmpty ? "Interleaf" : title
        }
    }

    // MARK: - Edit menu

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

    // MARK: - NSWindowDelegate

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
        webCore.tearDown()
        window.contentView = nil
        onClose?(self)
    }
}
