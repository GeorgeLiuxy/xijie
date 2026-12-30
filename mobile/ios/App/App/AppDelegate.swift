import UIKit
import UserNotifications
import Network
import Capacitor
import WebKit

private extension UIColor {
    static var appLaunchBackground: UIColor { UIColor(named: "LaunchBackground") ?? .systemBackground }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        ChatPushCenter.shared.didRegister(token)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        ChatPushCenter.shared.didRegister(nil)
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        Task { @MainActor in
            ChatPushCenter.shared.open(response)
            completionHandler()
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        // Foreground conversations already receive live updates.
        completionHandler([])
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "西界", sessionRole: session.role)
        if session.role == .windowApplication { configuration.delegateClass = AppScene.self }
        return configuration
    }
}

final class AppScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var routeMonitor: NWPathMonitor?
    private var previousPath: NWPath?

    func sceneDidBecomeActive(_ scene: UIScene) {
        guard scene === window?.windowScene, routeMonitor == nil else { return }
        let monitor = NWPathMonitor()
        routeMonitor = monitor
        monitor.pathUpdateHandler = { [weak self, weak monitor] path in
            DispatchQueue.main.async {
                guard let self, let monitor, self.routeMonitor === monitor else { return }
                let previous = self.previousPath
                self.previousPath = path
                // Foregrounding already wakes the web client. The first
                // reading is only a baseline, never proof of connectivity.
                if let previous, previous != path { self.networkPathChanged() }
            }
        }
        monitor.start(queue: .main)
    }

    func sceneWillResignActive(_ scene: UIScene) { stopMonitoring() }
    func sceneDidDisconnect(_ scene: UIScene) { stopMonitoring() }

    private func stopMonitoring() {
        routeMonitor?.cancel()
        routeMonitor = nil
        previousPath = nil
    }

    func networkPathChanged() {
        guard routeMonitor != nil, window?.windowScene?.activationState == .foregroundActive,
              let controller = window?.rootViewController as? AppViewController,
              let page = controller.webView as? AppWebView else { return }
        page.wakeForegroundReads()
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard session.role == .windowApplication, let scene = scene as? UIWindowScene else { return }
        if let response = options.notificationResponse { ChatPushCenter.shared.open(response) }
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
        configuration.setURLSchemeHandler(BundledMediaHandler(), forURLScheme: BundledMedia.scheme)
        // Simulated HTTPS documents can lose CSS env() values on reload.
        // Ask UIKit for the current geometry in an isolated, main-frame world.
        let insets = SafeAreaListener()
        configuration.userContentController.add(insets, contentWorld: .defaultClient, name: "elynearInsets")
        configuration.userContentController.addUserScript(WKUserScript(
            source: SafeAreaListener.install,
            injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        let view = AppWebView(frame: frame, configuration: configuration)
        insets.view = view
        return view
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
        bridge?.registerPluginInstance(ChatPushPlugin())
        bridge?.registerPluginInstance(PostageStorePlugin())
        let home = OfflineHomePlugin()
        home.cache.home = home
        (webView as? AppWebView)?.home = home
        bridge?.registerPluginInstance(home)
        bridge?.registerPluginInstance(home.cache)
        bridge?.registerPluginInstance(DataExportPlugin())
        bridge?.registerPluginInstance(WindowSurfacePlugin())
        bridge?.registerPluginInstance(CallAudioPlugin())
        bridge?.registerPluginInstance(NavigationPolicy())
    }
}

@MainActor private final class SafeAreaListener: NSObject, WKScriptMessageHandler {
    // Keyboard pan and resize are independent on iOS. A fixed 100dvh
    // shell can move under the status bar even with correct safe-area values.
    static let install = """
        (() => {
          window.webkit.messageHandlers.elynearInsets.postMessage(null)
          const viewport = window.visualViewport
          if (!viewport) return
          const root = document.documentElement
          let frame = 0
          function sync() {
            frame = 0
            const layout = Math.max(root.clientHeight, parseFloat(root.style.getPropertyValue('--ios-window-height')) || 0)
            const visible = Math.min(innerHeight, viewport.height)
            const keyboard = Math.abs(viewport.scale - 1) < .02 && layout - visible > 75 && visible > 0
            if (!keyboard) {
              root.removeAttribute('data-ios-keyboard')
              root.style.removeProperty('--ios-visible-height')
              root.style.removeProperty('--ios-visible-top')
              return
            }
            root.setAttribute('data-ios-keyboard', '')
            const top = Math.max(0, Math.min(viewport.pageTop, layout - visible))
            root.style.setProperty('--ios-visible-top', top + 'px')
            root.style.setProperty('--ios-visible-height', visible + 'px')
          }
          function queue() { if (!frame) frame = requestAnimationFrame(sync) }
          for (const event of ['scroll','resize']) viewport.addEventListener(event, queue)
          for (const event of ['resize','pageshow','focusin','focusout','elynear:insets']) window.addEventListener(event, queue)
          queue()
        })()
        """
    weak var view: AppWebView?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, view === message.webView else { return }
        view?.syncInsets(force: true)
    }
}

// Capacitor initiates the first navigation with load(URLRequest). Supply only
// the signed app's root document, leaving WebKit in charge of HTTPS and cookies.
final class AppWebView: WKWebView {
    weak var home: OfflineHomePlugin?
    private var launchCover: (surface: UIView, mark: UIImageView)?
    private var launchObservation: NSKeyValueObservation?

