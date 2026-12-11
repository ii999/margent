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

    override var preferredStatusBarStyle: UIStatusBarStyle { model.statusBarStyle }
    override var prefersHomeIndicatorAutoHidden: Bool { false }

    private func followModel() {
        withObservationTracking {
            _ = model.statusBarStyle
            _ = model.readerIsLive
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
    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            AdaptiveGlassContainer {
                if #available(iOS 26.0, *) {
                    Image(systemName: "book.closed")
                        .font(.system(size: 38, weight: .light))
                        .foregroundStyle(.secondary)
                        .frame(width: 84, height: 84)
                        .glassEffect(.regular, in: .circle)
                } else {
                    Image(systemName: "book.closed")
                        .font(.system(size: 44, weight: .light))
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}
