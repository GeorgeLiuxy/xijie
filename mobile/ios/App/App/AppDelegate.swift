import UIKit
import Capacitor

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "西界", sessionRole: session.role)
        if session.role == .windowApplication { configuration.delegateClass = AppScene.self }
        return configuration
    }
}

final class AppScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard session.role == .windowApplication, let scene = scene as? UIWindowScene else { return }
        for activity in options.userActivities { _ = NativeAuthPlugin.handleUniversalLink(activity) }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = AppViewController()
        self.window = window
        window.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = NativeAuthPlugin.handleUniversalLink(userActivity)
    }
}

final class AppViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativeAuthPlugin())
        bridge?.registerPluginInstance(ChatCapturePlugin())
        bridge?.registerPluginInstance(DataExportPlugin())
        bridge?.registerPluginInstance(WindowSurfacePlugin())
        bridge?.registerPluginInstance(NavigationPolicy())
    }
}
