import Foundation
import CoreFoundation

typealias CaptureObject = [String: Any]

struct CaptureFailure: Error {
    let status: Int
    let code: String
    init(_ status: Int, _ code: String) { self.status = status; self.code = code }
    static let invalid = CaptureFailure(400, "INVALID_ARGUMENT")
    static let changed = CaptureFailure(409, "CAPTURE_CHANGED")
    static let conflict = CaptureFailure(409, "CAPTURE_VERSION_CONFLICT")
    static let unavailable = CaptureFailure(503, "CAPTURE_UNAVAILABLE")
    static let storage = CaptureFailure(503, "CAPTURE_STORAGE_UNAVAILABLE")
    static let service = CaptureFailure(503, "CAPTURE_SERVICE_UNAVAILABLE")
}

func captureFields(_ raw: Any?, _ required: [String], _ optional: [String] = []) throws -> CaptureObject {
    guard let object = raw as? CaptureObject, Set(required).isSubset(of: object.keys),
          Set(object.keys).isSubset(of: required + optional) else { throw CaptureFailure.invalid }
    return object
}

func captureID(_ raw: Any?) throws -> String {
    guard let value = raw as? String, value.utf8.count == 36,
          value.range(of: "^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$",
                      options: .regularExpression) != nil else { throw CaptureFailure.invalid }
    return value.lowercased()
}

func captureNumber(_ raw: Any?, max: Int = 9_007_199_254_740_991) throws -> Int {
    guard let n = raw as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
          n.doubleValue.isFinite, n.doubleValue.rounded() == n.doubleValue,
          n.doubleValue >= 1, n.doubleValue <= Double(max) else { throw CaptureFailure.invalid }
    return n.intValue
}

func captureBool(_ raw: Any?) -> Bool? {
    guard let n = raw as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
}

func captureOwner(_ raw: Any?, full: Bool) throws -> [String: String] {
    let keys = full ? ["accountId", "sessionId", "personId", "conversationId"] : ["accountId", "sessionId"]
    return try captureFields(raw, keys).mapValues { try captureID($0) }
}

struct CapturePhoto: Codable {
    let jpeg: Data
    let sha256: String
    let width: Int
    let height: Int

    var metadata: CaptureObject { ["mimeType": "image/jpeg", "byteSize": jpeg.count, "sha256": sha256] }
    var descriptor: CaptureObject { metadata.merging(["width": width, "height": height]) { first, _ in first } }
}

struct CaptureRecord: Codable {
    let generation: UUID
    let operationId: String
    let owner: [String: String]
    let pageId: String
    let authorities: [String: Int]
    let createdAtMs: Int
    var expiresAtMs: Int { createdAtMs + 3_600_000 }
    var revision = 1
    var photo: CapturePhoto?
    var planData: Data?

    func plan() throws -> CaptureObject? {
        guard let bytes = planData else { return nil }
        guard let plan = try JSONSerialization.jsonObject(with: bytes) as? CaptureObject else { throw CaptureFailure.storage }
        return plan
    }

    func publicRecord(page: String) throws -> CaptureObject {
        var result: CaptureObject = ["operationId": operationId, "owner": owner, "pageId": pageId,
                                    "state": photo == nil ? "capturing" : "ready", "revision": revision,
                                    "createdAtMs": createdAtMs, "expiresAtMs": expiresAtMs, "restored": page != pageId]
        result["prepared"] = photo?.descriptor
        result["plan"] = try plan()
        return result
    }

    func matches(_ identity: [String: String]) -> Bool {
        owner["accountId"] == identity["accountId"] && owner["sessionId"] == identity["sessionId"]
    }

    func validatePlan(_ raw: Any?) throws -> CaptureObject {
        var plan = try captureFields(raw, ["photoIntent", "messageAttempted"], ["mediaIntent"])
        var intent = try captureFields(plan["photoIntent"], ["personId", "conversationId", "clientMessageId", "key", "metadata"], ["media"])
        guard let attempted = captureBool(plan["messageAttempted"]), let photo,
              try captureID(intent["personId"]) == owner["personId"], try captureID(intent["conversationId"]) == owner["conversationId"],
              try captureID(intent["clientMessageId"]) == operationId, try captureID(intent["key"]) == operationId else { throw CaptureFailure.invalid }
        let metadata = try captureFields(intent["metadata"], ["byteSize", "mimeType", "sha256"])
        guard try captureNumber(metadata["byteSize"]) == photo.jpeg.count, metadata["mimeType"] as? String == "image/jpeg",
              metadata["sha256"] as? String == photo.sha256 else { throw CaptureFailure.invalid }
        intent["personId"] = owner["personId"]
        intent["conversationId"] = owner["conversationId"]
        intent["clientMessageId"] = operationId
        intent["key"] = operationId
        var mediaId: String?
        if let rawMedia = intent["media"] {
            var media = try captureFields(rawMedia, ["id", "version", "mimeType", "byteSize", "width", "height"])
            mediaId = try captureID(media["id"])
            guard media["mimeType"] as? String == "image/webp" else { throw CaptureFailure.invalid }
            _ = try captureNumber(media["version"])
            _ = try captureNumber(media["byteSize"], max: 1_048_576)
            _ = try captureNumber(media["width"], max: 2048)
            _ = try captureNumber(media["height"], max: 2048)
            media["id"] = mediaId
            intent["media"] = media
        }
        var uploadId: String?
        if let rawUpload = plan["mediaIntent"] {
            var upload = try captureFields(rawUpload, ["allocateKey", "uploadKey", "completeKey"], ["mediaId", "uploadSlotId", "renewal"])
            for key in ["allocateKey", "uploadKey", "completeKey", "mediaId", "uploadSlotId"] where upload[key] != nil {
                upload[key] = try captureID(upload[key])
            }
            uploadId = upload["mediaId"] as? String
            guard uploadId != nil || (upload["uploadSlotId"] == nil && upload["renewal"] == nil) else { throw CaptureFailure.invalid }
            if let rawRenewal = upload["renewal"] {
                var renewal = try captureFields(rawRenewal, ["key", "version", "uploadKey", "completeKey"])
                _ = try captureNumber(renewal["version"])
                for key in ["key", "uploadKey", "completeKey"] { renewal[key] = try captureID(renewal[key]) }
                upload["renewal"] = renewal
            }
            plan["mediaIntent"] = upload
        }
        guard mediaId == nil || mediaId == uploadId, !attempted || mediaId != nil else { throw CaptureFailure.invalid }
        plan["photoIntent"] = intent
        return plan
    }

