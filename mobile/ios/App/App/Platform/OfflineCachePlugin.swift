import Capacitor
import Foundation

@objc(OfflineCachePlugin)
final class OfflineCachePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "OfflineCachePlugin"
    let jsName = "OfflineCache"
    let pluginMethods: [CAPPluginMethod] = ["read", "write", "remove", "clear"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    weak var home: OfflineHomePlugin?
    private let store = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first.map {
        OfflineCacheStore(root: $0.appendingPathComponent("OfflineCache-v1", isDirectory: true))
    }
    private var pending = 0
    private var epoch = UUID()
    private var tail: Task<Void, Never>?

    @MainActor func reset(_ owner: OfflineCacheSession?) {
        epoch = UUID()
        let previous = tail
        tail = Task { [store] in
            await previous?.value
            if let owner { try? await store?.adopt(owner) }
            else { try? await store?.erase() }
        }
    }

    private func submit(_ action: OfflineCacheRequest.Action, _ call: CAPPluginCall) {
        Task { @MainActor in
            // Limit queued image payloads, but always admit invalidations.
            guard self.pending < 16 || action == .remove || action == .clear else {
                call.reject("Local history is unavailable.", "OFFLINE_CACHE_UNAVAILABLE")
                return
            }
            self.pending += 1
            let previous = self.tail, epoch = self.epoch
            // Resolve cookies in request order so a deletion is a barrier to older writes.
            self.tail = Task { @MainActor in
                await previous?.value
                defer { self.pending -= 1 }
                do {
                    guard self.epoch == epoch, let home = self.home, let store = self.store
                    else { throw CaptureFailure.changed }
                    let request = try OfflineCacheRequest(action, call.options)
                    let (owner, lease) = try await home.authorizeCache(request)
                    guard self.epoch == epoch else { throw CaptureFailure.changed }
                    let response = try await store.execute(request, owner: owner, lease: lease)
                    guard self.epoch == epoch, try await home.authorizeCache(request).owner == owner,
                          self.epoch == epoch else { throw CaptureFailure.changed }
                    call.resolve(response)
                } catch {
                    call.reject("Local history is unavailable.", "OFFLINE_CACHE_UNAVAILABLE")
                }
            }
        }
    }

    @objc func read(_ call: CAPPluginCall) { submit(.read, call) }
    @objc func write(_ call: CAPPluginCall) { submit(.write, call) }
    @objc func remove(_ call: CAPPluginCall) { submit(.remove, call) }
    @objc func clear(_ call: CAPPluginCall) { submit(.clear, call) }
}
