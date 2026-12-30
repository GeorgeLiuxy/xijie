#if targetEnvironment(simulator)
import UIKit
import WebKit
import XCTest
@testable import App

final class AppSurfaceTests: XCTestCase {
    @MainActor private func findWebView(_ view: UIView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews {
            if let web = findWebView(child) { return web }
        }
        return nil
    }

    @MainActor private func checkCallbackRouting(domain: String) throws {
        guard try NativeAuthJournal.load(origin: domain) == nil else {
            return XCTFail("The dedicated simulator must have an empty sign-in journal")
        }
        let current = UUID().uuidString.lowercased()
        var record = try NativeAuthRecord(origin: domain, provider: "apple", purpose: "sign_in",
                                          expectedSessionId: nil, previousAccountId: nil)
        record.attemptId = current
        record.stage = .waiting
        try NativeAuthJournal.save(record)
        defer { try? NativeAuthJournal.clear() }

        let link = NSUserActivity(activityType: NSUserActivityTypeBrowsingWeb)
        let path = NativeAuthOrigin.callbackPath
        link.webpageURL = URL(string: "https://other.invalid" + path)
        XCTAssertFalse(NativeAuthPlugin.handleUniversalLink(link))
        link.webpageURL = URL(string: domain + "/unrelated")
        XCTAssertFalse(NativeAuthPlugin.handleUniversalLink(link))

        // A late browser return stays private and cannot cancel the current attempt.
        let stale = UUID().uuidString.lowercased()
        link.webpageURL = URL(string: domain + path + "?attemptId=\(stale)&status=failed")
        XCTAssertTrue(NativeAuthPlugin.handleUniversalLink(link))
        let waiting = try XCTUnwrap(NativeAuthJournal.load(origin: domain))
        XCTAssertEqual(waiting.attemptId, current)
        XCTAssertEqual(waiting.stage, .waiting)
        link.webpageURL = URL(string: domain + path + "?attemptId=\(current)&status=failed")
        XCTAssertTrue(NativeAuthPlugin.handleUniversalLink(link))
        XCTAssertEqual(try NativeAuthJournal.load(origin: domain)?.failureCode, "AUTH_DENIED")
    }

