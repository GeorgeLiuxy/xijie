import Capacitor
import UserNotifications
import UIKit
import WebKit

@objc(ChatPushPlugin)
final class ChatPushPlugin: CAPPlugin, CAPBridgedPlugin, WKHTTPCookieStoreObserver {
    let identifier = "ChatPushPlugin"
    let jsName = "ChatPush"
    let pluginMethods: [CAPPluginMethod] = ["status", "enable", "bind", "disable", "consume", "settings"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private var enrollment: (owner: [String: String], installation: String, digest: Data)?
    private var generation = UUID()

    override func load() {
        webView?.configuration.websiteDataStore.httpCookieStore.add(self)
        Task { @MainActor [weak self] in
            ChatPushCenter.shared.changed = { [weak self] in
                guard let self, (try? self.source()) != nil else { return }
                self.webView?.evaluateJavaScript("window.dispatchEvent(new Event('xijie:push-changed'))")
            }
        }
    }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor in
            guard let source = try? self.source(), let prior = try? ChatPushJournal.load() else { return }
            let cookie: String?
            do { cookie = try await source.cookie() }
            catch let failure as CaptureFailure where failure.status == 401 { cookie = nil }
            catch { return }
            guard (try? ChatPushJournal.load())?.bindingId == prior.bindingId else { return }
            if cookie.map({ ChatPushBinding.session($0, source.origin) }) != prior.sessionDigest {
                try? self.reset()
            }
        }
    }

    @MainActor private func source() throws -> CaptureAuthority {
        let source = try CaptureAuthority(webView, configuredServer: bridge?.config.serverURL)
        guard let path = source.webView.url?.path(percentEncoded: true), ["", "/"].contains(path)
        else { throw CaptureFailure.invalid }
        return source
    }

    @MainActor private func reset() throws {
        generation = UUID()
        enrollment = nil
        try ChatPushCenter.shared.clear()
    }

    @MainActor private func permission() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .notDetermined: return "prompt"
        default: return "denied"
        }
    }

    @MainActor private func device(_ owner: [String: String], _ auth: CaptureAuthority,
                                   _ cookie: String, enable: Bool) async throws -> CaptureObject {
        let center = ChatPushCenter.shared, generation = generation
        var permission = await permission()
        if enable {
            // Only the user-initiated operation may ask for notification permission.
            guard try await auth.verifySession(owner) == cookie, generation == self.generation else {
                throw CaptureFailure.changed
            }
            if permission == "prompt" {
                _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                permission = await self.permission()
            }
        }
        guard generation == self.generation, try await auth.cookie() == cookie else { throw CaptureFailure.changed }
        var data: CaptureObject = ["available": true, "permission": permission, "environment": ChatPushCenter.environment]
        let digest = ChatPushBinding.session(cookie, auth.origin)
        var binding = try ChatPushJournal.load()
        if let prior = binding, prior.sessionDigest != digest || !prior.live || prior.environment != ChatPushCenter.environment {
            try reset()
            binding = nil
        }
        if let prior = binding {
            guard prior.owned(by: owner) else { throw CaptureFailure.changed }
            data["installationId"] = prior.installationId
            data["bindingId"] = prior.bindingId
        }
        guard permission == "granted", enable || binding != nil else { return data }
        if enable {
            let request = self.generation
            let token = try await center.registration()
            guard request == self.generation, try await auth.cookie() == cookie, center.token == token
            else { throw CaptureFailure.changed }
            let installation = binding?.installationId ?? (enrollment?.digest == digest ? enrollment?.installation : nil)
                ?? UUID().uuidString.lowercased()
            enrollment = (owner, installation, digest)
            data["installationId"] = installation
        } else {
            // Registration is asynchronous. A cold notification tap is not delayed
            // behind a second network trip just to refresh the APNs device token.
            center.registerIfNeeded()
        }
        if let token = center.token {
            data["token"] = token
            data["tokenChanged"] = binding?.tokenDigest != ChatPushBinding.digest(token)
        }
        return data
    }

    private enum Action { case status, enable, bind, disable, consume, settings }

    private func perform(_ action: Action, _ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let auth = try self.source()
                let fields = try captureFields(call.options, ["accountId", "sessionId"] +
                    (action == .bind ? ["token", "bindingId"] : []))
                let owner = ["accountId": try captureID(fields["accountId"]), "sessionId": try captureID(fields["sessionId"])]
                if action == .disable {
                    // Logout may already have removed the HttpOnly cookie. Never clear
                    // a binding belonging to a different signed-in session.
                    let binding = try ChatPushJournal.load()
                    if binding?.owned(by: owner) == true || (binding == nil && self.enrollment?.owner == owner) {
                        try self.reset()
                    }
                    call.resolve()
                    return
                }
                let cookie = try await auth.cookie()
                let digest = ChatPushBinding.session(cookie, auth.origin)
                guard try self.source().webView === auth.webView else { throw CaptureFailure.changed }
                switch action {
                case .status, .enable:
                    let data = try await self.device(owner, auth, cookie, enable: action == .enable)
                    guard try await auth.cookie() == cookie, try self.source().webView === auth.webView else { throw CaptureFailure.changed }
                    call.resolve(data)
                case .bind:
                    let generation = self.generation
                    let session = try await auth.verifiedSession(owner)
                    guard session.cookie == cookie, await self.permission() == "granted",
                          try await auth.cookie() == cookie, generation == self.generation,
                          let token = fields["token"] as? String, token == ChatPushCenter.shared.token
                    else { throw CaptureFailure.changed }
                    let bindingId = try captureID(fields["bindingId"])
                    let prior = try ChatPushJournal.load()
                    let installation: String
                    if let old = prior, old.sessionDigest == digest, old.owned(by: owner), old.live {
                        installation = old.installationId
                    } else if let pending = self.enrollment, pending.owner == owner, pending.digest == digest {
                        installation = pending.installation
                    } else { throw CaptureFailure.changed }
                    let same = bindingId == prior?.bindingId && prior?.sessionDigest == digest
                    try ChatPushJournal.save(ChatPushBinding(accountId: owner["accountId"]!, sessionId: owner["sessionId"]!,
                        sessionDigest: digest, expiresAt: session.expiresAt, installationId: installation,
                        environment: ChatPushCenter.environment, bindingId: bindingId, tokenDigest: ChatPushBinding.digest(token),
                        pending: same ? prior?.pending : nil, consumed: same ? prior?.consumed : nil))
                    self.enrollment = nil
                    call.resolve()
                case .consume:
                    guard var record = try ChatPushJournal.load(), record.owned(by: owner), record.sessionDigest == digest,
                          record.live, record.environment == ChatPushCenter.environment else { call.resolve(); return }
                    let tap = record.consume()
                    if !tap.isEmpty { try ChatPushJournal.save(record) }
                    call.resolve(tap)
                case .settings:
                    guard await self.permission() == "denied", let url = URL(string: UIApplication.openNotificationSettingsURLString),
                          await UIApplication.shared.open(url) else { throw CaptureFailure.unavailable }
                    call.resolve()
                case .disable: throw CaptureFailure.invalid
                }
            } catch { call.reject("Notifications are unavailable.", "PUSH_UNAVAILABLE") }
        }
    }

    @objc func status(_ call: CAPPluginCall) { perform(.status, call) }
    @objc func enable(_ call: CAPPluginCall) { perform(.enable, call) }
    @objc func bind(_ call: CAPPluginCall) { perform(.bind, call) }
    @objc func disable(_ call: CAPPluginCall) { perform(.disable, call) }
    @objc func consume(_ call: CAPPluginCall) { perform(.consume, call) }
    @objc func settings(_ call: CAPPluginCall) { perform(.settings, call) }
}
