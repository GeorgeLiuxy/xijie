package app.elysium.figma.dev;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Plugin;

/** Compiled only for explicit loopback debug previews. */
final class PreviewPlugins {
    static void register(MainActivity host) {
        if (!BuildConfig.OFFLINE_MODELS) return;
        register(host, "LocalVoicePlugin");
        register(host, "LocalSpeechPlugin");
        if (BuildConfig.LOCAL_CHAT) register(host, "LocalChatPlugin");
    }

    private static void register(MainActivity host, String name) {
        try {
            host.registerPlugin(Class.forName(MainActivity.class.getPackage().getName() + "." + name,
                    false, host.getClassLoader()).asSubclass(Plugin.class));
        } catch (ClassNotFoundException missing) {
            throw new IllegalStateException("Incomplete offline preview build", missing);
        }
    }

    static void connect(Bridge bridge) {
        Uri origin = Uri.parse(bridge.getAppUrl());
        if (!"http".equals(origin.getScheme()) || !"127.0.0.1".equals(origin.getHost()) || origin.getPort() <= 0) {
            throw new IllegalStateException("Expected a bundled preview on a local origin");
        }
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                if (!request.isForMainFrame() && origin.getScheme().equals(url.getScheme())
                        && origin.getAuthority().equals(url.getAuthority()) && path != null
                        && (path.startsWith("/api/gifts/") || path.startsWith("/api/invites/") || path.startsWith("/api/relay/")
                            || (!BuildConfig.OFFLINE_MODELS && path.equals("/v1/conversations/voice-transcriptions")
                                && "POST".equals(request.getMethod())))
                        && request.getRequestHeaders().keySet().stream().noneMatch("Upgrade-Insecure-Requests"::equalsIgnoreCase)) {
                    // Pass only these preview requests through to the USB loopback.
                    return null;
                }
                return super.shouldInterceptRequest(view, request);
            }
        });
    }
}
