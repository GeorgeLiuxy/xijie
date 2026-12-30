import Capacitor
import CryptoKit
import Foundation
import UIKit
import UniformTypeIdentifiers
import WebKit

private let exportLimit = 64 * 1024 * 1024

private struct ExportEnvelope: Decodable {
    let schemaVersion: Int
    let requestId: String
}

private struct ExportSession: Decodable {
    struct Session: Decodable { let id: String }
    let data: Session
}

private final class ExportJob {
    let request: String
    let grant: String
    var contentPath: String { "/v1/accounts/me/data-requests/" + request + "/content" }
    let session: String
    let operation: String
    let origin: URL
    let call: CAPPluginCall
    var picker: UIDocumentPickerViewController?
    var task: Task<Void, Never>?
    var sessionCookie: String?
    var pageObservation: NSKeyValueObservation?
    // Coordinates a late JS cancellation with the final file rename.
    private let lock = NSLock()
    private var cancelled = false
    private var published = false

    init(call: CAPPluginCall, origin: URL) throws {
        func id(_ key: String) throws -> String {
            guard let value = call.getString(key), value.range(
                of: #"\A[\da-fA-F]{8}-[\da-fA-F]{4}-[1-8][\da-fA-F]{3}-[89abAB][\da-fA-F]{3}-[\da-fA-F]{12}\z"#,
                options: .regularExpression) != nil, UUID(uuidString: value) != nil else {
                throw ExportFailure(400, "INVALID_ARGUMENT")
            }
            return value.lowercased()
        }
        self.call = call
        self.origin = origin
        request = try id("requestId")
        grant = try id("grantId")
        session = try id("expectedSessionId")
        operation = try id("operationId")
    }

    func cancel() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !published else { return false }
        cancelled = true
        return true
    }

    func commit(from staged: URL, to destination: URL) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !cancelled else { throw ExportFailure(499, "EXPORT_CANCELLED") }
        // Same-volume move leaves an existing document untouched on a filename collision.
        try FileManager.default.moveItem(at: staged, to: destination)
        published = true
    }
}

@objc(DataExportPlugin)
public final class DataExportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, WKHTTPCookieStoreObserver {
    public let identifier = "DataExportPlugin"
    public let jsName = "DataExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private var active: ExportJob?

    @MainActor private func origin() throws -> URL {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String,
              let url = URL(string: raw), let host = url.host, !host.isEmpty,
              url.scheme == "https", url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/", (1...65535).contains(url.port ?? 443),
              let page = webView?.url, page.scheme == url.scheme,
              page.host?.lowercased() == host.lowercased(), (page.port ?? 443) == (url.port ?? 443),
              page.user == nil, page.password == nil else { throw ExportFailure(403, "FORBIDDEN") }
        return url
    }

    private func reject(_ call: CAPPluginCall, _ error: Error) {
        let failure = error as? ExportFailure ?? ExportFailure(503, "EXPORT_SAVE_FAILED")
        call.reject("The export file could not be saved.", failure.code, nil, ["status": failure.status])
    }

    @objc func save(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            do {
                let job = try ExportJob(call: call, origin: self.origin())
                guard self.active == nil else { throw ExportFailure(409, "REQUEST_IN_PROGRESS") }
                self.active = job
                self.webView?.configuration.websiteDataStore.httpCookieStore.add(self)
                job.pageObservation = self.webView?.observe(\.url, options: [.new]) { [weak self, weak job] _, _ in
                    DispatchQueue.main.async {
                        guard let self, let job, self.active === job else { return }
                        if (try? self.origin()) != job.origin { self.stop(job, ExportFailure(401, "UNAUTHENTICATED")) }
                    }
                }
                // A grant can outlive the local session. Check WebKit before asking for a
                // folder, but only download personal data after the user chooses one.
                job.task = Task { @MainActor in
                    do {
                        let cookie = try await self.cookie(for: job)
                        guard let presenter = self.bridge?.viewController, presenter.viewIfLoaded?.window != nil,
                              presenter.presentedViewController == nil else {
                            throw ExportFailure(503, "NATIVE_EXPORT_UNAVAILABLE")
                        }
                        job.sessionCookie = cookie
                        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
                        picker.delegate = self
                        picker.allowsMultipleSelection = false
                        picker.isModalInPresentation = true
                        job.picker = picker
                        presenter.present(picker, animated: true)
                    } catch { self.fail(job, error) }
                }
            } catch { self.reject(call, error) }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let operation = call.getString("operationId").flatMap(UUID.init(uuidString:)),
                  let session = call.getString("expectedSessionId").flatMap(UUID.init(uuidString:)) else {
                self.reject(call, ExportFailure(400, "INVALID_ARGUMENT"))
                return
            }
            if let job = self.active, UUID(uuidString: job.operation) == operation,
               UUID(uuidString: job.session) == session {
                self.stop(job, ExportFailure(499, "EXPORT_CANCELLED"))
            }
            call.resolve()
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let job = active, job.picker === controller { fail(job, ExportFailure(499, "EXPORT_CANCELLED")) }
    }

