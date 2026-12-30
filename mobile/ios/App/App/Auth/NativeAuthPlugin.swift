import AuthenticationServices
import Capacitor
import UIKit

private final class BrowserAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    let window: UIWindow
    init(_ window: UIWindow) { self.window = window }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
}

@objc(NativeAuthPlugin)
final class NativeAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeAuthPlugin"
    let jsName = "NativeAuth"
    let pluginMethods: [CAPPluginMethod] = ["getCapabilities", "prepare", "launch", "getPending", "resume", "clear"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private var browser: ASWebAuthenticationSession?
    private var browserKey: String?
    private var anchor: BrowserAnchor?
    private static let providers = ["apple", "google", "wechat"]

    private static var configuredOrigin: NativeAuthOrigin? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String else { return nil }
        return NativeAuthOrigin(raw)
    }

    // Handle the callback before Capacitor's generic appUrlOpen notifications, even if stale.
    @MainActor static func handleUniversalLink(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == NSUserActivityTypeBrowsingWeb, let url = activity.webpageURL,
              let origin = configuredOrigin, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              origin.isCallback(parts) else { return false }
        _ = try? origin.receive(url)
        return true
    }

    private func perform(_ call: CAPPluginCall, fields: Set<String>,
                         work: @escaping @MainActor (NativeAuthOrigin, [String: Any]) throws -> Void) {
        DispatchQueue.main.async {
            do {
                guard let origin = Self.configuredOrigin, let serverURL = self.bridge?.config.serverURL,
                      NativeAuthOrigin(serverURL.absoluteString)?.value == origin.value,
                      let page = self.webView?.url, let parts = URLComponents(url: page, resolvingAgainstBaseURL: false),
                      origin.matches(parts) else { throw NativeAuthError.unavailable }
                guard let options = call.options as? [String: Any],
                      Set(options.keys).isSubset(of: fields) else { throw NativeAuthError.invalid }
                try work(origin, options)
            } catch {
                let failure = error as? NativeAuthError ?? .unavailable
                call.reject("Native authorization could not be completed.", failure.code, nil, ["status": failure.status])
            }
        }
    }

    private func optionalId(_ options: [String: Any], _ name: String) throws -> String? {
        guard let value = options[name], !(value is NSNull) else { return nil }
        guard let id = value as? String, id.utf8.count == 36,
              id.range(of: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
                       options: .regularExpression) != nil else {
            throw NativeAuthError.invalid
        }
        return id
    }

    @objc func getCapabilities(_ call: CAPPluginCall) {
        perform(call, fields: []) { _, _ in
            call.resolve(["version": 1, "browserProviders": Self.providers, "googleLink": true,
                          "wechatNative": ["configured": false, "installed": false]])
        }
    }

    @objc func prepare(_ call: CAPPluginCall) {
        perform(call, fields: ["provider", "purpose", "transport", "expectedSessionId", "previousAccountId"]) { origin, options in
            guard let provider = options["provider"] as? String, Self.providers.contains(provider),
                  let purpose = options["purpose"] as? String, ["sign_in", "switch", "reauthenticate", "link_google"].contains(purpose),
                  purpose != "link_google" || provider == "google" else {
                throw NativeAuthError.invalid
            }
            if let transport = options["transport"] {
                if transport as? String == "wechat_sdk", provider == "wechat" { throw NativeAuthError.wechatUnavailable }
                guard transport as? String == "browser" else { throw NativeAuthError.invalid }
            }
            let session = try self.optionalId(options, "expectedSessionId")
            let account = try self.optionalId(options, "previousAccountId")
            guard (session == nil) == (account == nil), purpose == "sign_in" || session != nil else {
                throw NativeAuthError.invalid
            }
            if let prior = try NativeAuthJournal.pendingForUI(origin: origin.value), prior.stage != .failed,
               prior.provider == provider, prior.purpose == purpose,
               prior.expectedSessionId == session, prior.previousAccountId == account {
                call.resolve(prior.publicState)
                return
            }
            let record = try NativeAuthRecord(origin: origin.value, provider: provider, purpose: purpose,
                                              expectedSessionId: session, previousAccountId: account)
            try NativeAuthJournal.save(record)
            self.stopBrowser()
            call.resolve(record.publicState)
        }
    }

    @objc func launch(_ call: CAPPluginCall) {
        perform(call, fields: ["attemptId", "startKey", "transport", "expiresAt", "launchUrl"]) { origin, options in
            guard let id = try self.optionalId(options, "attemptId"), let key = try self.optionalId(options, "startKey"),
                  let expires = options["expiresAt"] as? NSNumber, CFGetTypeID(expires) != CFBooleanGetTypeID(),
                  expires.doubleValue.isFinite, expires.doubleValue.rounded(.down) == expires.doubleValue,
                  expires.doubleValue > NativeAuthRecord.now,
                  options["transport"] == nil || options["transport"] as? String == "browser",
                  let rawURL = options["launchUrl"] as? String else { throw NativeAuthError.invalid }
            guard var record = try NativeAuthJournal.load(origin: origin.value), record.startKey == key,
                  record.attemptId == nil || record.attemptId == id else { throw NativeAuthError.scopeChanged }
            let url = try origin.launchURL(rawURL, attemptId: id, proof: record.launchProof)
            if record.stage == .waiting { call.resolve(); return }
            guard record.stage == .prepared else { throw NativeAuthError.restart }
            record.attemptId = id
            record.stage = .waiting
            if #available(iOS 17.4, *) { record.browserProcess = NativeAuthRecord.process }
            // The server cannot extend the local five-minute lifetime, even if its clock is ahead.
            record.expiresAt = min(expires.doubleValue, record.expiresAt)
            try NativeAuthJournal.save(record)
            try self.openBrowser(url, origin: origin, key: key, call: call)
        }
    }

    @MainActor private func stopBrowser() {
        browserKey = nil
        browser?.cancel()
        browser = nil
        anchor = nil
    }

    @MainActor private func openBrowser(_ url: URL, origin: NativeAuthOrigin, key: String, call: CAPPluginCall) throws {
        if #available(iOS 17.4, *) {
            guard let window = webView?.window else {
                try markFailed(origin, key: key, code: "AUTH_SERVICE_UNAVAILABLE")
                throw NativeAuthError.unavailable
            }
            let session = ASWebAuthenticationSession(url: url, callback: .https(host: origin.host, path: NativeAuthOrigin.callbackPath)) { callback, error in
                DispatchQueue.main.async {
                    guard self.browserKey == key else { return }
                    self.browserKey = nil
                    self.browser = nil
                    self.anchor = nil
                    if let callback {
                        if (try? origin.receive(callback, startKey: key)) != true {
                            // The system sheet is closed. Do not leave the user waiting
                            // for a second callback that can no longer arrive.
                            try? self.markFailed(origin, key: key, code: "AUTH_RESTART_REQUIRED")
                        }
                    } else {
                        let cancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                        try? self.markFailed(origin, key: key, code: cancelled ? "AUTH_CANCELLED" : "AUTH_SERVICE_UNAVAILABLE")
                    }
                }
            }
            let context = BrowserAnchor(window)
            session.presentationContextProvider = context
            anchor = context
            browserKey = key
            browser = session
            guard session.start() else {
                stopBrowser()
                try markFailed(origin, key: key, code: "AUTH_SERVICE_UNAVAILABLE")
                throw NativeAuthError.unavailable
            }
            call.resolve()
        } else {
            // Earlier systems receive the same verified HTTPS callback via Associated Domains.
            UIApplication.shared.open(url) { opened in
                DispatchQueue.main.async {
                    if opened { call.resolve(); return }
                    try? self.markFailed(origin, key: key, code: "AUTH_SERVICE_UNAVAILABLE")
                    call.reject("The authorization browser could not open.", "AUTH_SERVICE_UNAVAILABLE", nil, ["status": 503])
                }
            }
        }
    }

    @MainActor private func markFailed(_ origin: NativeAuthOrigin, key: String, code: String) throws {
        guard var record = try NativeAuthJournal.load(origin: origin.value),
              record.startKey == key, record.stage == .waiting else { return }
        record.stage = .failed
        record.failureCode = code
        try NativeAuthJournal.save(record)
    }

    @objc func getPending(_ call: CAPPluginCall) {
        perform(call, fields: ["attemptId", "startKey"]) { origin, options in
            let id = try self.optionalId(options, "attemptId")
            let key = try self.optionalId(options, "startKey")
            guard let record = try NativeAuthJournal.pendingForUI(origin: origin.value) else {
                if self.browserKey != nil { self.stopBrowser() }
                call.resolve(["pending": false])
                return
            }
            guard (id == nil || id == record.attemptId), (key == nil || key == record.startKey) else {
                throw NativeAuthError.scopeChanged
            }
            call.resolve(record.publicState)
        }
    }

    @objc func resume(_ call: CAPPluginCall) { getPending(call) }

    @objc func clear(_ call: CAPPluginCall) {
        perform(call, fields: ["attemptId", "startKey"]) { origin, options in
            let id = try self.optionalId(options, "attemptId")
            let key = try self.optionalId(options, "startKey")
            let record = try NativeAuthJournal.load(origin: origin.value)
            if (id == nil || id == record?.attemptId) && (key == nil || key == record?.startKey) {
                try NativeAuthJournal.clear()
                self.stopBrowser()
            }
            call.resolve()
        }
    }
}
