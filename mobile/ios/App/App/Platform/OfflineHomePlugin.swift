import Capacitor
import CryptoKit
import Foundation
import WebKit

// A session cookie contains 256 random bits. Derive a separate encryption key
// for this origin and purpose. Neither the cookie nor the key is written to disk.
private enum OfflineHomeFile {
    static func key(cookie: String, origin: URL) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(cookie.utf8)),
                               salt: Data(origin.absoluteString.utf8),
                               info: Data("elynear.offline-home.v1".utf8), outputByteCount: 32)
    }

    private static func url() throws -> URL {
        let manager = FileManager.default
        let caches = try manager.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return caches.appendingPathComponent("OfflineHome-v1.enc")
    }

    static func read(using key: SymmetricKey) throws -> Data? {
        let file = try url()
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= OfflineHomeIdentity.byteLimit + 28 else { throw CaptureFailure.storage }
        return try AES.GCM.open(AES.GCM.SealedBox(combined: Data(contentsOf: file)), using: key)
    }

    static func write(_ data: Data, using key: SymmetricKey) throws {
        guard let encrypted = try AES.GCM.seal(data, using: key).combined else { throw CaptureFailure.storage }
        try encrypted.write(to: url(), options: [.atomic, .completeFileProtection])
    }

    static func remove() throws {
        let file = try url()
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }
}

