import AVFAudio
import Capacitor
import UIKit

@objc(CallAudioPlugin)
final class CallAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "CallAudioPlugin"
    let jsName = "CallAudio"
    let pluginMethods: [CAPPluginMethod] = ["begin", "select", "end"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private struct Lease {
        let id: String
        let category: AVAudioSession.Category
        let mode: AVAudioSession.Mode
        let options: AVAudioSession.CategoryOptions
    }
    @MainActor private var lease: Lease?
    @MainActor private var session: AVAudioSession { .sharedInstance() }

    override func load() {
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
        nc.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(stopped), name: AVAudioSession.mediaServicesWereLostNotification, object: nil)
        nc.addObserver(self, selector: #selector(stopped), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    @MainActor private func root() throws {
        let auth = try CaptureAuthority(webView, configuredServer: bridge?.config.serverURL)
        guard let path = auth.webView.url?.path(percentEncoded: true), ["", "/"].contains(path) else { throw CaptureFailure.changed }
    }

    static func route(outputs: [AVAudioSession.Port], phone: Bool) -> CaptureObject {
        let speaker = outputs == [.builtInSpeaker]
        let receiver = outputs == [.builtInReceiver]
        return ["route": speaker ? "speaker" : receiver ? "receiver" : "external",
                "switchable": phone && (speaker || receiver)]
    }

    @MainActor private func state() -> CaptureObject {
        Self.route(outputs: session.currentRoute.outputs.map(\.portType), phone: UIDevice.current.userInterfaceIdiom == .phone)
    }

    @MainActor private func send(_ id: String, interrupted: Bool) {
        guard (try? root()) != nil else { return }
        var message = state()
        message["id"] = id
        message["interrupted"] = interrupted
        guard let data = try? JSONSerialization.data(withJSONObject: message),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('xijie:call-audio',{detail:\(json)}))")
    }

    @MainActor private func release(_ notify: Bool = false) {
        guard let old = lease else { return }
        lease = nil
        if notify { send(old.id, interrupted: true) }
        // Don't change an audio session that another feature has since claimed.
        guard session.category == .playAndRecord, session.mode == .voiceChat else { return }
        try? session.overrideOutputAudioPort(.none)
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        try? session.setCategory(old.category, mode: old.mode, options: old.options)
    }

    @objc private func stopped() {
        Task { @MainActor in self.release(true) }
    }

    @objc private func interrupted(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        stopped()
    }

    @objc private func routeChanged(_ n: Notification) {
        let reason = (n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
        Task { @MainActor in
            guard let active = self.lease else { return }
            if reason == .oldDeviceUnavailable || reason == .noSuitableRouteForCategory {
                self.release(true)
            } else {
                self.send(active.id, interrupted: false)
            }
        }
    }

    private enum Action { case begin, select, end }
    private func run(_ action: Action, _ call: CAPPluginCall) {
        Task { @MainActor in
            var started = false
            do {
                let fields = try captureFields(call.options, action == .select ? ["id", "speaker"] : ["id"])
                let id = try captureID(fields["id"])
                if action == .end {
                    if self.lease?.id == id { self.release() }
                    call.resolve()
                    return
                }
                try self.root()
                guard self.webView?.window?.windowScene?.activationState == .foregroundActive else { throw CaptureFailure.changed }
                let session = self.session
                if action == .begin {
                    guard self.lease == nil else { throw CaptureFailure.conflict }
                    let granted: Bool
                    if #available(iOS 17.0, *) { granted = AVAudioApplication.shared.recordPermission == .granted }
                    else { granted = session.recordPermission == .granted }
                    guard granted else { throw CaptureFailure.unavailable }
                    self.lease = Lease(id: id, category: session.category, mode: session.mode, options: session.categoryOptions)
                    started = true
                    // voiceChat enables hands-free Bluetooth without forcing the loudspeaker.
                    try session.setCategory(.playAndRecord, mode: .voiceChat)
                    try session.setActive(true)
                } else {
                    guard self.lease?.id == id, let enable = captureBool(fields["speaker"]) else { throw CaptureFailure.changed }
                    // Keep an existing wired or Bluetooth route private.
                    if self.state()["switchable"] as? Bool == true {
                        try session.overrideOutputAudioPort(enable ? .speaker : .none)
                    }
                }
                call.resolve(self.state())
            } catch {
                if started { self.release() }
                call.reject("Audio output unavailable.", "AUDIO_OUTPUT_UNAVAILABLE")
            }
        }
    }

    @objc func begin(_ call: CAPPluginCall) { run(.begin, call) }
    @objc func select(_ call: CAPPluginCall) { run(.select, call) }
    @objc func end(_ call: CAPPluginCall) { run(.end, call) }
}
