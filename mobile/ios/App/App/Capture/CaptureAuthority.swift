import Foundation
import WebKit

private final class CaptureRedirectPolicy: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

@MainActor
struct CaptureAuthority {
    let webView: WKWebView
    let origin: URL

    init(_ webView: WKWebView?, configuredServer: URL?) throws {
        guard let webView, let raw = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String,
              let base = URLComponents(string: raw), base.scheme == "https", base.host?.isEmpty == false,
              base.user == nil, base.password == nil, base.query == nil, base.fragment == nil,
              base.path.isEmpty || base.path == "/", let url = base.url,
              let configuredServer, configuredServer.scheme == base.scheme, configuredServer.host?.lowercased() == base.host?.lowercased(),
              (configuredServer.port ?? 443) == (base.port ?? 443) else { throw CaptureFailure.unavailable }
        self.webView = webView
        self.origin = url
        try checkPage()
    }

    func checkPage() throws {
        guard let page = webView.url, page.scheme?.lowercased() == "https", page.user == nil, page.password == nil,
              page.host?.lowercased() == origin.host?.lowercased(), (page.port ?? 443) == (origin.port ?? 443)
        else { throw CaptureFailure(401, "UNAUTHENTICATED") }
    }

    func cookie() async throws -> String {
        try checkPage()
        let cookies: [HTTPCookie] = await withCheckedContinuation { continuation in
            webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { continuation.resume(returning: $0) }
        }
        try checkPage()
        let matches = cookies.filter {
            $0.name == "__Host-xijie_session" && $0.domain.lowercased() == origin.host?.lowercased() &&
            $0.path == "/" && $0.isSecure && $0.isHTTPOnly && ($0.expiresDate ?? .distantFuture) > Date()
        }
        guard matches.count == 1, let session = matches.first,
              session.value.utf8.count == 43, session.value.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
        else { throw CaptureFailure(401, "UNAUTHENTICATED") }
        return session.name + "=" + session.value
    }

    private func get(_ path: String, owner: [String: String], cookie: String) async throws -> CaptureObject {
        try await request(path, owner: owner, cookie: cookie, post: nil)
    }

    enum StoreAction {
        case products
        case intent(amount: Int)
        case purchase(jws: String)
        case refund(order: String)
    }

    func store(_ action: StoreAction, owner: [String: String], cookie: String) async throws -> CaptureObject {
        let path: String
        let body: CaptureObject?
        switch action {
        case .products: path = "products"; body = nil
        case .intent(let cents):
            path = "intents"
            body = ["productId": "postage_40", "currency": "SGD", "amount": cents]
        case .purchase(let jws):
            guard jws.utf8.count <= 28000 else { throw CaptureFailure.invalid }
            path = "purchases"
            body = ["signedTransaction": jws]
        case .refund(let order):
            path = "orders/" + (try captureID(order)) + "/refund-target"
            body = [:]
        }
        guard try await self.cookie() == cookie else { throw CaptureFailure.changed }
        let object = try await request("/v1/app-store/" + path, owner: owner, cookie: cookie, post: body)
        guard try await self.cookie() == cookie else { throw CaptureFailure.changed }
        if case .products = action {
            let offers = object["data"] as? [CaptureObject] ?? []
            return offers.count == 1 ? offers[0] : [:]
        }
        guard let data = object["data"] as? CaptureObject else { throw CaptureFailure.service }
        return data
    }