    public func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor in
            guard let job = active, let expected = job.sessionCookie else { return }
            if (try? await cookie(for: job)) != expected, active === job {
                stop(job, ExportFailure(401, "UNAUTHENTICATED"))
            }
        }
    }

    @MainActor private func stop(_ job: ExportJob, _ failure: ExportFailure) {
        guard job.cancel() else { return }
        job.task?.cancel()
        job.picker?.dismiss(animated: true)
        fail(job, failure)
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let job = active, job.picker === controller else { return }
        job.picker = nil
        guard urls.count == 1, let folder = urls.first, folder.isFileURL else {
            fail(job, ExportFailure(503, "EXPORT_SAVE_FAILED"))
            return
        }
        job.task = Task { @MainActor in
            do {
                let cookie = try await cookie(for: job)
                guard cookie == job.sessionCookie else { throw ExportFailure(401, "UNAUTHENTICATED") }
                let body = try await fetch(job.contentPath, job, cookie, limit: exportLimit)
                let digest = try await validate(body, request: job.request)
                try await verifySession(job, cookie)
                let saved = try await publish(body, digest: digest, job: job, folder: folder)
                guard active === job else { return }
                clear(job)
                job.call.resolve(["fileName": saved, "bytes": body.count, "sha256": digest])
            } catch { fail(job, error) }
        }
    }

    @MainActor private func clear(_ job: ExportJob) {
        job.pageObservation?.invalidate()
        webView?.configuration.websiteDataStore.httpCookieStore.remove(self)
        job.sessionCookie = nil
        active = nil
    }

    @MainActor private func fail(_ job: ExportJob, _ error: Error) {
        guard active === job else { return }
        clear(job)
        reject(job.call, error)
    }

    @MainActor private func cookie(for job: ExportJob) async throws -> String {
        guard active === job, try origin() == job.origin, let webView else {
            throw ExportFailure(401, "UNAUTHENTICATED")
        }
        let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
        guard active === job, try origin() == job.origin else { throw ExportFailure(401, "UNAUTHENTICATED") }
        let matches = cookies.filter {
            $0.name == "__Host-xijie_session" && $0.domain.lowercased() == job.origin.host?.lowercased()
                && $0.path == "/" && $0.isSecure && $0.isHTTPOnly && ($0.expiresDate ?? .distantFuture) > Date()
                && $0.value.range(of: #"\A[A-Za-z0-9_-]{43}\z"#, options: .regularExpression) != nil
        }
        guard matches.count == 1 else { throw ExportFailure(401, "UNAUTHENTICATED") }
        return matches[0].name + "=" + matches[0].value
    }

    private func fetch(_ path: String, _ job: ExportJob, _ cookie: String, limit: Int) async throws -> Data {
        guard let url = URL(string: path, relativeTo: job.origin)?.absoluteURL else {
            throw ExportFailure(400, "INVALID_ARGUMENT")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        request.setValue(job.session, forHTTPHeaderField: "X-Xijie-Expected-Session")
        if path == job.contentPath {
            request.setValue(job.grant, forHTTPHeaderField: "X-Xijie-Export-Grant")
        }
        let originHeader = job.origin.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        request.setValue(originHeader, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        return try await ExportRequest(limit: limit).fetch(request)
    }

    @MainActor private func verifySession(_ job: ExportJob, _ previous: String) async throws {
        guard try await cookie(for: job) == previous else { throw ExportFailure(401, "UNAUTHENTICATED") }
        let body = try await fetch("/v1/sessions/current", job, previous, limit: 8192)
        guard (try? JSONDecoder().decode(ExportSession.self, from: body))?.data.id == job.session,
              try await cookie(for: job) == previous else { throw ExportFailure(401, "UNAUTHENTICATED") }
    }

    nonisolated private func validate(_ body: Data, request: String) async throws -> String {
        guard let envelope = try? JSONDecoder().decode(ExportEnvelope.self, from: body),
              envelope.schemaVersion == 1, envelope.requestId == request else {
            throw ExportFailure(502, "EXPORT_INTEGRITY_FAILED")
        }
        return SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
    }

    // Coordinate with Files/iCloud providers. Read the staged file back before the final rename.
    nonisolated private func publish(_ data: Data, digest: String, job: ExportJob, folder: URL) async throws -> String {
        try Task.checkCancellation()
        guard folder.startAccessingSecurityScopedResource() else { throw ExportFailure(403, "EXPORT_SAVE_FAILED") }
        defer { folder.stopAccessingSecurityScopedResource() }
        let coordinator = NSFileCoordinator()
        var coordinationError: NSError?
        var result: Result<String, Error>?
        coordinator.coordinate(writingItemAt: folder, options: .forMerging, error: &coordinationError) { directory in
            result = Result {
                let fm = FileManager.default
                let base = "xijie-data-" + job.request
                var destination = directory.appendingPathComponent(base + ".json")
                if fm.fileExists(atPath: destination.path) {
                    destination = directory.appendingPathComponent(base + "-" + job.operation + ".json")
                }
                let replacement = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                             appropriateFor: directory, create: true)
                defer { try? fm.removeItem(at: replacement) }
                let staged = replacement.appendingPathComponent("export.json")
                try data.write(to: staged, options: .withoutOverwriting)
                let readback = try Data(contentsOf: staged, options: .mappedIfSafe)
                let checked = SHA256.hash(data: readback).map { String(format: "%02x", $0) }.joined()
                guard readback.count == data.count, checked == digest else {
                    throw ExportFailure(502, "EXPORT_INTEGRITY_FAILED")
                }
                try job.commit(from: staged, to: destination)
                return destination.lastPathComponent
            }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw ExportFailure(503, "EXPORT_SAVE_FAILED") }
        return try result.get()
    }
}
