import CryptoKit
import Foundation

@main
struct OfflineCacheTests {
    static func denied(_ label: String, _ run: () async throws -> Void) async {
        do {
            try await run()
            fatalError("Unexpected cache access in \(label)")
        } catch is CaptureFailure { }
        catch { fatalError("Unexpected error in \(label)") }
    }

    static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let now = Int(Date().timeIntervalSince1970 * 1000)
        func id() -> String { UUID().uuidString.lowercased() }
        let account = id(), session = id(), person = id(), photo = "photo-v1:" + id() + ":thumb"
        let fields = ["accountId": account, "sessionId": session]
        let identity = try OfflineHomeIdentity(["accountId": account, "sessionId": session, "expiresAt": now + 360000])
        let homeKey = SymmetricKey(size: .bits256)
        let owner = OfflineCacheSession(identity, homeKey: homeKey)
        let fresh = ContinuousClock.now.advanced(by: .seconds(120))
        let store = OfflineCacheStore(root: root)
        try await store.adopt(owner)

        func request(_ action: OfflineCacheRequest.Action, _ key: String = person,
                     _ extra: [String: String] = [:]) throws -> OfflineCacheRequest {
            var args = fields
            if action != .clear {
                args["kind"] = key.hasPrefix("photo-v1:") ? "image" : "thread"
                args["key"] = key
            }
            return try OfflineCacheRequest(action, args.merging(extra) { _, b in b })
        }
        func record(_ id: String, _ text: String) throws -> String {
            let thread: CaptureObject = ["version": 1, "accountId": account, "sessionId": session,
                "personId": id, "conversationId": UUID().uuidString.lowercased(), "savedAt": now,
                "lines": [["text": text, "at": now, "id": UUID().uuidString.lowercased(), "self": false]]]
            return String(decoding: try JSONSerialization.data(withJSONObject: thread), as: UTF8.self)
        }
        let read = try request(.read), secret = "Only this signed-in reader", value = try record(person, secret)
        let token = try await store.execute(read, owner: owner, lease: nil)["token"]!
        let write = try request(.write, person, ["token": token, "value": value])
        await denied("cold write") { _ = try await store.execute(write, owner: owner, lease: nil) }
        await denied("stale lease") { _ = try await store.execute(write, owner: owner, lease: .now) }
        _ = try await store.execute(write, owner: owner, lease: fresh, now: now)
        await denied("write replay") { _ = try await store.execute(write, owner: owner, lease: fresh) }
        for name in ["accountId", "sessionId"] {
            await denied(name) { _ = try await store.execute(request(.read, person, [name: id()]), owner: owner, lease: fresh) }
        }
        await denied("unexpected field") { _ = try request(.read, person, ["url": "not allowed"]) }
        await denied("oversized") { _ = try request(.write, person, ["token": token, "value": String(repeating: "界", count: 180000)]) }
        let dir = root.appendingPathComponent(owner.slot("owner") + "/thread")
        let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        let bytes = try Data(contentsOf: files[0])
        for hidden in [secret, person, account, session] {
            precondition(bytes.range(of: Data(hidden.utf8)) == nil && !files[0].path.contains(hidden))
        }
        let cold = OfflineCacheStore(root: root)
        try await cold.adopt(owner)
        let opened = try await cold.execute(read, owner: owner, lease: nil)
        precondition(opened["value"] == value)
        let image = try request(.read, photo)
        await denied("cold photo") { _ = try await cold.execute(image, owner: owner, lease: nil) }
        let imageToken = try await cold.execute(image, owner: owner, lease: fresh)["token"]!
        let picture = Data(repeating: 7, count: 273).base64EncodedString()
        let savePhoto = try request(.write, photo, ["token": imageToken, "value": picture])
        _ = try await cold.execute(savePhoto, owner: owner, lease: fresh, now: now)
        let loaded = try await cold.execute(image, owner: owner, lease: fresh)
        precondition(loaded["value"] == picture)
        _ = try await cold.execute(request(.clear, person, ["kind": "image"]), owner: owner, lease: nil)
        let gone = try await cold.execute(image, owner: owner, lease: fresh)
        precondition(gone["value"] == nil)
        await denied("cleared photo") {
            _ = try await cold.execute(request(.write, photo, ["token": loaded["token"]!, "value": picture]), owner: owner, lease: fresh)
        }
        let draft = try request(.read, person, ["kind": "draft"])
        await denied("offline draft") { _ = try await cold.execute(draft, owner: owner, lease: nil) }
        let first = try await cold.execute(draft, owner: owner, lease: fresh)["token"]!
        let draftData = try JSONSerialization.data(withJSONObject:
            ["accountId": account, "sessionId": session, "personId": person, "text": secret])
        let text = String(decoding: draftData, as: UTF8.self)
        let draftWrite = try request(.write, person, ["kind":"draft", "value":text, "token":first])
        await denied("other person draft") {
            _ = try await cold.execute(request(.write, person, ["kind":"draft",
                "value":text.replacingOccurrences(of: person, with: id()), "token":first]), owner: owner, lease: fresh)
        }
        await denied("message submitted as draft") {
            _ = try await cold.execute(request(.write, person, ["kind":"draft",
                "value":value, "token":first]), owner: owner, lease: fresh)
        }
        _ = try await cold.execute(draftWrite, owner: owner, lease: fresh, now: now)
        let draftDir = root.appendingPathComponent(owner.slot("owner") + "/draft")
        let saved = try FileManager.default.contentsOfDirectory(at: draftDir, includingPropertiesForKeys: nil)
        let sealed = try Data(contentsOf: saved[0])
        precondition(sealed.range(of: Data(secret.utf8)) == nil && !saved[0].path.contains(person))
        let back = try await cold.execute(draft, owner: owner, lease: fresh, now: now+86_399_999)
        precondition(back["value"] == text)
        let old = try await cold.execute(draft, owner: owner, lease: fresh, now: now+86_400_000)
        precondition(old["value"] == nil)
        _ = try await cold.execute(request(.clear, person, ["kind":"draft"]), owner: owner, lease: nil)
        await denied("cleared draft") {
            _ = try await cold.execute(request(.write, person, ["kind":"draft", "value":text,
                "token":old["token"]!]), owner: owner, lease: fresh)
        }
        let stillHere = try await cold.execute(read, owner: owner, lease: nil)
        precondition(stillHere["value"] == value)
        var damaged = bytes
        damaged[7] ^= 1
        try damaged.write(to: files[0])
        let invalid = try await cold.execute(read, owner: owner, lease: nil, now: now + 10)
        precondition(invalid["value"] == nil)
        try bytes.write(to: files[0])
        let expired = try await cold.execute(read, owner: owner, lease: nil, now: now + 14 * 86_400_000)
        precondition(expired["value"] == nil)
        _ = try await cold.execute(request(.remove), owner: owner, lease: nil)
        await denied("delayed write after removal") {
            _ = try await cold.execute(request(.write, person, ["token": expired["token"]!, "value": value]), owner: owner, lease: fresh)
        }
        for _ in 0..<66 {
            let key = id()
            let next = try await cold.execute(request(.read, key), owner: owner, lease: nil)
            _ = try await cold.execute(request(.write, key, ["token": next["token"]!, "value": record(key, secret)]),
                                       owner: owner, lease: fresh)
        }
        let remaining = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        precondition(remaining.count == 64)
        let changed = OfflineCacheSession(identity, homeKey: SymmetricKey(size: .bits256))
        try await cold.adopt(changed)
        precondition(!FileManager.default.fileExists(atPath: dir.path))
        await denied("cookie rotation") { _ = try await cold.execute(read, owner: owner, lease: fresh) }
        try await cold.erase()
        await denied("logout") { _ = try await cold.execute(read, owner: changed, lease: fresh) }
        precondition(!FileManager.default.fileExists(atPath: root.path))
        print("PASS encrypted threads, image lease, eviction, expiry, revision barriers, cookie change and logout")
    }
}
