import AVFoundation
import Capacitor
import CryptoKit
import UIKit

@objc(ChatCapturePlugin)
final class ChatCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ChatCapturePlugin"
    let jsName = "ChatCapture"
    let pluginMethods: [CAPPluginMethod] = ["capture", "getPending", "read", "checkpoint", "release", "reconcileOwner"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let store = CaptureStore()
    private var starting: (ticket: UUID, owner: [String: String], operation: String)?
    private var activeCamera: CaptureCamera?
    private var expiry: Task<Void, Never>?

    override func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(checkExpiry(_:)), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(checkExpiry(_:)), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        Task { @MainActor in self.sweepExpiredCapture() }
    }

    @objc private func checkExpiry(_ notification: Notification) {
        Task { @MainActor in self.sweepExpiredCapture() }
    }

    @MainActor private func sweepExpiredCapture() {
        guard let record = try? store.load() else { return }
        if record.expiresAtMs <= now { try? remove(record) }
        else { scheduleExpiry(of: record) }
    }

    @MainActor private func scheduleExpiry(of record: CaptureRecord) {
        expiry?.cancel()
        let delay = min(3_600_000, max(0, record.expiresAtMs - now))
        expiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(delay) * 1_000_000) } catch { return }
            self?.sweepExpiredCapture()
        }
    }

    private var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

    private func perform(_ call: CAPPluginCall, _ work: @escaping @MainActor (CaptureObject, CaptureAuthority) async throws -> CaptureObject) {
        Task { @MainActor in
            do {
                let authority = try CaptureAuthority(self.webView, configuredServer: self.bridge?.config.serverURL)
                guard let args = call.options as? CaptureObject else { throw CaptureFailure.invalid }
                var result = try await work(args, authority)
                try authority.checkPage()
                // Authorization involves network awaits. Recheck the private
                // generation and revision immediately before resolving the call.
                if let version = result.removeValue(forKey: "_captureVersion") as? (UUID, Int) {
                    guard let record = try self.store.load(), record.generation == version.0,
                          record.expiresAtMs > self.now, record.revision == version.1 else { throw CaptureFailure.changed }
                }
                call.resolve(result)
            } catch {
                let failure = error as? CaptureFailure ?? .unavailable
                call.reject("The camera operation could not be completed.", failure.code, nil, ["status": failure.status])
            }
        }
    }

    @MainActor private func remove(_ record: CaptureRecord) throws {
        guard let live = try store.load(), live.generation == record.generation else { return }
        try store.clear()
        expiry?.cancel()
        expiry = nil
        if let camera = activeCamera, camera.generation == record.generation {
            camera.cancel()
            activeCamera = nil
        }
    }

    @MainActor private func current(_ expected: CaptureRecord) throws -> CaptureRecord {
        guard let live = try store.load(), live.generation == expected.generation else { throw CaptureFailure.changed }
        guard live.expiresAtMs > now else {
            try remove(live)
            throw CaptureFailure(410, "CAPTURE_EXPIRED")
        }
        return live
    }

    @MainActor private func match(_ args: CaptureObject) throws -> CaptureRecord {
        let owner = try captureOwner(args["owner"], full: true), operation = try captureID(args["operationId"])
        guard let live = try store.load(), live.owner == owner, live.operationId == operation else { throw CaptureFailure.changed }
        return try current(live)
    }

    @MainActor private func authorize(_ record: CaptureRecord, _ authority: CaptureAuthority) async throws -> CaptureRecord {
        do {
            let versions = try await authority.versions(record.owner)
            guard versions == record.authorities else { throw CaptureFailure(409, "CAPTURE_AUTHORIZATION_CHANGED") }
            return try current(record)
        } catch let error as CaptureFailure {
            if ["CAPTURE_AUTHORIZATION_CHANGED", "CAPTURE_PERMISSION_REQUIRED", "CAPTURE_TARGET_UNAVAILABLE"].contains(error.code) {
                try remove(record)
            }
            throw error
        }
    }

    @objc func capture(_ call: CAPPluginCall) {
        perform(call) { args, authority in
            _ = try captureFields(args, ["owner", "operationId", "pageId"])
            let owner = try captureOwner(args["owner"], full: true)
            let operation = try captureID(args["operationId"]), page = try captureID(args["pageId"])
            if let existing = try self.store.load() {
                if existing.expiresAtMs > self.now {
                    guard existing.owner == owner, existing.operationId == operation else { throw CaptureFailure(409, "CAPTURE_PENDING") }
                    let live = try await self.authorize(existing, authority)
                    return try self.delivery(live.publicRecord(page: page), of: live)
                }
                try self.remove(existing)
            }
            guard self.starting == nil, self.activeCamera == nil else { throw CaptureFailure(409, "CAPTURE_PENDING") }
            let ticket = UUID()
            self.starting = (ticket, owner, operation)
            defer { if self.starting?.ticket == ticket { self.starting = nil } }
            let versions = try await authority.versions(owner)
            guard self.starting?.ticket == ticket else { throw CaptureFailure.changed }
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { throw CaptureFailure.unavailable }
            if AVCaptureDevice.authorizationStatus(for: .video) != .authorized {
                guard await AVCaptureDevice.requestAccess(for: .video) else { throw CaptureFailure(403, "CAPTURE_CAMERA_ACCESS_DENIED") }
                // The permission sheet may have suspended the application or allowed sign-out.
                guard self.starting?.ticket == ticket else { throw CaptureFailure.changed }
                guard try await authority.versions(owner) == versions else { throw CaptureFailure(409, "CAPTURE_AUTHORIZATION_CHANGED") }
            }
            guard self.starting?.ticket == ticket, try self.store.load() == nil else { throw CaptureFailure.changed }
            guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil, host.presentedViewController == nil
            else { throw CaptureFailure.unavailable }
            var record = CaptureRecord(generation: ticket, operationId: operation, owner: owner, pageId: page,
                                       authorities: versions, createdAtMs: self.now)
            try self.store.save(record)
            self.scheduleExpiry(of: record)
            let camera = CaptureCamera(generation: ticket)
            self.activeCamera = camera
            self.starting = nil
            do {
                let image = try await camera.present(on: host)
                // A late picker callback cannot revive a cleared operation.
                record = try self.current(record)
                record.photo = try Self.prepare(image)
                record.revision += 1
                try self.store.save(record)
            } catch {
                try self.remove(record)
                throw error
            }
            if self.activeCamera === camera { self.activeCamera = nil }
            let live = try await self.authorize(record, authority)
            return try self.delivery(live.publicRecord(page: page), of: live)
        }
    }

    @MainActor private static func prepare(_ image: UIImage) throws -> CapturePhoto {
        let original = image.size
        let longest = max(original.width, original.height)
        guard longest.isFinite, original.width >= 1, original.height >= 1 else { throw CaptureFailure(400, "CAPTURE_INVALID_IMAGE") }
        let scale = min(1, 720 / longest)
        let size = CGSize(width: max(1, (original.width * scale).rounded()), height: max(1, (original.height * scale).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        // Drawing the oriented UIImage into a new bitmap strips EXIF and GPS metadata.
        let rendered = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let jpeg = rendered.jpegData(compressionQuality: 0.82), !jpeg.isEmpty, jpeg.count <= 1_048_576
        else { throw CaptureFailure(400, "CAPTURE_INVALID_IMAGE") }
        return CapturePhoto(jpeg: jpeg, sha256: digest(jpeg), width: Int(size.width), height: Int(size.height))
    }

    private static func digest(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }

    private func delivery(_ result: CaptureObject, of record: CaptureRecord) -> CaptureObject {
        var output = result
        output["_captureVersion"] = (record.generation, record.revision)
        return output
    }

    @objc func getPending(_ call: CAPPluginCall) {
        perform(call) { args, authority in
            _ = try captureFields(args, ["identity", "pageId"])
            let identity = try captureOwner(args["identity"], full: false), page = try captureID(args["pageId"])
            // An empty capture journal needs no server session. Never return a
            // record or retire someone else's operation on that local check.
            guard let observed = try self.store.load() else { return ["pending": false] }
            try await authority.verifySession(identity)
            guard let record = try self.store.load() else { return ["pending": false] }
            guard record.generation == observed.generation else { throw CaptureFailure.changed }
            guard record.matches(identity) else { try self.remove(record); return ["pending": false] }
            let live = try await self.authorize(self.current(record), authority)
            return try self.delivery(["pending": true, "capture": live.publicRecord(page: page)], of: live)
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        perform(call) { args, authority in
            _ = try captureFields(args, ["owner", "operationId"])
            guard self.bridge?.config.loggingEnabled == false else { throw CaptureFailure.unavailable }
            let expected = try self.match(args)
            let record = try await self.authorize(expected, authority)
            guard record.revision == expected.revision else { throw CaptureFailure.conflict }
            guard let photo = record.photo else { throw CaptureFailure(409, "CAPTURE_NOT_READY") }
            guard photo.jpeg.count <= 1_048_576, Self.digest(photo.jpeg) == photo.sha256 else {
                try self.remove(record)
                throw CaptureFailure(410, "CAPTURE_FILE_MISSING")
            }
            var result = photo.descriptor
            result["operationId"] = record.operationId
            result["revision"] = record.revision
            result["base64"] = photo.jpeg.base64EncodedString()
            return self.delivery(result, of: record)
        }
    }

    @objc func checkpoint(_ call: CAPPluginCall) {
        perform(call) { args, authority in
            _ = try captureFields(args, ["owner", "operationId", "expectedRevision", "plan"])
            guard JSONSerialization.isValidJSONObject(args),
                  try JSONSerialization.data(withJSONObject: args).count <= 16_384 else { throw CaptureFailure.invalid }
            let revision = try captureNumber(args["expectedRevision"])
            let expected = try self.match(args)
            guard expected.photo != nil else { throw CaptureFailure(409, "CAPTURE_NOT_READY") }
            let plan = try expected.validatePlan(args["plan"])
            let bytes = try JSONSerialization.data(withJSONObject: plan, options: .sortedKeys)
            _ = try await self.authorize(expected, authority)
            var record = try self.current(expected)
            if record.revision == revision {
                try record.validateTransition(to: plan)
                record.planData = bytes
                record.revision += 1
                try self.store.save(record)
            } else if record.revision != revision + 1 || bytes != record.planData {
                throw CaptureFailure.conflict
            }
            return self.delivery(["operationId": record.operationId, "revision": record.revision], of: record)
        }
    }

    @objc func release(_ call: CAPPluginCall) {
        perform(call) { args, _ in
            _ = try captureFields(args, ["owner", "operationId", "reason"], ["receipt"])
            let owner = try captureOwner(args["owner"], full: true), operation = try captureID(args["operationId"])
            guard let reason = args["reason"] as? String, ["sent", "discard", "owner_changed"].contains(reason),
                  (reason == "sent") == (args["receipt"] != nil) else { throw CaptureFailure.invalid }
            if self.starting?.owner == owner && self.starting?.operation == operation && reason != "sent" { self.starting = nil }
            guard let record = try self.store.load() else { return ["operationId": operation, "cleared": true] }
            guard record.operationId == operation, record.owner == owner else { return ["operationId": operation, "cleared": false] }
            if reason == "sent" { try record.validateReceipt(args["receipt"]) }
            try self.remove(record)
            return ["operationId": operation, "cleared": true]
        }
    }

    @objc func reconcileOwner(_ call: CAPPluginCall) {
        perform(call) { args, authority in
            _ = try captureFields(args, ["identity"], ["expectedOwner", "expectedOperationId"])
            if args["identity"] is NSNull {
                guard args["expectedOwner"] != nil && args["expectedOperationId"] != nil else { return ["cleared": false] }
                let owner = try captureOwner(args["expectedOwner"], full: true), operation = try captureID(args["expectedOperationId"])
                if self.starting?.owner == owner && self.starting?.operation == operation { self.starting = nil }
                guard let record = try self.store.load(), record.owner == owner, record.operationId == operation else { return ["cleared": false] }
                try self.remove(record)
                return ["cleared": true]
            }
            guard args["expectedOwner"] == nil, args["expectedOperationId"] == nil else { throw CaptureFailure.invalid }
            let identity = try captureOwner(args["identity"], full: false)
            let before = try self.store.load(), ticket = self.starting?.ticket
            // A camera request can be in flight before the journal is written.
            guard before != nil || ticket != nil else { return ["cleared": false] }
            try await authority.verifySession(identity)
            if let start = self.starting, start.ticket == ticket,
               start.owner["accountId"] != identity["accountId"] || start.owner["sessionId"] != identity["sessionId"] { self.starting = nil }
            guard let record = try self.store.load(), record.generation == before?.generation, !record.matches(identity) else { return ["cleared": false] }
            try self.remove(record)
            return ["cleared": true]
        }
    }
}

@MainActor private final class CaptureCamera: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let generation: UUID
    private weak var picker: UIImagePickerController?
    private var awaitingImage: CheckedContinuation<UIImage, Error>?
    init(generation: UUID) { self.generation = generation }

    func present(on host: UIViewController) async throws -> UIImage {
        try await withCheckedThrowingContinuation { continuation in
            let camera = UIImagePickerController()
            camera.sourceType = .camera
            camera.cameraCaptureMode = .photo
            camera.modalPresentationStyle = .fullScreen
            camera.delegate = self
            picker = camera
            awaitingImage = continuation
            host.present(camera, animated: true)
        }
    }

    func cancel() { finish(.failure(CaptureFailure(499, "CAPTURE_CANCELLED"))) }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { cancel() }
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard let image = info[.originalImage] as? UIImage else { finish(.failure(CaptureFailure(400, "CAPTURE_INVALID_IMAGE"))); return }
        finish(.success(image))
    }

    private func finish(_ result: Result<UIImage, Error>) {
        guard let continuation = awaitingImage else { return }
        awaitingImage = nil
        picker?.delegate = nil
        picker?.dismiss(animated: true)
        continuation.resume(with: result)
    }
}
