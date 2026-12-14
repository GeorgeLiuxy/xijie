package com.getcapacitor;

import java.util.regex.Pattern;

/** Elynear's installed HTTPS app. Use the encoded path, never a decoded filesystem path. */
final class BundledWebAssets {
    private static final Pattern VITE_ASSET = Pattern.compile("/assets/[A-Za-z0-9_-][A-Za-z0-9_.-]*");
    private static final Pattern BUILTIN_IMAGE = Pattern.compile("/world-themes/builtin/[a-z0-9-]+[.]webp");

    private BundledWebAssets() {}

    /** A null result leaves the original WebView routing in control, including USB development. */
    static String contentType(String serverUrl, String origin, String method, boolean mainFrame, String path) {
        if (!"GET".equals(method) || !origin.startsWith("https://") || !origin.equals(serverUrl) || path == null) return null;
        if (mainFrame) return path.equals("/") || path.isEmpty() ? "text/html" : null;

        // Published themes, current legal documents, auth callbacks and APIs stay on the network.
        if (path.equals("/elynear.png") || path.equals("/apple-touch-icon.png")) return "image/png";
        if (path.equals("/world-themes/builtin.json")) return "application/json";
        if (BUILTIN_IMAGE.matcher(path).matches()) return "image/webp";
        if (!VITE_ASSET.matcher(path).matches() || path.contains("..")) return null;
        return switch (path.substring(path.lastIndexOf('.') + 1)) {
            case "js", "mjs" -> "application/javascript";
            case "css" -> "text/css";
            case "webp" -> "image/webp";
            case "jpg", "jpeg" -> "image/jpeg";
            case "png" -> "image/png";
            case "mp3" -> "audio/mpeg";
            case "mp4" -> "video/mp4";
            case "woff2" -> "font/woff2";
            default -> null;
        };
    }
}
