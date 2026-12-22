import UIKit
import Capacitor
import WebKit

private extension UIColor {
    static var appLaunchBackground: UIColor { UIColor(named: "LaunchBackground") ?? .systemBackground }
}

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
        window.backgroundColor = .appLaunchBackground
        window.rootViewController = AppViewController()
        self.window = window
        window.makeKeyAndVisible()
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = NativeAuthPlugin.handleUniversalLink(userActivity)
    }
}

final class AppViewController: CAPBridgeViewController {
    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        AppWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        // Capacitor applies its default background after creating the web view.
        // WindowSurface takes over once React knows the user's chosen theme.
        let background = UIColor.appLaunchBackground
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background
        webView?.underPageBackgroundColor = background
        bridge?.registerPluginInstance(NativeAuthPlugin())
        bridge?.registerPluginInstance(ChatCapturePlugin())
        bridge?.registerPluginInstance(OfflineHomePlugin())
        bridge?.registerPluginInstance(DataExportPlugin())
        bridge?.registerPluginInstance(WindowSurfacePlugin())
        bridge?.registerPluginInstance(NavigationPolicy())
    }
}

// Capacitor initiates the first navigation with load(URLRequest). Supply only
// the signed app's root document, leaving WebKit in charge of HTTPS and cookies.
private final class AppWebView: WKWebView {
    private var launchMark: UIImageView?
    private var launchObservation: NSKeyValueObservation?

    // Keep the same butterfly visible while WebKit starts its content process.
    // Only the first local navigation needs the mark. It must never cover a
    // subsequent reload, capture preview or authorization handoff.
    private func showLaunchMark() {
        guard url == nil, launchMark == nil, let emblem = UIImage(named: "LaunchEmblem") else { return }
        let mark = UIImageView(image: emblem)
        mark.isAccessibilityElement = false
        mark.isUserInteractionEnabled = false
        launchMark = mark
        addSubview(mark)
        setNeedsLayout()
        launchObservation = observe(\.isLoading, options: [.new]) { [weak self] _, change in
            guard change.newValue == false else { return }
            DispatchQueue.main.async { self?.hideLaunchMark() }
        }
    }

    private func hideLaunchMark() {
        launchObservation = nil
        launchMark?.removeFromSuperview()
        launchMark = nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let mark = launchMark else { return }
        // Match the shared launch layer's min(172px, 46vw, 40vh).
        let side = min(172, bounds.width * 0.46, bounds.height * 0.40)
        mark.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        mark.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }

    private func isAppRoot(_ url: URL) -> Bool {
        guard let configured = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String,
              let origin = NativeAuthOrigin(configured) else { return false }
        return NativeAuthOrigin(url.absoluteString)?.value == origin.value
    }

    // Capacitor calls reload() after a WebContent process termination.
    override func reload() -> WKNavigation? {
        guard let url, isAppRoot(url) else { return super.reload() }
        return load(URLRequest(url: url))
    }

    override func load(_ request: URLRequest) -> WKNavigation? {
        guard let url = request.url, isAppRoot(url), request.httpMethod == "GET", request.httpBody == nil,
              let file = Bundle.main.url(forResource: "AppEntry", withExtension: "html"),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe), !data.isEmpty,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                  "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"
              ]) else { return super.load(request) }
        showLaunchMark()
        return loadSimulatedRequest(request, response: response, responseData: data)
    }
}