    // Keep the same butterfly visible while WebKit starts its content process.
    // Only the first local navigation needs the mark. It must never cover a
    // subsequent reload, capture preview or authorization handoff.
    private func showLaunchMark() {
        guard url == nil, launchCover == nil, let emblem = UIImage(named: "LaunchEmblem") else { return }
        let surface = UIView(frame: bounds)
        surface.isUserInteractionEnabled = false
        surface.accessibilityElementsHidden = true
        surface.backgroundColor = .appLaunchBackground
        let mark = UIImageView(image: emblem)
        surface.addSubview(mark)
        launchCover = (surface, mark)
        addSubview(surface)
        setNeedsLayout()
        launchObservation = observe(\.isLoading, options: [.new]) { [weak self] _, change in
            guard change.newValue == false else { return }
            DispatchQueue.main.async { self?.finishLaunchAfterPaint() }
        }
    }

    // WebKit can finish loading before it paints a frame. Remove both the
    // background and mark together, never over a partially drawn inbox.
    private func finishLaunchAfterPaint() {
        launchObservation = nil
        guard let mark = launchCover?.mark else { return }
        guard let url, isAppRoot(url), !isLoading else {
            hideLaunchCover()
            return
        }
        let finish: @MainActor @Sendable () -> Void = { [weak self, weak mark] in
            guard let self, let mark, self.launchCover?.mark === mark else { return }
            self.hideLaunchCover()
        }
        // Use an isolated world. No page content or session data crosses the bridge.
        callAsyncJavaScript("""
            return new Promise(done => {
                const deadline = performance.now() + 500;
                function handoff() {
                    const launch = document.querySelector('body > .native-launch');
                    if (!launch && document.querySelector('#root > .app-launch') && performance.now() < deadline) {
                        requestAnimationFrame(handoff);
                        return;
                    }
                    // Release before the mark leaves the centre on a signed-out launch.
                    if (launch?.dataset.into === 'login' || launch?.dataset.into === 'recovery') {
                        done(true);
                        return;
                    }
                    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
                }
                requestAnimationFrame(handoff);
            });
            """, in: nil, in: .defaultClient) { _ in finish() }
        // Animation frames can stop when the app is backgrounded or the page fails.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.65, execute: finish)
    }

    private func hideLaunchCover() {
        launchObservation = nil
        launchCover?.surface.removeFromSuperview()
        launchCover = nil
    }

    private var lastInsets: UIEdgeInsets?
    private var lastSize: CGSize?

    func syncInsets(force: Bool = false) {
        guard let window, let url, isAppRoot(url), !bounds.isEmpty else { return }
        let frame = convert(bounds, to: window)
        let safe = window.safeAreaLayoutGuide.layoutFrame
        guard safe.intersects(frame) else { return }
        let insets = UIEdgeInsets(top: max(0, safe.minY - frame.minY), left: max(0, safe.minX - frame.minX),
                                  bottom: max(0, frame.maxY - safe.maxY), right: max(0, frame.maxX - safe.maxX))
        guard force || lastInsets != insets || lastSize != frame.size else { return }
        lastSize = frame.size
        lastInsets = insets
        let sides = ["top": insets.top, "left": insets.left, "bottom": insets.bottom, "right": insets.right]
        callAsyncJavaScript("""
            const style = document.documentElement.style
            for (const [side, points] of Object.entries(sides))
                style.setProperty('--safe-area-inset-' + side, points + 'px')
            style.setProperty('--ios-window-height', height + 'px')
            window.dispatchEvent(new Event('elynear:insets'))
            """, arguments: ["sides": sides, "height": frame.height], in: nil, in: .defaultClient, completionHandler: nil)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        syncInsets()
        guard let (surface, mark) = launchCover else { return }
        surface.frame = bounds
        // Match the shared launch layer's min(172px, 46vw, 40vh).
        let side = min(172, bounds.width * 0.46, bounds.height * 0.40)
        mark.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        mark.center = CGPoint(x: surface.bounds.midX, y: surface.bounds.midY)
    }

    private func isAppRoot(_ url: URL) -> Bool {
        guard let configured = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String,
              let origin = NativeAuthOrigin(configured) else { return false }
        return NativeAuthOrigin(url.absoluteString)?.value == origin.value
    }

    func wakeForegroundReads() {
        guard let url, isAppRoot(url), let origin = NativeAuthOrigin(url.absoluteString),
              window?.windowScene?.activationState == .foregroundActive else { return }
        // A slow image can keep isLoading true while the conversation is already usable.
        // Check the actual main document in an isolated world before delivering a hint.
        callAsyncJavaScript("""
            const wake = () => {
              if (document.visibilityState !== 'visible' || location.origin !== expected ||
                  location.pathname !== '/' || location.search || location.hash) return
              window.dispatchEvent(new Event('xijie:network-change'))
            }
            if (document.readyState === 'loading') {
              if (window.elynearWakePending) return
              window.elynearWakePending = true
              document.addEventListener('DOMContentLoaded', wake, {once:true})
            } else {
              wake()
            }
            """, arguments: ["expected": origin.value], in: nil, in: .defaultClient, completionHandler: nil)
    }

    // Capacitor calls reload() after a WebContent process termination.
    override func reload() -> WKNavigation? {
        guard let url, isAppRoot(url) else { return super.reload() }
        return load(URLRequest(url: url))
    }

    override func load(_ request: URLRequest) -> WKNavigation? {
        lastInsets = nil
        home?.newDocument()
        if self.url != nil { hideLaunchCover() }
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
