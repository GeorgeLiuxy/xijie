import Foundation

// Only the configured HTTPS origin may launch a browser or deliver a handoff.
struct NativeAuthOrigin {
    static let callbackPath = "/native-auth/complete"
    let host: String
    let port: Int
    let value: String

    init?(_ raw: String) {
        guard let parts = URLComponents(string: raw), parts.scheme == "https",
              let domain = parts.host?.lowercased(), !domain.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.percentEncodedPath) else { return nil }
        host = domain
        port = parts.port ?? 443
        guard (1...65535).contains(port) else { return nil }
        value = "https://" + domain + (port == 443 ? "" : ":\(port)")
    }

    func matches(_ parts: URLComponents) -> Bool {
        parts.scheme == "https" && parts.host?.lowercased() == host && (parts.port ?? 443) == port
            && parts.user == nil && parts.password == nil
    }

    func launchURL(_ raw: String, attemptId: String, proof: String) throws -> URL {
        guard let parts = URLComponents(string: raw), matches(parts), parts.fragment == nil,
              parts.percentEncodedPath == "/v1/auth/native-launch/" + attemptId,
              parts.percentEncodedQuery == "proof=" + proof, let url = parts.url else {
            throw NativeAuthError.invalid
        }
        return url
    }

    func isCallback(_ parts: URLComponents) -> Bool {
        matches(parts) && parts.percentEncodedPath == Self.callbackPath
    }

    // A link delivered by iOS may belong to an older attempt. Never change
    // the current attempt until the origin, action and the full receipt match.
    func applying(_ url: URL, to pending: NativeAuthRecord, startKey: String? = nil) -> NativeAuthRecord? {
        var record = pending
        guard pending.origin == value, pending.expiresAt > NativeAuthRecord.now,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              isCallback(parts), parts.fragment == nil, let fields = parts.queryItems, fields.count == 2,
              let id = fields.first(where: { $0.name == "attemptId" })?.value,
              record.stage == .waiting,
              record.attemptId == id, startKey == nil || startKey == record.startKey else { return nil }
        if let ticket = fields.first(where: { $0.name == "ticket" })?.value,
           ticket.utf8.count == 43, ticket.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil {
            record.ticket = ticket
            record.stage = .verified
        } else if fields.contains(URLQueryItem(name: "status", value: "failed")) {
            record.failureCode = "AUTH_DENIED"
            record.stage = .failed
        } else {
            return nil
        }
        return record
    }

    @MainActor @discardableResult
    func receive(_ url: URL, startKey: String? = nil) throws -> Bool {
        guard let pending = try NativeAuthJournal.load(origin: value),
              let updated = applying(url, to: pending, startKey: startKey) else { return false }
        try NativeAuthJournal.save(updated)
        return true
    }
}