    private func request(_ path: String, owner: [String: String], cookie: String, post: CaptureObject?) async throws -> CaptureObject {
        // All callers construct fixed first-party paths. No URLs or cookie values come from JavaScript.
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL else { throw CaptureFailure.service }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        var originHeader = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        originHeader?.path = ""
        request.setValue(originHeader?.string, forHTTPHeaderField: "Origin")
        request.setValue(owner["sessionId"], forHTTPHeaderField: "X-Xijie-Expected-Session")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let post {
            request.httpMethod = "POST"
            request.httpBody = try JSONSerialization.data(withJSONObject: post)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 30
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: CaptureRedirectPolicy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (stream, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse else { throw CaptureFailure.service }
            if http.statusCode == 401 { throw CaptureFailure(401, "UNAUTHENTICATED") }
            if http.statusCode == 404 && path == "/v1/app-store/products" { return ["data": []] }
            if http.statusCode == 404 && path.hasPrefix("/v1/conversations/") { throw CaptureFailure(404, "CAPTURE_TARGET_UNAVAILABLE") }
            let success = http.statusCode == 200 || (post != nil && http.statusCode == 201)
            guard success || (path.hasPrefix("/v1/app-store/") && http.statusCode == 409),
                  http.mimeType?.lowercased() == "application/json",
                  http.expectedContentLength <= 65536 else { throw CaptureFailure.service }
            var data = Data()
            for try await byte in stream {
                guard data.count < 65536 else { throw CaptureFailure.service }
                data.append(byte)
            }
            guard let object = try JSONSerialization.jsonObject(with: data) as? CaptureObject else { throw CaptureFailure.service }
            if !success {
                if let failure = object["error"] as? CaptureObject, let code = failure["code"] as? String,
                   ["APP_STORE_ACCOUNT_CHANGED", "APP_STORE_PRICE_CHANGED"].contains(code) {
                    throw CaptureFailure(409, code)
                }
                throw CaptureFailure.service
            }
            return object
        } catch let error as CaptureFailure { throw error }
        catch { throw CaptureFailure.service }
    }

    @discardableResult
    func verifySession(_ owner: [String: String], expiresAtMs: Int? = nil) async throws -> String {
        let session = try await verifiedSession(owner)
        if let expiresAtMs, session.expiresAt != expiresAtMs { throw CaptureFailure.changed }
        return session.cookie
    }

    func verifiedSession(_ owner: [String: String]) async throws -> (cookie: String, expiresAt: Int) {
        let token = try await cookie()
        let result = try await get("/v1/sessions/current", owner: owner, cookie: token)
        guard let session = result["data"] as? CaptureObject else { throw CaptureFailure.service }
        guard session["id"] as? String == owner["sessionId"], session["accountId"] as? String == owner["accountId"],
              try await cookie() == token else { throw CaptureFailure(409, "CAPTURE_OWNER_CHANGED") }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let timestamp = session["expiresAt"] as? String,
              let date = formatter.date(from: timestamp) ?? ISO8601DateFormatter().date(from: timestamp), date > Date()
        else { throw CaptureFailure(409, "CAPTURE_OWNER_CHANGED") }
        return (token, Int((date.timeIntervalSince1970 * 1000).rounded()))
    }

    func versions(_ owner: [String: String]) async throws -> [String: Int] {
        let token = try await verifySession(owner)
        do {
            guard let target = owner["conversationId"] else { throw CaptureFailure.invalid }
            let result = try await get("/v1/conversations/" + target, owner: owner, cookie: token)
            guard let conversation = result["data"] as? CaptureObject,
                  conversation["id"] is String, conversation["kind"] is String, conversation["personId"] is String,
                  let canSend = captureBool(conversation["canSend"]) else { throw CaptureFailure.service }
            guard conversation["id"] as? String == target, conversation["kind"] as? String == "direct",
                  conversation["personId"] as? String == owner["personId"] else { throw CaptureFailure(404, "CAPTURE_TARGET_UNAVAILABLE") }
            guard canSend else { throw CaptureFailure(403, "CAPTURE_PERMISSION_REQUIRED") }
            let consent = try await get("/v1/accounts/me/consents?limit=1", owner: owner, cookie: token)
            guard let meta = consent["meta"] as? CaptureObject, let current = meta["currentAuthorizationVersions"] as? CaptureObject
            else { throw CaptureFailure.service }
            var versions: [String: Int] = [:]
            for (purpose, key) in [("private_story_storage", "storyStorage"), ("private_chat_photo_storage", "chatPhotoStorage"),
                                   ("person_chat_image_replies", "chatImageReplies")] {
                guard let authority = meta[key] as? CaptureObject, let allowed = captureBool(authority["allowed"]) else { throw CaptureFailure.service }
                guard allowed else { throw CaptureFailure(403, "CAPTURE_PERMISSION_REQUIRED") }
                guard let version = try? captureNumber(authority["authorizationVersion"]),
                      version == (try? captureNumber(current[purpose])) else { throw CaptureFailure.service }
                versions[purpose] = version
            }
            guard try await cookie() == token else { throw CaptureFailure(409, "CAPTURE_OWNER_CHANGED") }
            return versions
        } catch {
            // Only a decision observed under the same account/session can retire a pending image.
            guard try await cookie() == token else { throw CaptureFailure(409, "CAPTURE_OWNER_CHANGED") }
            throw error
        }
    }
}
