import CryptoKit
import Foundation
import Security

// Never persist the APNs token or the session credential. Registration
// always asks iOS for the current token after a cold launch.
struct ChatPushBinding: Codable, Equatable {
    let accountId: String
    let sessionId: String
    let sessionDigest: Data
    let expiresAt: Int
    let installationId: String
    let environment: String
    let bindingId: String
    let tokenDigest: Data
    var pending: String?
    var consumed: [String]?

    static func digest(_ text: String) -> Data { Data(SHA256.hash(data: Data(text.utf8))) }
    static func session(_ cookie: String, _ origin: URL) -> Data {
        digest("elynear.apns.session.v1\n" + origin.absoluteString + "\n" + cookie)
    }

    var live: Bool { expiresAt > Int(Date().timeIntervalSince1970 * 1000) }
    func owned(by owner: [String: String]) -> Bool {
        accountId == owner["accountId"] && sessionId == owner["sessionId"]
    }

    mutating func receive(_ info: [AnyHashable: Any]) -> Bool {
        guard live, info["bindingId"] as? String == bindingId,
              let delivery = try? captureID(info["deliveryId"]),
              pending != delivery, consumed?.contains(delivery) != true else { return false }
        pending = delivery
        return true
    }

    mutating func consume() -> [String: String] {
        guard live, let delivery = pending else { return [:] }
        consumed = Array(((consumed ?? []) + [delivery]).suffix(32))
        pending = nil
        return ["bindingId": bindingId, "deliveryId": delivery]
    }
}

@MainActor enum ChatPushJournal {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "xijie") + ".chat-push.v1",
         kSecAttrAccount as String: "registration", kSecAttrSynchronizable as String: false]
    }

    static func load() throws -> ChatPushBinding? {
        var query = query
        query[kSecReturnData as String] = true
        var raw: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &raw)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = raw as? Data else { throw CaptureFailure.storage }
        guard data.count < 4096, let state = try? JSONDecoder().decode(ChatPushBinding.self, from: data) else {
            try clear()
            throw CaptureFailure.invalid
        }
        return state
    }

    static func save(_ state: ChatPushBinding) throws {
        let changes = [kSecValueData as String: try JSONEncoder().encode(state) as Any,
                       kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(changes) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw CaptureFailure.storage }
    }

    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw CaptureFailure.storage }
    }
}
