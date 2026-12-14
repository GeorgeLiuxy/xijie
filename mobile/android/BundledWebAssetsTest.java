package com.getcapacitor;

import java.util.Objects;
import java.util.regex.Pattern;
import java.util.zip.ZipFile;

// Host-side test. Compile alongside BundledWebAssets.java with javac -d <temp>
// and run java -cp <temp> com.getcapacitor.BundledWebAssetsTest [installed.apk].
public final class BundledWebAssetsTest {
    private static final String SERVER = "https://app.example.test";

    private static void check(String expected, String server, String origin, String method, boolean main, String path) {
        String actual = BundledWebAssets.contentType(server, origin, method, main, path);
        if (!Objects.equals(expected, actual)) {
            throw new AssertionError(method + " " + origin + path + " main=" + main + ": " + actual + " != " + expected);
        }
    }

    public static void main(String[] args) throws Exception {
        check("text/html", SERVER, SERVER, "GET", true, "/");
        check(null, SERVER, SERVER, "GET", false, "/");
        check(null, SERVER, SERVER, "GET", true, "/assets/App-A_B.js");
        check("application/javascript", SERVER, SERVER, "GET", false, "/assets/three.module-A_B.js");
        check("text/css", SERVER, SERVER, "GET", false, "/assets/App-A_B.css");
        check("video/mp4", SERVER, SERVER, "GET", false, "/assets/glass-wings-A_B.mp4");
        check("audio/mpeg", SERVER, SERVER, "GET", false, "/assets/score-A_B.mp3");
        check(null, SERVER, SERVER, "GET", true, "/assets/glass-wings-A_B.mp4");
        check(null, SERVER, SERVER, "GET", false, "/assets/other/movie.mp4");
        check("application/json", SERVER, SERVER, "GET", false, "/world-themes/builtin.json");
        check("image/webp", SERVER, SERVER, "GET", false, "/world-themes/builtin/tide-night.webp");
        String usb = "http://127.0.0.1:5174";
        for (boolean main : new boolean[] { true, false }) {
            String path = main ? "/" : "/assets/App-A_B.js";
            check(null, null, SERVER, "GET", main, path);
            check(null, usb, usb, "GET", main, path);
            for (String origin : new String[] { "http://app.example.test", SERVER + ".other", SERVER + ":8080",
                SERVER + "@other", "https://localhost", "https://user@app.example.test" }) {
                check(null, SERVER, origin, "GET", main, path);
            }
            for (String method : new String[] { "HEAD", "POST", "PUT", "DELETE", "OPTIONS" }) {
                check(null, SERVER, SERVER, method, main, path);
            }
            for (String remote : new String[] {
                "/v1/sessions/current", "/api/people", "/native-auth/complete", "/legal/terms.en.txt", "/gifts/invite",
                "/world-themes/current.json", "/world-themes/v1234567890123-abc123abc123/tide-day.webp",
                "/assets/../index.html", "/assets/../assets/a.js", "/assets/%2e%2e%2fa.js", "/assets/..\\a.js",
                "/assets/nested/a.js", "/assets/a.html", "/index.html", "/release-offline.html", "/_capacitor_file_/a.js"
            }) check(null, SERVER, SERVER, "GET", main, remote);
        }
        // Catch a new Vite file type or naming convention before it strands an offline client.
        for (String apk : args) {
            try (ZipFile zip = new ZipFile(apk)) {
                int count = 0;
                var entries = zip.entries();
                while (entries.hasMoreElements()) {
                    var entry = entries.nextElement();
                    if (entry.isDirectory() || !entry.getName().startsWith("assets/public/")) continue;
                    String path = entry.getName().substring("assets/public".length());
                    if (!path.startsWith("/assets/") && !path.startsWith("/world-themes/builtin")
                        && !path.equals("/elynear.png") && !path.equals("/apple-touch-icon.png")) continue;
                    if (BundledWebAssets.contentType(SERVER, SERVER, "GET", false, path) == null) {
                        throw new AssertionError("Unrouted packaged asset " + path);
                    }
                    count++;
                }
                var index = zip.getEntry("assets/public/index.html");
                if (count == 0 || index == null) throw new AssertionError("Missing packaged UI");
                try (var html = zip.getInputStream(index)) {
                    String text = new String(html.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
                    var refs = Pattern.compile("(?:src|href)=\"(/assets/[^\"?#]+)").matcher(text);
                    boolean hasScript = false;
                    while (refs.find()) {
                        String path = refs.group(1);
                        if (zip.getEntry("assets/public" + path) == null) throw new AssertionError("Missing " + path);
                        if (path.endsWith(".js") && refs.group().startsWith("src=")) hasScript = true;
                    }
                    if (!hasScript) throw new AssertionError("Missing local entry script");
                }
                System.out.println("Checked " + count + " static files in " + apk);
            }
        }
        System.out.println("PASS installed HTTPS app route policy");
    }
}
