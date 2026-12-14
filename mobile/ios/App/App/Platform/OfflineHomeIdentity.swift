import Foundation

struct OfflineHomeIdentity: Equatable {
    static let byteLimit = 512 * 1024
    let accountId: String
    let sessionId: String
    let expiresAt: Int

    init(_ fields: CaptureObject) throws {
        accountId = try captureID(fields["accountId"])
        sessionId = try captureID(fields["sessionId"])
        expiresAt = try captureNumber(fields["expiresAt"])
        try checkExpiry()
    }

    init(snapshot: Data) throws {
        guard snapshot.count <= Self.byteLimit,
              let fields = try JSONSerialization.jsonObject(with: snapshot) as? CaptureObject
        else { throw CaptureFailure.invalid }
        try self.init(fields)
    }

    func checkExpiry() throws {
        guard expiresAt > Int(Date().timeIntervalSince1970 * 1000) else { throw CaptureFailure.changed }
    }
}
