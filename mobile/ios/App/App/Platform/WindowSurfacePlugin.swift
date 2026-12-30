import Capacitor
import MarketplaceKit
import UIKit

@objc(WindowSurfacePlugin)
public final class WindowSurfacePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WindowSurfacePlugin"
    public let jsName = "WindowSurface"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setBackground", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openPermissionSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getClientInfo", returnType: CAPPluginReturnPromise)
    ]

    private static func distributionChannel() async -> String {
        #if DEBUG
        return "debug"
        #else
        if #available(iOS 17.4, *), let distributor = try? await AppDistributor.current {
            switch distributor {
            case .appStore: return "app-store"
            case .testFlight: return "testflight"
            default: break
            }
        }
        return "unknown"
        #endif
    }

    @objc func getClientInfo(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let authority = try? CaptureAuthority(self.webView, configuredServer: self.bridge?.config.serverURL),
                  let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                  let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
                  !version.isEmpty, !build.isEmpty else {
                call.reject("Client information is unavailable.", "UNAVAILABLE")
                return
            }
            let channel = await Self.distributionChannel()
            do {
                // Distributor lookup can suspend while the WebView navigates.
                try authority.checkPage()
                guard self.webView === authority.webView else {
                    call.reject("Client information is unavailable.", "UNAVAILABLE")
                    return
                }
                call.resolve(["appVersion": version, "build": build, "channel": channel])
            } catch {
                call.reject("Client information is unavailable.", "UNAVAILABLE")
            }
        }
    }

    @objc func openPermissionSettings(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let authority = try? CaptureAuthority(self.webView, configuredServer: self.bridge?.config.serverURL),
                  authority.webView.url?.path == "/",
                  authority.webView.window?.windowScene?.activationState == .foregroundActive,
                  let target = URL(string: UIApplication.openSettingsURLString),
                  await UIApplication.shared.open(target) else {
                call.reject("Settings unavailable.", "UNAVAILABLE")
                return
            }
            call.resolve()
        }
    }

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
