import CryptoKit
import Foundation

// A scope is minted only from a verified login or a decrypted home snapshot.
// Knowing an account ID, or a filename, is insufficient to open an entry.
struct OfflineCacheSession: Equatable {
    let identity: OfflineHomeIdentity
    let key: SymmetricKey

    init(_ identity: OfflineHomeIdentity, homeKey: SymmetricKey) {
        self.identity = identity
        let context = "elynear.private-cache.v1\n\(identity.accountId)\n\(identity.sessionId)\n\(identity.expiresAt)"
        key = HKDF<SHA256>.deriveKey(inputKeyMaterial: homeKey, info: Data(context.utf8), outputByteCount: 32)
    }

    func slot(_ name: String) -> String {
        HMAC<SHA256>.authenticationCode(for: Data(name.utf8), using: key)
            .map { String(format: "%02x", $0) }.joined()
    }

    func check(_ request: OfflineCacheRequest, live: Bool) throws {
        try identity.checkExpiry()
        guard request.account == identity.accountId, request.session == identity.sessionId,
              !request.requiresLease || live else { throw CaptureFailure.changed }
    }
}

struct OfflineCacheRequest {
    enum Action { case read, write, remove, clear }
    enum Kind: String, CaseIterable {
        case thread, image, draft
        var limit: Int {
            switch self { case .thread: 524_288; case .image: 1_048_576; case .draft: 32_768 }
        }
        var count: Int {
            switch self { case .thread: 64; case .image: 256; case .draft: 32 }
        }
        var budget: Int {
            let mib = 1_048_576
            switch self { case .thread: return 12 * mib; case .image: return 48 * mib; case .draft: return mib }
        }
        var lifetime: Int {
            let day = 86_400_000
            switch self { case .thread: return 14 * day; case .image: return 2 * day; case .draft: return day }
        }
        var prefix: String {
            switch self { case .thread: "c-"; case .image: "i-"; case .draft: "d-" }
        }
    }

    let account: String
    let session: String
    let action: Action
    let kind: Kind?
    let key: String
    let token: String?
    let value: String?
    var requiresLease: Bool { action == .write || (action == .read && kind != .thread) }
    var thumbnail: Bool { kind == .image && key.hasSuffix(":thumb") }

    init(_ action: Action, _ raw: Any?) throws {
        var fields = ["accountId", "sessionId"]
        if action != .clear { fields += ["kind", "key"] }
        if action == .write { fields += ["value", "token"] }
        let args = try captureFields(raw, fields, action == .clear ? ["kind"] : [])
        self.action = action
        account = try captureID(args["accountId"])
        session = try captureID(args["sessionId"])
        kind = (args["kind"] as? String).flatMap(Kind.init(rawValue:))
        if kind == nil, action != .clear || args["kind"] != nil { throw CaptureFailure.invalid }
        key = args["key"] as? String ?? ""
        if action != .clear {
            if kind != .image {
                _ = try captureID(key)
            } else {
                let parts = key.split(separator: ":", omittingEmptySubsequences: false)
                guard parts.count == 3, parts[0] == "photo-v1", ["thumb", "full"].contains(String(parts[2])),
                      !parts[1].isEmpty, key.utf8.count <= 1024,
                      !key.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
                else { throw CaptureFailure.invalid }
            }
        }
        token = args["token"] as? String
        value = args["value"] as? String
        if action == .write {
            guard let token, UUID(uuidString: token) != nil, let kind, let value, !value.isEmpty,
                  value.utf8.count <= (kind != .image ? kind.limit : 4 * ((kind.limit + 2) / 3))
            else { throw CaptureFailure.invalid }
        }
    }

    func payload(_ kind: Kind) throws -> Data {
        guard let value else { throw CaptureFailure.invalid }
        if kind == .image {
            guard let data = Data(base64Encoded: value), !data.isEmpty, data.count <= kind.limit,
                  data.base64EncodedString() == value else { throw CaptureFailure.invalid }
            return data
        }
        let data = Data(value.utf8)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? CaptureObject,
              try captureID(obj["accountId"]) == account, try captureID(obj["sessionId"]) == session,
              obj["personId"] as? String == key else { throw CaptureFailure.invalid }
        if kind == .draft {
            guard obj.count == 4, let text = obj["text"] as? String,
                  !text.isEmpty, text.utf16.count <= 8192 else { throw CaptureFailure.invalid }
        } else {
            guard let lines = obj["lines"] as? [CaptureObject], (1...150).contains(lines.count)
            else { throw CaptureFailure.invalid }
        }
        return data
    }
}

