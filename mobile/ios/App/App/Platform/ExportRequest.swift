import Foundation

struct ExportFailure: Error {
    let status: Int
    let code: String

    init(_ status: Int, _ code: String) {
        self.status = status
        self.code = code
    }
}

// The bounded buffer also covers chunked responses. Credentials never follow a redirect.
final class ExportRequest: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int
    private var body = Data()
    private var response: HTTPURLResponse?
    private var failure: ExportFailure?
    private var completion: CheckedContinuation<Data, Error>?
    private let startLock = NSLock()
    private var task: URLSessionDataTask?
    private var cancelled = false

    init(limit: Int) {
        self.limit = limit
    }

    func fetch(_ request: URLRequest) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 120
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await withTaskCancellationHandler(operation: {
            return try await withCheckedThrowingContinuation { continuation in
                self.startLock.lock()
                defer { self.startLock.unlock() }
                if self.cancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                self.completion = continuation
                let task = session.dataTask(with: request)
                self.task = task
                task.resume()
            }
        }, onCancel: {
            self.startLock.lock()
            self.cancelled = true
            self.task?.cancel()
            self.startLock.unlock()
        })
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else {
            failure = ExportFailure(502, "INVALID_RESPONSE")
            completionHandler(.cancel)
            return
        }
        self.response = http
        if (300..<400).contains(http.statusCode) {
            failure = ExportFailure(502, "EXPORT_REDIRECT_REJECTED")
        } else if http.statusCode == 200 {
            if http.mimeType?.lowercased() != "application/json" {
                failure = ExportFailure(502, "INVALID_RESPONSE")
            } else if http.expectedContentLength > Int64(limit) {
                failure = ExportFailure(413, "EXPORT_TOO_LARGE")
            }
        }
        completionHandler(failure == nil ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let success = response?.statusCode == 200
        let remaining = (success ? limit : 8192) - body.count
        if data.count > remaining {
            if success {
                failure = ExportFailure(413, "EXPORT_TOO_LARGE")
            } else {
                failure = serverFailure()
            }
            dataTask.cancel()
        } else {
            body.append(data)
        }
    }

    private func serverFailure() -> ExportFailure {
        struct ResponseError: Decodable {
            struct Details: Decodable { let code: String }
            let error: Details
        }
        let status = response?.statusCode ?? 502
        let candidate = (try? JSONDecoder().decode(ResponseError.self, from: body))?.error.code
        let code = candidate.flatMap {
            $0.range(of: #"\A[A-Z][A-Z0-9_]{1,79}\z"#, options: .regularExpression) == nil ? nil : $0
        }
        return ExportFailure((400...599).contains(status) ? status : 502, code ?? "EXPORT_DOWNLOAD_FAILED")
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        defer { completion = nil }
        if let failure {
            completion?.resume(throwing: failure)
        } else if let error {
            completion?.resume(throwing: error)
        } else if response?.statusCode != 200 {
            completion?.resume(throwing: serverFailure())
        } else if body.isEmpty {
            completion?.resume(throwing: ExportFailure(502, "INVALID_RESPONSE"))
        } else {
            completion?.resume(returning: body)
        }
    }
}
