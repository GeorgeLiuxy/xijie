import Foundation

/// Only immutable public artwork and media. No arbitrary file, HTML,
/// credentials, script or network fallback is available through this scheme.
struct BundledMedia {
    static let scheme = "elynear-art"
    let name: String
    let mime: String

    init?(_ url: URL) {
        let path = url.path(percentEncoded: true)
        guard url.absoluteString == Self.scheme + "://bundle" + path, path.utf8.count <= 180,
              path.range(of: #"^/(assets/[A-Za-z0-9_-]+\.(webp|jpg|png|mp3|mp4)|world-themes/builtin/[a-z0-9-]+\.webp|experience/courtyard-v2\.(jpg|mp4))$"#,
                         options: .regularExpression) != nil else { return nil }
        name = String(path.dropFirst())
        switch url.pathExtension {
        case "jpg": mime = "image/jpeg"
        case "png": mime = "image/png"
        case "webp": mime = "image/webp"
        case "mp3": mime = "audio/mpeg"
        case "mp4": mime = "video/mp4"
        default: return nil
        }
    }

    // WebKit can first probe just two bytes and later seek in the same file.
    static func bytes(_ range: String?, count: Int) -> Range<Int>? {
        guard count > 0 else { return nil }
        guard let range else { return 0..<count }
        guard range.hasPrefix("bytes="), range.utf8.count <= 60 else { return nil }
        let parts = range.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }) else { return nil }
        if parts[0].isEmpty {
            guard let last = Int(parts[1]), last > 0 else { return nil }
            return max(0, count-last)..<count
        }
        guard let start = Int(parts[0]), start < count else { return nil }
        if parts[1].isEmpty { return start..<count }
        guard let end = Int(parts[1]), end >= start else { return nil }
        return start..<(min(count-1,end)+1)
    }

    func read(_ root: URL, range: String?, head: Bool, origin: String) async throws -> (Int,[String:String],Data) {
        let file = root.appendingPathComponent(name)
        let details = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard details.isRegularFile == true, details.isSymbolicLink != true, let count = details.fileSize,
              (1...16_777_216).contains(count) else { throw URLError(.fileDoesNotExist) }
        var headers = ["Content-Type":mime, "Accept-Ranges":"bytes", "Access-Control-Allow-Origin":origin,
                       "X-Content-Type-Options":"nosniff", "Cache-Control":"no-store"]
        guard let slice = Self.bytes(range,count: count) else {
            headers["Content-Range"] = "bytes */\(count)"
            headers["Content-Length"] = "0"
            return (416,headers,Data())
        }
        if range != nil { headers["Content-Range"] = "bytes \(slice.lowerBound)-\(slice.upperBound-1)/\(count)" }
        headers["Content-Length"] = String(slice.count)
        let status = range == nil ? 200 : 206
        if head { return (status,headers,Data()) }
        try Task.checkCancellation()
        let stream = try FileHandle(forReadingFrom: file)
        defer { try? stream.close() }
        try stream.seek(toOffset: UInt64(slice.lowerBound))
        guard let data = try stream.read(upToCount: slice.count), data.count == slice.count
        else { throw URLError(.cannotDecodeContentData) }
        return (status,headers,data)
    }
}