// Disk I/O is serialized outside the UI actor. A revision is
// handed out by read and consumed by write. Eviction or deletion cancels it.
actor OfflineCacheStore {
    typealias Kind = OfflineCacheRequest.Kind
    private let root: URL
    private let manager = FileManager.default
    private var revisions = [String: String]()
    private var current: OfflineCacheSession?
    private var lastSweep = [Kind: Int]()

    init(root: URL) { self.root = root }

    func erase() throws {
        current = nil
        revisions.removeAll()
        lastSweep.removeAll()
        if manager.fileExists(atPath: root.path) { try manager.removeItem(at: root) }
    }

    func adopt(_ owner: OfflineCacheSession) throws {
        guard current != owner else { return }
        current = nil
        revisions.removeAll()
        lastSweep.removeAll()
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        let name = owner.slot("owner")
        for item in try manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) where item.lastPathComponent != name {
            try manager.removeItem(at: item)
        }
        current = owner
    }

    private func revision(_ slot: String) -> String {
        if let token = revisions[slot] { return token }
        if revisions.count >= 512, let old = revisions.keys.first { revisions.removeValue(forKey: old) }
        let token = UUID().uuidString
        revisions[slot] = token
        return token
    }

    private func remove(_ file: URL) throws {
        revisions.removeValue(forKey: file.lastPathComponent)
        if manager.fileExists(atPath: file.path) { try manager.removeItem(at: file) }
    }

    private func timestamp(_ bytes: Data, kind: Kind, now: Int) throws -> Int {
        guard bytes.count >= 8 else { throw CaptureFailure.invalid }
        let written = bytes.prefix(8).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        guard let stamp = Int(exactly: written), stamp > 0, stamp <= now, now - stamp < kind.lifetime
        else { throw CaptureFailure.changed }
        return stamp
    }

    // Modification date affects eviction priority only. Lifetimes are checked
    // against the timestamp authenticated with each sealed record.
    private func prune(_ dir: URL, _ kind: Kind, now: Int) throws {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey]
        var rows = [(file: URL, thumb: Bool, used: Date, size: Int)]()
        for file in try manager.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys)) {
            let meta = try file.resourceValues(forKeys: keys)
            guard meta.isRegularFile == true, meta.isSymbolicLink != true, let size = meta.fileSize,
                  size > 36, size <= kind.limit + 36 else { try remove(file); continue }
            rows.append((file, file.lastPathComponent.hasPrefix("t-"), meta.contentModificationDate ?? .distantPast, size))
        }
        rows.sort { a, b in a.thumb == b.thumb ? a.used > b.used : a.thumb }
        var remaining = kind.budget, count = kind.count, thumbnails = 128, thumbBytes = 8 * 1_048_576
        let sweep = now - (lastSweep[kind] ?? 0) >= 3_600_000 || rows.count > count
        for row in rows {
            if sweep {
                let header: Data? = try? {
                    let handle = try FileHandle(forReadingFrom: row.file)
                    defer { try? handle.close() }
                    return try handle.read(upToCount: 8)
                }()
                guard let header, (try? timestamp(header, kind: kind, now: now)) != nil
                else { try remove(row.file); continue }
            }
            if count == 0 || remaining < row.size || (row.thumb && (thumbnails == 0 || thumbBytes < row.size)) {
                try remove(row.file)
            } else {
                remaining -= row.size
                count -= 1
                if row.thumb { thumbnails -= 1; thumbBytes -= row.size }
            }
        }
        if sweep { lastSweep[kind] = now }
    }

    func execute(_ request: OfflineCacheRequest, owner: OfflineCacheSession, lease: ContinuousClock.Instant?,
                 now: Int = Int(Date().timeIntervalSince1970 * 1000)) throws -> [String: String] {
        guard current == owner else { throw CaptureFailure.changed }
        try owner.check(request, live: lease.map { ContinuousClock.now < $0 } ?? false)
        let namespace = root.appendingPathComponent(owner.slot("owner"), isDirectory: true)
        if request.action == .clear {
            for kind in Kind.allCases where request.kind == nil || request.kind == kind {
                revisions = revisions.filter { !$0.key.hasPrefix(kind.prefix) &&
                    !(kind == .image && $0.key.hasPrefix("t-")) }
                let dir = namespace.appendingPathComponent(kind.rawValue)
                if manager.fileExists(atPath: dir.path) { try manager.removeItem(at: dir) }
            }
            return [:]
        }
        guard let kind = request.kind else { throw CaptureFailure.invalid }
        let dir = namespace.appendingPathComponent(kind.rawValue, isDirectory: true)
        let prefix = request.thumbnail ? "t-" : kind.prefix
        let slot = prefix + owner.slot(kind.rawValue + "\n" + request.key)
        let file = dir.appendingPathComponent(slot)
        let associated = Data(slot.utf8)
        switch request.action {
        case .clear: throw CaptureFailure.invalid
        case .remove:
            try remove(file)
            return [:]
        case .read:
            var result = [String: String]()
            if manager.fileExists(atPath: file.path) {
                do {
                    let attrs = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
                    guard attrs.isRegularFile == true, attrs.isSymbolicLink != true,
                          let size = attrs.fileSize, size > 36, size <= kind.limit + 36 else { throw CaptureFailure.invalid }
                    let bytes = try Data(contentsOf: file)
                    _ = try timestamp(bytes, kind: kind, now: now)
                    let data = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes.dropFirst(8)), using: owner.key,
                                                authenticating: associated + bytes.prefix(8))
                    result["value"] = kind == .image ? data.base64EncodedString() : String(data: data, encoding: .utf8)
                    try? manager.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
                } catch {
                    try remove(file)
                }
            }
            result["token"] = revision(slot)
            return result
        case .write:
            guard let expected = revisions[slot], expected == request.token else { throw CaptureFailure.conflict }
            let data = try request.payload(kind)
            let header = withUnsafeBytes(of: UInt64(now).bigEndian) { Data($0) }
            guard let sealed = try AES.GCM.seal(data, using: owner.key, authenticating: associated + header).combined
            else { throw CaptureFailure.storage }
            try manager.createDirectory(at: dir, withIntermediateDirectories: true)
            try (header + sealed).write(to: file, options: [.atomic, .completeFileProtection])
            revisions.removeValue(forKey: slot)
            do { try prune(dir, kind, now: now) }
            catch { try? remove(file); throw error }
            return ["token": revision(slot)]
        }
    }
}