@objc(OfflineHomePlugin)
final class OfflineHomePlugin: CAPPlugin, CAPBridgedPlugin, WKHTTPCookieStoreObserver {
    let identifier = "OfflineHomePlugin"
    let jsName = "OfflineHome"
    let pluginMethods: [CAPPluginMethod] = ["read", "bind", "write", "clear"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private struct Binding {
        let id = UUID().uuidString.lowercased()
        let deadline = ContinuousClock.now.advanced(by: .seconds(15 * 60))
        let identity: OfflineHomeIdentity
        let key: SymmetricKey
    }

    // Every await may race a logout, a new bind, or a more recent snapshot.
    private var generation = UUID()
    private var lastWrite = UUID()
    private var binding: Binding?
    private var cacheOwner: OfflineCacheSession?
    let cache = OfflineCachePlugin()

    @MainActor private func restoreCache(_ identity: OfflineHomeIdentity, key: SymmetricKey) {
        let owner = OfflineCacheSession(identity, homeKey: key)
        guard owner != cacheOwner else { return }
        cacheOwner = owner
        cache.reset(owner)
    }

    @MainActor func authorizeCache(_ request: OfflineCacheRequest) async throws -> (owner: OfflineCacheSession, lease: ContinuousClock.Instant?) {
        guard let owner = cacheOwner else { throw CaptureFailure.changed }
        let source = try authority()
        let cookie = try await source.cookie()
        guard cacheOwner == owner, try authority().webView === source.webView else { throw CaptureFailure.changed }
        let key = OfflineHomeFile.key(cookie: cookie, origin: source.origin)
        guard OfflineCacheSession(owner.identity, homeKey: key) == owner else { throw CaptureFailure.changed }
        let live = binding.map { $0.key == key && $0.identity == owner.identity && ContinuousClock.now < $0.deadline } ?? false
        try owner.check(request, live: live)
        return (owner, live ? binding?.deadline : nil)
    }
    private var expiry: Task<Void, Never>?

    override func load() {
        webView?.configuration.websiteDataStore.httpCookieStore.add(self)
    }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor in
            guard let owner = self.cacheOwner, let authority = try? self.authority() else { return }
            let cookie = try? await authority.cookie()
            guard self.cacheOwner == owner else { return }
            if cookie.map({ OfflineCacheSession(owner.identity, homeKey: OfflineHomeFile.key(cookie: $0, origin: authority.origin)) }) != owner {
                try? self.erase()
            }
        }
    }

    @MainActor private func authority() throws -> CaptureAuthority {
        let source = try CaptureAuthority(webView, configuredServer: bridge?.config.serverURL)
        guard let page = source.webView.url, ["", "/"].contains(page.path(percentEncoded: true))
        else { throw CaptureFailure.invalid }
        return source
    }

    // WebKit can restart without killing the native app. Keep encrypted
    // history but retire any in-flight verification from the previous page.
    @MainActor func newDocument() {
        generation = UUID()
        binding = nil
        lastWrite = UUID()
        if let cacheOwner { cache.reset(cacheOwner) }
    }

    @MainActor private func erase() throws {
        generation = UUID()
        cacheOwner = nil
        cache.reset(nil)
        binding = nil
        expiry?.cancel()
        expiry = nil
        try OfflineHomeFile.remove()
    }

    @MainActor private func expire(_ identity: OfflineHomeIdentity) {
        expiry?.cancel()
        let delay = max(0, identity.expiresAt - Int(Date().timeIntervalSince1970 * 1000))
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
            if !Task.isCancelled { try? self?.erase() }
        }
    }

    private func perform(_ call: CAPPluginCall, fields: [String],
                         work: @escaping @MainActor (CaptureObject, CaptureAuthority) async throws -> CaptureObject) {
        Task { @MainActor in
            do {
                let source = try self.authority()
                let result = try await work(captureFields(call.options, fields), source)
                guard try self.authority().webView === source.webView else { throw CaptureFailure.changed }
                call.resolve(result)
            } catch {
                call.reject("Local history is unavailable.", "OFFLINE_HOME_UNAVAILABLE")
            }
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        perform(call, fields: []) { _, source in
            let generation = self.generation
            let cookie: String
            do {
                cookie = try await source.cookie()
            } catch {
                guard generation == self.generation else { return [:] }
                try self.erase()
                guard (error as? CaptureFailure)?.status == 401 else { throw error }
                return ["sessionPresent": false]
            }
            guard generation == self.generation else { return [:] }
            // This hint only controls the launch UI. It never grants access.
            do {
                let key = OfflineHomeFile.key(cookie: cookie, origin: source.origin)
                guard let data = try OfflineHomeFile.read(using: key) else { return ["sessionPresent": true] }
                let identity = try OfflineHomeIdentity(snapshot: data)
                guard let snapshot = String(data: data, encoding: .utf8) else { throw CaptureFailure.invalid }
                self.restoreCache(identity, key: key)
                self.expire(identity)
                return ["sessionPresent": true, "snapshot": snapshot]
            } catch {
                try self.erase()
                return ["sessionPresent": true]
            }
        }
    }

    @objc func bind(_ call: CAPPluginCall) {
        perform(call, fields: ["accountId", "sessionId", "expiresAt"]) { args, source in
            let identity = try OfflineHomeIdentity(args)
            let generation = UUID()
            self.generation = generation
            self.binding = nil
            let owner = ["accountId": identity.accountId, "sessionId": identity.sessionId]
            let cookie: String
            do {
                cookie = try await source.verifySession(owner, expiresAtMs: identity.expiresAt)
            } catch let failure as CaptureFailure where failure.status == 401 || failure.status == 409 {
                if self.generation == generation { try self.erase() }
                throw failure
            }
            guard self.generation == generation, try self.authority().webView === source.webView else { throw CaptureFailure.changed }
            let key = OfflineHomeFile.key(cookie: cookie, origin: source.origin)
            let previous = try? OfflineHomeFile.read(using: key)
            if previous.flatMap({ try? OfflineHomeIdentity(snapshot: $0) }) != identity {
                try OfflineHomeFile.remove()
            }
            let binding = Binding(identity: identity, key: key)
            self.binding = binding
            self.restoreCache(identity, key: key)
            self.expire(identity)
            return ["binding": binding.id]
        }
    }

    @objc func write(_ call: CAPPluginCall) {
        perform(call, fields: ["binding", "snapshot"]) { args, source in
            guard let binding = self.binding, args["binding"] as? String == binding.id,
                  let snapshot = args["snapshot"] as? String, snapshot.utf8.count <= OfflineHomeIdentity.byteLimit
            else { throw CaptureFailure.invalid }
            let data = Data(snapshot.utf8)
            guard try OfflineHomeIdentity(snapshot: data) == binding.identity else { throw CaptureFailure.changed }
            let write = UUID()
            self.lastWrite = write
            let cookie = try await source.cookie()
            guard self.binding?.id == binding.id, self.lastWrite == write,
                  ContinuousClock.now < binding.deadline, try self.authority().webView === source.webView,
                  OfflineHomeFile.key(cookie: cookie, origin: source.origin) == binding.key
            else { throw CaptureFailure.changed }
            try binding.identity.checkExpiry()
            try OfflineHomeFile.write(data, using: binding.key)
            return [:]
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        perform(call, fields: []) { _, _ in
            try self.erase()
            return [:]
        }
    }
}
