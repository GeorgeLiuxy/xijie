#if targetEnvironment(simulator)
import XCTest
import WebKit
@testable import App

final class BundledMediaTests: XCTestCase {
    func testAllowlistAndRanges() throws {
        let base = "elynear-art://bundle/"
        for bad in ["assets/app.js", "assets/a.css", "index.html", "legal/terms.en.txt",
                    "assets/file%2Fbad.webp", "assets/test.webp?a=1", "assets/file.webp#x",
                    "assets/../assets/file.webp", "world-themes/current.json", "experience/test.mp4",
                    "assets/user/face.jpg", "v1/media/1/content", "assets/file.webp/"] {
            XCTAssertNil(BundledMedia(try XCTUnwrap(URL(string:base+bad))), bad)
        }
        for bad in ["elynear-art://second/assets/file.webp", "file:///assets/a.webp",
                    "https://bundle/assets/a.webp", "elynear-art://user@bundle/assets/a.webp"] {
            XCTAssertNil(BundledMedia(try XCTUnwrap(URL(string:bad))), bad)
        }
        XCTAssertEqual(BundledMedia.bytes(nil, count:10), 0..<10)
        XCTAssertEqual(BundledMedia.bytes("bytes=0-1", count:10), 0..<2)
        XCTAssertEqual(BundledMedia.bytes("bytes=3-", count:10), 3..<10)
        XCTAssertEqual(BundledMedia.bytes("bytes=-3", count:10), 7..<10)
        XCTAssertEqual(BundledMedia.bytes("bytes=7-50", count:10), 7..<10)
        for invalid in ["bytes=1-0", "bytes=10-", "bytes=1-2,4-7", "bytes=-", "bytes=-0",
                        "bytes=1-999999999999999999999", "bytes=+1-2", "bytes=2-3-4", "seconds=1-2"] {
            XCTAssertNil(BundledMedia.bytes(invalid, count:10))
        }
    }

    func testAllBuiltInScenesAndFilmArePackaged() async throws {
        let root = try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("public")
        let origin = "https://example.invalid"
        for world in ["courtyard", "isles", "tide", "cabin"] {
            for phase in ["day","sunset","night"] {
                let url = URL(string:"elynear-art://bundle/world-themes/builtin/\(world)-\(phase).webp")!
                let asset = try XCTUnwrap(BundledMedia(url))
                let (code,h,data) = try await asset.read(root,range:"bytes=0-11",head:false,origin:origin)
                XCTAssertEqual(code,206)
                XCTAssertEqual(h["Access-Control-Allow-Origin"],origin)
                XCTAssertEqual(h["Content-Type"],"image/webp")
                XCTAssertEqual(String(decoding:data.suffix(4),as:UTF8.self),"WEBP")
            }
        }
        let url = URL(string:"elynear-art://bundle/experience/courtyard-v2.mp4")!
        let movie = try XCTUnwrap(BundledMedia(url))
        let (status,h,data) = try await movie.read(root, range:nil, head:true, origin:origin)
        XCTAssertEqual(status,200)
        XCTAssertTrue(data.isEmpty)
        XCTAssertGreaterThan(Int(h["Content-Length"] ?? "") ?? 0, 100)
        let (bad,_,empty) = try await movie.read(root, range:"bytes=20000000-", head:false, origin:origin)
        XCTAssertEqual(bad,416)
        XCTAssertTrue(empty.isEmpty)
    }

    @MainActor func testWebKitDecodesImagesCanvasAndVideoWithoutNetwork() async throws {
        // Use the app's real handler with a simulated same-origin response.
        // The page contains no service requests, account or private media.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.setURLSchemeHandler(BundledMediaHandler(),forURLScheme:BundledMedia.scheme)
        let view = WKWebView(frame:CGRect(x:0,y:0,width:390,height:844),configuration:config)
        // Background views may suspend media metadata loading.
        let window = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first(where: { $0.isKeyWindow }))
        window.addSubview(view)
        defer { view.removeFromSuperview() }
        let origin = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey:"XijieServiceOrigin") as? String)
        let url = try XCTUnwrap(URL(string:origin + "/"))
        let response = try XCTUnwrap(HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",
            headerFields:["Content-Type":"text/html; charset=utf-8"]))
        view.loadSimulatedRequest(URLRequest(url:url), response:response,
                                  responseData:Data("<!doctype html><body id='ready'></body>".utf8))
        for _ in 0..<150 {
            if (try? await view.evaluateJavaScript("document.body?.id") as? String) == "ready" { break }
            try await Task.sleep(nanoseconds:50_000_000)
        }
        let root = try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("public")
        var images: [String] = [], audio: [String] = []
        for directory in ["world-themes/builtin", "assets", "experience"] {
            let base = root.appendingPathComponent(directory)
            for name in try FileManager.default.contentsOfDirectory(atPath: base.path).sorted() {
                let path = directory + "/" + name
                switch (name as NSString).pathExtension {
                case "jpg", "png", "webp": images.append(path)
                case "mp3": audio.append(path)
                default: break
                }
            }
        }
        XCTAssertTrue(images.contains("experience/courtyard-v2.jpg"))
        XCTAssertGreaterThanOrEqual(images.count, 12)
        XCTAssertGreaterThanOrEqual(audio.count, 3)
        let result = try await view.callAsyncJavaScript("""
        const root = 'elynear-art://bundle/'
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d')
        for (const path of images) {
          const img = new Image()
          img.crossOrigin = 'anonymous'
          img.src = root + path
          try {
            await img.decode()
            if (!img.naturalWidth || !img.naturalHeight) return 'empty ' + path
            context.drawImage(img, 0, 0, 1, 1)
            context.getImageData(0,0,1,1)
          } catch (e) { return 'bad image ' + path + ': ' + e.name }
        }
        for (const path of [...audio, 'experience/courtyard-v2.mp4']) {
          const video = path.endsWith('.mp4')
          const item = document.createElement(video ? 'video' : 'audio')
          item.playsInline = true
          item.muted = true
          item.preload = 'metadata'
          document.body.append(item)
          const status = await new Promise(resolve => {
            const timeout = setTimeout(()=>resolve('timeout'), 10000)
            item.onloadedmetadata = () => {
              clearTimeout(timeout)
              resolve((video ? item.videoWidth : item.duration > 0) ? 'ready' : 'empty')
            }
            item.onerror = () => {clearTimeout(timeout);resolve('failed')}
            item.src = root + path
            item.load()
          })
          if (status !== 'ready') return status + ' ' + path
          item.remove()
        }
        return 'renderable'
        """, arguments:["images": images, "audio": audio], in:nil, contentWorld:.page)
        print("Checked bundled media", images.count, "images,", audio.count, "audio, 1 video")
        XCTAssertEqual(result as? String, "renderable")
    }
}
#endif
