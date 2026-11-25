import UIKit
import WebKit
import Capacitor

/// Privileged pages and same-origin user content share the service's HTTPS authority.
/// Leave external links to the OS and keep authentication tickets out of WebKit.
@objc(NavigationPolicy)
final class NavigationPolicy: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NavigationPolicy"
    let jsName = "NavigationPolicy"
    let pluginMethods: [CAPPluginMethod] = []

    override func shouldOverrideLoad(_ action: WKNavigationAction) -> NSNumber? {
        guard action.targetFrame?.isMainFrame != false,
              let url = action.request.url, let config = bridge?.config else { return true }
        let expected = config.serverURL
        if url.scheme == "https", url.host?.lowercased() == expected.host?.lowercased(),
           (url.port ?? 443) == (expected.port ?? 443), url.user == nil, url.password == nil {
            return url.path == "/native-auth/complete" ? true : nil
        }
        if url.scheme == config.localURL.scheme, url.host == config.localURL.host,
           url.path == "/release-offline.html" { return nil }
        if action.navigationType == .linkActivated, action.targetFrame?.isMainFrame != false,
           ["https", "mailto", "tel"].contains(url.scheme ?? "") {
            UIApplication.shared.open(url)
        }
        return true
    }
}