    func validateTransition(to next: CaptureObject) throws {
        let old = try plan()
        let attempted = captureBool(next["messageAttempted"]) == true
        guard let old else {
            if attempted { throw CaptureFailure.conflict }
            return
        }
        if captureBool(old["messageAttempted"]) == true && !attempted { throw CaptureFailure.conflict }
        let a = old["photoIntent"] as? CaptureObject, b = next["photoIntent"] as? CaptureObject
        if let media = a?["media"] as? NSDictionary, !media.isEqual(b?["media"]) { throw CaptureFailure.conflict }
        guard let x = old["mediaIntent"] as? CaptureObject else { return }
        guard let y = next["mediaIntent"] as? CaptureObject, x["allocateKey"] as? String == y["allocateKey"] as? String,
              x["mediaId"] == nil || x["mediaId"] as? String == y["mediaId"] as? String else { throw CaptureFailure.conflict }
        let renewal = x["renewal"] as? CaptureObject
        if x["uploadKey"] as? String != y["uploadKey"] as? String || x["completeKey"] as? String != y["completeKey"] as? String {
            guard let renewal, y["renewal"] == nil, y["uploadSlotId"] != nil,
                  renewal["uploadKey"] as? String == y["uploadKey"] as? String,
                  renewal["completeKey"] as? String == y["completeKey"] as? String else { throw CaptureFailure.conflict }
        } else {
            guard x["uploadSlotId"] == nil || x["uploadSlotId"] as? String == y["uploadSlotId"] as? String,
                  renewal == nil || (renewal as NSDictionary?)?.isEqual(y["renewal"]) == true else { throw CaptureFailure.conflict }
        }
    }

    func validateReceipt(_ raw: Any?) throws {
        let receipt = try captureFields(raw, ["messageId", "conversationId", "clientMessageId", "mediaId", "mediaVersion"])
        let saved = try plan()
        guard captureBool(saved?["messageAttempted"]) == true,
              let intent = saved?["photoIntent"] as? CaptureObject, let media = intent["media"] as? CaptureObject,
              try captureID(receipt["conversationId"]) == owner["conversationId"], try captureID(receipt["clientMessageId"]) == operationId,
              try captureID(receipt["mediaId"]) == media["id"] as? String,
              try captureNumber(receipt["mediaVersion"]) == captureNumber(media["version"]) else { throw CaptureFailure.invalid }
        _ = try captureID(receipt["messageId"])
    }
}

// One protected atomic record contains the JPEG and its journal. A relaunch
// observes either the old revision or the new one, never an orphaned image.
struct CaptureStore {
    private func missing(_ error: NSError) -> Bool {
        error.domain == NSCocoaErrorDomain && [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code)
    }

    private func location() throws -> URL {
        let manager = FileManager.default
        let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = support.appendingPathComponent("XijieChatCapture", isDirectory: true)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try directory.setResourceValues(resources)
        return directory.appendingPathComponent("pending-v1.plist")
    }

    func load() throws -> CaptureRecord? {
        do {
            let url = try location()
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            guard let size = attributes[.size] as? NSNumber, size.intValue <= 1_200_000 else { throw CaptureFailure.storage }
            return try PropertyListDecoder().decode(CaptureRecord.self, from: Data(contentsOf: url))
        } catch let error as NSError where missing(error) {
            return nil
        } catch { throw CaptureFailure.storage }
    }

    func save(_ record: CaptureRecord) throws {
        do {
            let encoder = PropertyListEncoder()
            encoder.outputFormat = .binary
            try encoder.encode(record).write(to: location(), options: [.atomic, .completeFileProtection])
        } catch { throw CaptureFailure.storage }
    }

    func clear() throws {
        do { try FileManager.default.removeItem(at: location()) }
        catch let error as NSError where missing(error) { return }
        catch { throw CaptureFailure.storage }
    }
}
