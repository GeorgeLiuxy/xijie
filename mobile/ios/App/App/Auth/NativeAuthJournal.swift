import CryptoKit
import Foundation
import Security

enum NativeAuthError: Error {
    case invalid, scopeChanged, restart, unavailable, wechatUnavailable

    var code: String {
        switch self {
        case .invalid: return "INVALID_ARGUMENT"
        case .scopeChanged: return "IDENTITY_SCOPE_CHANGED"
        case .restart: return "AUTH_RESTART_REQUIRED"
        case .unavailable: return "AUTH_SERVICE_UNAVAILABLE"
        case .wechatUnavailable: return "AUTH_WECHAT_NOT_CONFIGURED"
        }
    }

    var status: Int {
        switch self {
        case .invalid: return 400
        case .scopeChanged, .restart: return 409
        case .unavailable, .wechatUnavailable: return 503
        }
    }
}

struct NativeAuthRecord: Codable {
    enum Stage: String, Codable {
        case prepared, waiting = "waiting_provider", verified, failed
    }

    let origin: String
    let provider: String
    let purpose: String
    let expectedSessionId: String?
    let previousAccountId: String?
    let verifier: String
    let launchProof: String
    let startKey: String
    let redeemKey: String
    var expiresAt: Double
    var attemptId: String?
    var stage: Stage = .prepared
    var ticket: String?
    var failureCode: String?
    // ASWebAuthenticationSession ends with this process. Older system
    // browsers can still deliver Universal Links across launches.
    var browserProcess: String?
    static let process = UUID().uuidString

    mutating func recoverBrowser() -> Bool {
        guard stage == .waiting, let browserProcess, browserProcess != Self.process else { return false }
        stage = .failed
        failureCode = "AUTH_CANCELLED"
        return true
    }

    static let lifetime: Double = 300_000
    static var now: Double { Date().timeIntervalSince1970 * 1000 }

    init(origin: String, provider: String, purpose: String, expectedSessionId: String?, previousAccountId: String?) throws {
        self.origin = origin
        self.provider = provider
        self.purpose = purpose
        self.expectedSessionId = expectedSessionId
        self.previousAccountId = previousAccountId
        verifier = try Self.proof()
        launchProof = try Self.proof()
        startKey = UUID().uuidString.lowercased()
        redeemKey = UUID().uuidString.lowercased()
        expiresAt = (Self.now + Self.lifetime).rounded(.down)
    }

    private static func proof() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = bytes.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        guard status == errSecSuccess else { throw NativeAuthError.unavailable }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    var publicState: [String: Any] {
        let hash = SHA256.hash(data: Data(verifier.utf8)).map { String(format: "%02x", $0) }.joined()
        var result: [String: Any] = [
            "pending": true, "provider": provider, "purpose": purpose, "transport": "browser",
            "launchProof": launchProof, "verifierChallenge": hash, "startKey": startKey,
            "redeemKey": redeemKey, "stage": stage.rawValue, "expiresAt": expiresAt
        ]
        if let expectedSessionId { result["expectedSessionId"] = expectedSessionId }
        if let previousAccountId { result["previousAccountId"] = previousAccountId }
        if let attemptId { result["attemptId"] = attemptId }
        if stage == .failed {
            result["failed"] = true
            result["failureCode"] = failureCode
        }
        if stage == .verified, let ticket {
            result["ticket"] = ticket
            result["verifier"] = verifier
        }
        return result
    }
}

// All accesses, including cold-start URL delivery, are serialized on the main queue.
@MainActor enum NativeAuthJournal {
    // The foreground polls for browser returns. Only this process writes this item.
    private static var knownEmpty = false

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "xijie") + ".native-auth.v1",
         kSecAttrAccount as String: "pending",
         kSecAttrSynchronizable as String: false]
    }

    static func load(origin: String) throws -> NativeAuthRecord? {
        if knownEmpty { return nil }
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound {
            knownEmpty = true
            return nil
        }
        guard status == errSecSuccess, let data = result as? Data else { throw NativeAuthError.unavailable }
        guard data.count <= 16_384, let record = try? JSONDecoder().decode(NativeAuthRecord.self, from: data) else {
            try clear()
            throw NativeAuthError.restart
        }
        guard record.expiresAt > NativeAuthRecord.now, record.origin == origin else {
            try clear()
            return nil
        }
        return record
    }

    static func pendingForUI(origin: String) throws -> NativeAuthRecord? {
        guard var record = try load(origin: origin) else { return nil }
        if record.recoverBrowser() { try save(record) }
        return record
    }

    static func save(_ record: NativeAuthRecord) throws {
        let data = try JSONEncoder().encode(record)
        let changes: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(changes) { _, new in new }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw NativeAuthError.unavailable }
        knownEmpty = false
    }

    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw NativeAuthError.unavailable }
        knownEmpty = true
    }
}