    @MainActor private func checkExportPicker(_ web: WKWebView, _ window: UIWindow, domain: String) async throws {
        let store = web.configuration.websiteDataStore.httpCookieStore
        let url = try XCTUnwrap(URL(string: domain))
        guard url.host == "parity.elynear.invalid" else { return XCTFail("Expected the isolated simulator origin") }
        let field = "__Host-xijie_session=" + String(repeating: "Q", count: 43) + "; Path=/; Secure; HttpOnly"
        let cookie = try XCTUnwrap(HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie":field], for: url).first)
        let existing = await store.allCookies()
        guard !existing.contains(where: { $0.name == cookie.name }) else {
            return XCTFail("The simulator must have no user session")
        }
        await store.setCookie(cookie)
        do {
            try await exercisePicker(web, window, store, cookie)
        } catch {
            await store.deleteCookie(cookie)
            throw error
        }
        await store.deleteCookie(cookie)
        print("Checked native export cancellation and session loss")
    }

    @MainActor private func exercisePicker(_ web: WKWebView, _ window: UIWindow,
                                          _ store: WKHTTPCookieStore, _ cookie: HTTPCookie) async throws {
        let host = try XCTUnwrap(window.rootViewController)
        for action in ["abort", "cancel", "sign-out"] {
            _ = try await web.evaluateJavaScript("""
                (() => {
                    const id = () => crypto.randomUUID()
                    const args = {operationId:id(),grantId:id(),expectedSessionId:id(),requestId:id()}
                    const invoke = (method,options) => Capacitor.nativePromise('DataExport',method,options)
                    const result = invoke('save',args).then(()=>'unexpected',e=>e.code)
                    window.pairedExport = {args,invoke,result}
                    return true
                })()
                """)
            for _ in 0..<100 {
                if let picker = host.presentedViewController as? UIDocumentPickerViewController,
                   !picker.isBeingPresented, picker.viewIfLoaded?.window != nil { break }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            let picker = try XCTUnwrap(host.presentedViewController as? UIDocumentPickerViewController)
            XCTAssertFalse(picker.allowsMultipleSelection)
            XCTAssertNotNil(picker.viewIfLoaded?.window)
            if action == "abort" {
                let busy = try await web.callAsyncJavaScript("""
                    const {args,invoke} = window.pairedExport
                    await invoke('cancel',{...args,expectedSessionId:crypto.randomUUID()})
                    await invoke('cancel',{...args,operationId:crypto.randomUUID()})
                    const second = invoke('save',{...args,operationId:crypto.randomUUID()}).then(()=>'unexpected',e=>e.code)
                    return await Promise.race([second,new Promise(resolve=>setTimeout(()=>resolve('timeout'),8000))])
                    """, arguments: [:], in: nil, contentWorld: .page)
                XCTAssertEqual(busy as? String, "REQUEST_IN_PROGRESS")
                XCTAssertTrue(picker === host.presentedViewController)
                _ = try await web.callAsyncJavaScript("""
                    const {args,invoke} = window.pairedExport
                    await invoke('cancel',args)
                    return true
                    """, arguments: [:], in: nil, contentWorld: .page)
            } else if action == "cancel" {
                // Exercise the system's cancellation delegate. Never select a folder.
                let delegate = try XCTUnwrap(picker.delegate)
                picker.dismiss(animated: false)
                delegate.documentPickerWasCancelled?(picker)
            } else {
                await store.deleteCookie(cookie)
            }
            let result = try await web.callAsyncJavaScript("""
                const timeout = new Promise(resolve => setTimeout(()=>resolve('timeout'),8000))
                const outcome = await Promise.race([window.pairedExport.result, timeout])
                delete window.pairedExport
                return outcome
                """, arguments: [:], in: nil, contentWorld: .page)
            XCTAssertEqual(result as? String, action == "sign-out" ? "UNAUTHENTICATED" : "EXPORT_CANCELLED")
            for _ in 0..<80 {
                if host.presentedViewController == nil { break }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            XCTAssertNil(host.presentedViewController)
        }
    }

    @MainActor private final class DelayedAsset: NSObject, WKURLSchemeHandler {
        var pending: WKURLSchemeTask?
        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) { pending = task }
        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { pending = nil }
    }

    @MainActor func testVisibleDocumentWithDelayedAsset() async throws {
        let domain = "https://parity.elynear.invalid"
        try XCTSkipUnless(Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String == domain)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try XCTUnwrap(scene.windows.first { $0.isKeyWindow })
        let asset = DelayedAsset()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(asset, forURLScheme: "paired-delay")
        let page = AppWebView(frame: window.bounds, configuration: config)
        window.insertSubview(page, at: 0)
        defer {
            page.stopLoading()
            page.removeFromSuperview()
        }
        let url = try XCTUnwrap(URL(string: domain + "/"))
        let response = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                    headerFields: ["Content-Type":"text/html"]))
        let html = """
            <!doctype html><title>Delayed image</title>
            <body><img src="paired-delay://asset/image.png">
            <script>
            window.hints = []
            window.addEventListener('xijie:network-change', event => window.hints.push('detail' in event))
            </script></body>
            """
        page.loadSimulatedRequest(URLRequest(url: url), response: response, responseData: Data(html.utf8))
        for _ in 0..<160 {
            if asset.pending != nil, scene.activationState == .foregroundActive,
               (try? await page.evaluateJavaScript("document.readyState === 'interactive' && document.visibilityState === 'visible' && !!window.hints")) as? Bool == true { break }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertNotNil(asset.pending)
        XCTAssertTrue(page.isLoading)
        let phase = try await page.evaluateJavaScript("document.readyState + '/' + document.visibilityState")
        XCTAssertEqual(phase as? String, "interactive/visible")
        page.wakeForegroundReads()
        let hints = try await page.callAsyncJavaScript("""
            for (let i=0; i<80 && !window.hints.length; i++) await new Promise(done=>setTimeout(done,25))
            return window.hints
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertTrue(page.isLoading)
        XCTAssertEqual(hints as? [Bool], [false], "A pending image must not suppress a foreground route hint")
        _ = try await page.evaluateJavaScript("history.replaceState(null, '', '/unrelated')")
        page.wakeForegroundReads()
        let count = try await page.callAsyncJavaScript("""
            await new Promise(done=>setTimeout(done,150))
            return window.hints.length
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual((count as? NSNumber)?.intValue, 1, "A different page must not receive app route changes")
    }

    @MainActor func testPairedLoginAfterReload() async throws {
        let domain = "https://parity.elynear.invalid"
        try XCTSkipUnless(Bundle.main.object(forInfoDictionaryKey: "XijieServiceOrigin") as? String == domain,
                          "Use the dedicated local parity origin on an empty simulator.")
        _ = try LocalPostageStore.shared.get()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try XCTUnwrap(scene.windows.first { $0.isKeyWindow })
        let web = try XCTUnwrap(findWebView(window))
        let fixture = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "PairedEntry", withExtension: "js"))
        let controller = web.configuration.userContentController
        let js = try String(contentsOf: fixture, encoding: .utf8)
        let previous = controller.userScripts
        defer {
            controller.removeAllUserScripts()
            for script in previous { controller.addUserScript(script) }
        }
        controller.addUserScript(WKUserScript(source: js,
                                              injectionTime: .atDocumentStart, forMainFrameOnly: true))
        for _ in 0..<150 {
            if web.url?.host == "parity.elynear.invalid" && !web.isLoading { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(web.url?.host, "parity.elynear.invalid")
        web.reload()
        for _ in 0..<150 {
            if !web.isLoading, (try? await web.evaluateJavaScript("typeof window.checkPairedEntry")) as? String == "function" { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let result = try await web.callAsyncJavaScript("return await window.checkPairedEntry()",
                                                         arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(result as? String, "Apple + Google")
        let appScene = try XCTUnwrap(scene.delegate as? AppScene)
        _ = try await web.evaluateJavaScript("""
            window.__routeHints = []
            addEventListener('xijie:network-change', e => window.__routeHints.push('detail' in e))
            """)
        appScene.networkPathChanged()
        let hints = try await web.callAsyncJavaScript("""
            for (let i=0; i<80 && !window.__routeHints.length; i++) await new Promise(done=>setTimeout(done,25))
            return window.__routeHints
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(hints as? [Bool], [false], "Only a content-free hint reaches the active page")
        let top = try await web.evaluateJavaScript("parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-area-inset-top'))")
        XCTAssertEqual((top as? NSNumber)?.doubleValue ?? -1, Double(window.safeAreaInsets.top), accuracy: 1)

        // Only the dedicated paired runner provides this file, outside the app bundle.
        let folder = try XCTUnwrap(FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first)
        let input = folder.appendingPathComponent("paired-reads.json")
        guard FileManager.default.fileExists(atPath: input.path) else { return }
        try checkCallbackRouting(domain: domain)
        try await checkExportPicker(web, window, domain: domain)
        let sample = try String(contentsOf: input, encoding: .utf8)
        // Keep Capacitor's script ordering and isolated content worlds
        // intact across reloads. Only pass JSON as a value, never as code.
        _ = try await web.callAsyncJavaScript("sessionStorage.setItem('paired-test-reads', sample)",
                                                arguments: ["sample":sample], in: nil, contentWorld: .page)
        web.reload()
        for _ in 0..<200 {
            if !web.isLoading, (try? await web.evaluateJavaScript("typeof window.checkPairedSession")) as? String == "function" { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let preview = try await web.callAsyncJavaScript("return await window.checkPairedSession()",
                                                         arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(preview as? String, "Call preview")
        let image = try await web.takeSnapshot(configuration: nil)
        try XCTUnwrap(image.pngData()).write(to: folder.appendingPathComponent("paired-call.png"), options: .atomic)
        let journey = try await web.callAsyncJavaScript("return await window.finishPairedSession()",
                                                         arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(journey as? String, "Chat + Moments + Privacy + Wallet")
        print("iOS WebView passed", try XCTUnwrap(journey as? String))
    }
}
#endif
