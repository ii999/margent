import SwiftUI
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Reader", sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let model = AppModel()
    private var cover: UIView?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = RootHostingController(model: model)
        window.makeKeyAndVisible()
        self.window = window
        model.restore()
    }

    /// The cover is a UIKit view added synchronously, so the app-switcher snapshot cannot catch
    /// library content between SwiftUI updates.
    func sceneWillResignActive(_ scene: UIScene) {
        model.setCovered(true)
        guard cover == nil, let window else { return }
        let host = UIHostingController(rootView: PrivacyCover())
        host.view.frame = window.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        window.addSubview(host.view)
        cover = host.view
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        model.session?.voiceAudio.interrupt()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        cover?.removeFromSuperview()
        cover = nil
        model.didBecomeActive()
    }
}

/// Hosts the root view and lets the reader's page decide the status bar's contrast.
private final class RootHostingController: UIHostingController<RootView> {
    private let model: AppModel

    init(model: AppModel) {
        self.model = model
        super.init(rootView: RootView(model: model))
        followModel()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("RootHostingController is created in code") }

    private var reading: Bool {
        guard let session = model.session, session.phase == .live,
              !model.showingComputers, !model.scanning else { return false }
        if case .reader(let reader) = session.chromeState { return reader.ready }
        return session.readingDocument
    }

    override var prefersStatusBarHidden: Bool { reading }
    override var prefersHomeIndicatorAutoHidden: Bool { reading }
    override var preferredStatusBarStyle: UIStatusBarStyle { model.statusBarStyle }

    private func followModel() {
        withObservationTracking {
            _ = model.statusBarStyle
            _ = reading
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.setNeedsStatusBarAppearanceUpdate()
                self.setNeedsUpdateOfHomeIndicatorAutoHidden()
                self.followModel()
            }
        }
    }
}

private struct PrivacyCover: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            (scheme == .dark ? PaperTheme.dark : .light).paperColor.ignoresSafeArea()
            FoldedBook().frame(width: 60, height: 58)
        }
    }
}
