import Capacitor
import UIKit

@objc(WindowSurfacePlugin)
public final class WindowSurfacePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WindowSurfacePlugin"
    public let jsName = "WindowSurface"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "setBackground", returnType: CAPPluginReturnPromise)]

    @objc func setBackground(_ call: CAPPluginCall) {
        guard let hex = call.getString("color"), hex.utf8.count == 7, hex.first == "#",
              hex.dropFirst().allSatisfy({ $0.isHexDigit }), let rgb = UInt32(hex.dropFirst(), radix: 16) else {
            call.reject("Expected a color in #RRGGBB format.", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            guard let view = self.bridge?.viewController?.viewIfLoaded, let webView = self.webView else {
                call.reject("Window is unavailable.", "UNAVAILABLE")
                return
            }
            let color = UIColor(red: CGFloat((rgb >> 16) & 255) / 255,
                                green: CGFloat((rgb >> 8) & 255) / 255,
                                blue: CGFloat(rgb & 255) / 255, alpha: 1)
            view.window?.backgroundColor = color
            view.backgroundColor = color
            webView.backgroundColor = color
            webView.underPageBackgroundColor = color
            webView.scrollView.backgroundColor = color
            call.resolve()
        }
    }
}
