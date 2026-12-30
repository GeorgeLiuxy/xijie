import WebKit

@MainActor final class BundledMediaHandler: NSObject, WKURLSchemeHandler {
    private var pending: [ObjectIdentifier:Task<Void,Never>] = [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let request = task.request
        guard let url = request.url, let asset = BundledMedia(url),
              let method = request.httpMethod, method == "GET" || method == "HEAD",
              let origin = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String,
              let root = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory:true)
        else { task.didFailWithError(URLError(.unsupportedURL)); return }
        let id = ObjectIdentifier(task)
        let range = request.value(forHTTPHeaderField:"Range")
        pending[id] = Task { [weak self] in
            do {
                let (status,headers,data) = try await asset.read(root,range:range,head:method == "HEAD",origin:origin)
                guard let response = HTTPURLResponse(url:url,statusCode:status,httpVersion:"HTTP/1.1",headerFields:headers)
                else { throw URLError(.badServerResponse) }
                guard !Task.isCancelled, self?.pending.removeValue(forKey:id) != nil else { return }
                task.didReceive(response)
                if !data.isEmpty { task.didReceive(data) }
                task.didFinish()
            } catch {
                guard !Task.isCancelled, self?.pending.removeValue(forKey:id) != nil else { return }
                task.didFailWithError(URLError(.resourceUnavailable))
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        pending.removeValue(forKey:ObjectIdentifier(task))?.cancel()
    }
}
