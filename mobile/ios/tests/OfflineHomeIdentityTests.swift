import Foundation

@main
struct OfflineHomeIdentityTests {
    static func main() throws {
        let fields: CaptureObject = [
            "accountId": UUID().uuidString.lowercased(), "sessionId": UUID().uuidString.lowercased(),
            "expiresAt": Int(Date().timeIntervalSince1970 * 1000) + 60_000, "rows": []
        ]
        let owner = try OfflineHomeIdentity(fields)
        let bytes = try JSONSerialization.data(withJSONObject: fields)
        let limit = bytes + Data(repeating: 32, count: 512 * 1024 - bytes.count)
        let decoded = try OfflineHomeIdentity(snapshot: limit)
        precondition(decoded == owner)
        precondition((try? OfflineHomeIdentity(snapshot: limit + Data([32]))) == nil)
        precondition((try? OfflineHomeIdentity(snapshot: Data("{}".utf8))) == nil)

        for key in ["accountId", "sessionId", "expiresAt"] {
            var changed = fields
            changed[key] = key == "expiresAt" ? owner.expiresAt + 1 : UUID().uuidString
            let different = try OfflineHomeIdentity(changed)
            precondition(different != owner)
            changed[key] = "invalid"
            precondition((try? OfflineHomeIdentity(changed)) == nil)
        }
        for invalid in [true, 0, 1, 9_007_199_254_740_992, Double(owner.expiresAt) + 0.5] as [Any] {
            var changed = fields
            changed["expiresAt"] = invalid
            precondition((try? OfflineHomeIdentity(changed)) == nil)
        }
        print("Offline home identity, expiry and size checks passed")
    }
}
