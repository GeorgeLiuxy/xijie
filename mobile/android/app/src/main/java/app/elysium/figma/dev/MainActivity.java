package app.elysium.figma.dev;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.ImageView;
import android.widget.TextView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    // Keep in sync with vite.config.ts and AbortSignal.timeout() in the login flow.
    private static final int MINIMUM_CHROMIUM = 103;
    private static final Pattern CHROMIUM_VERSION = Pattern.compile("\\bChrome/([1-9][0-9]{0,3})\\.");
    private SplashScreenViewProvider launchScreen;
    private boolean webVisible;
    private boolean pageCommitted;
    private Runnable releaseCover;

    // On Android 12+ the system hands the icon to a copy inside the app.
    // That copy can spend a frame missing or centred between the system bars.
    // Draw the same resting vector in full-window coordinates until the local
    // page can draw it. A decor overlay never receives touches or focus.
    private void showLaunchCover(WebView web) {
        ViewGroup decor = (ViewGroup) getWindow().getDecorView();
        ImageView cover = new ImageView(this);
        cover.setBackgroundColor(getColor(R.color.launch_background));
        cover.setScaleType(ImageView.ScaleType.CENTER);
        cover.setImageResource(R.drawable.launch_wings);
        cover.layout(0, 0, decor.getWidth(), decor.getHeight());
        decor.getOverlay().add(cover);

        View.OnLayoutChangeListener resize = (v, l, t, r, b, ol, ot, or, ob) -> cover.layout(0, 0, r - l, b - t);
        View.OnLayoutChangeListener realign = (v, l, t, r, b, ol, ot, or, ob) -> {
            // WebView can switch to edge-to-edge after reading viewport-fit.
            if (pageCommitted) centerLaunchMark(web);
        };
        decor.addOnLayoutChangeListener(resize);
        web.addOnLayoutChangeListener(realign);
        Runnable timeout = this::revealWebView;
        web.postDelayed(timeout, 1600); // Bound a failed renderer, never wait for a session.
        releaseCover = () -> {
            web.removeCallbacks(timeout);
            decor.removeOnLayoutChangeListener(resize);
            cover.animate().alpha(0f).setDuration(160).withEndAction(() -> {
                web.removeOnLayoutChangeListener(realign);
                decor.getOverlay().remove(cover);
            }).start();
        };
    }

    // Compensate only the launch artwork for native padding. The page,
    // keyboard and safe-area geometry remain under the system bar plugin.
    private void centerLaunchMark(WebView web) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        View decor = getWindow().getDecorView();
        float x = (decor.getPaddingRight() - decor.getPaddingLeft()) / 2f;
        float y = (decor.getPaddingBottom() - decor.getPaddingTop()) / 2f;
        float density = getResources().getDisplayMetrics().density;
        web.evaluateJavascript("(() => {const s=document.documentElement.style;"
            + "s.setProperty('--launch-left','" + x / density + "px');"
            + "s.setProperty('--launch-top','" + y / density + "px');"
            + "s.setProperty('--launch-size','172px');})()", null);
    }

    private void revealWebView() {
        webVisible = true;
        if (releaseCover != null) {
            releaseCover.run();
            releaseCover = null;
        }
        if (launchScreen != null) {
            SplashScreenViewProvider screen = launchScreen;
            launchScreen = null;
            // A visual-state callback guarantees the *next* draw. Crossfade
            // the matching marks while that frame reaches the compositor.
            screen.getView().animate().alpha(0f).setDuration(160)
                .withEndAction(screen::remove).start();
        }
    }

    // Wake a foreground GET even when Chromium misses the route change.
    // Never expose network identifiers, transport type or IP details to JS.
    private ConnectivityManager.NetworkCallback routeObserver;

    @Override
    public void onStart() {
        super.onStart();
        if (bridge == null || bridge.getWebView() == null || routeObserver != null) return;
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        if (manager == null) return;
        WebView web = bridge.getWebView();
        routeObserver = new ConnectivityManager.NetworkCallback() {
            private Network route;
            private Boolean validated;
            private void wake() {
                web.post(() -> {
                    if (routeObserver == this && web.isAttachedToWindow())
                        web.evaluateJavascript("window.dispatchEvent(new Event('xijie:network-change'))", null);
                });
            }
            @Override public void onAvailable(Network network) {
                route = network;
                validated = null;
                wake();
            }
            @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
                boolean next = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                if (network.equals(route) && (validated == null || validated != next)) {
                    validated = next;
                    wake();
                }
            }
            @Override public void onLost(Network network) {
                if (!network.equals(route)) return;
                route = null;
                validated = null;
                wake();
            }
        };
        try { manager.registerDefaultNetworkCallback(routeObserver); }
        catch (RuntimeException unavailable) { routeObserver = null; }
    }

    @Override
    public void onStop() {
        ConnectivityManager.NetworkCallback observer = routeObserver;
        routeObserver = null;
        if (observer != null) {
            ConnectivityManager manager = getSystemService(ConnectivityManager.class);
            try { if (manager != null) manager.unregisterNetworkCallback(observer); }
            catch (RuntimeException ignored) { /* The observer no longer targets this surface. */ }
        }
        super.onStop();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        OfflineHomePlugin.newDocument();
        registerPlugin(WindowSurfacePlugin.class);
        registerPlugin(CallAudioPlugin.class);
        registerPlugin(NativeAuthPlugin.class);
        registerPlugin(DataExportPlugin.class);
        registerPlugin(ChatCapturePlugin.class);
        registerPlugin(OfflineHomePlugin.class);
        registerPlugin(OfflineCachePlugin.class);
        if (BuildConfig.CHAT_PUSH) registerPlugin(ChatPushPlugin.class);
        StorePlugins.register(this);
        PreviewPlugins.register(this);
        super.onCreate(savedInstanceState);
        if (bridge != null && bridge.getWebView() != null) {
            PreviewPlugins.connect(bridge);
            WebView web = bridge.getWebView();
            web.setBackgroundColor(getColor(R.color.launch_background));
            // Let the WebView draw underneath the system mark. Release at the
            // first local frame, independently of React, fonts and session I/O.
            bridge.addWebViewListener(new WebViewListener() {
                @Override
                public void onPageStarted(WebView view) {
                    OfflineHomePlugin.newDocument();
                }

                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    if (pageCommitted) return;
                    pageCommitted = true;
                    centerLaunchMark(view);
                    if (webVisible) return;
                    view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) { revealWebView(); }
                    });
                }
            });
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                showLaunchCover(web);
                splash.setOnExitAnimationListener(SplashScreenViewProvider::remove);
            } else {
                splash.setOnExitAnimationListener(screen -> {
                    launchScreen = screen;
                    if (webVisible) revealWebView();
                    else web.postDelayed(this::revealWebView, 700);
                });
            }
        }
        // Android's IME handling retains priority; this only handles app-level back.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            private boolean checkingBack;

            private void delegateToHost() {
                setEnabled(false);
                try {
                    getOnBackPressedDispatcher().onBackPressed();
                } finally {
                    setEnabled(true);
                }
            }

            @Override
            public void handleOnBackPressed() {
                if (checkingBack) return;
                if (bridge == null || bridge.getWebView() == null) {
                    delegateToHost();
                    return;
                }
                checkingBack = true;
                try {
                    bridge.getWebView().evaluateJavascript(
                        "(function(){try{return typeof window.__xijieNativeBack==='function' && " +
                        "window.__xijieNativeBack()===true;}catch(error){return false;}})()",
                        value -> {
                            checkingBack = false;
                            if (!"true".equals(value) && !isFinishing() && !isDestroyed()) {
                                delegateToHost();
                            }
                        }
                    );
                } catch (RuntimeException unavailableWebView) {
                    checkingBack = false;
                    delegateToHost();
                }
            }
        });
    }

    @Override
    protected void load() {
        WebView webView = findViewById(com.getcapacitor.android.R.id.webview);
        Matcher version = CHROMIUM_VERSION.matcher(webView.getSettings().getUserAgentString());
        int major = version.find() ? Integer.parseInt(version.group(1)) : MINIMUM_CHROMIUM;
        if (major >= MINIMUM_CHROMIUM) {
            super.load();
            return;
        }

        PackageInfo provider = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? WebView.getCurrentWebViewPackage() : null;
        setContentView(R.layout.webview_upgrade);
        webView.destroy();
        View page = findViewById(R.id.webview_upgrade);
        ViewCompat.setOnApplyWindowInsetsListener(page, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        TextView explanation = findViewById(R.id.webview_upgrade_explanation);
        explanation.setText(getString(R.string.webview_upgrade_explanation, major, MINIMUM_CHROMIUM));

        View update = findViewById(R.id.webview_update_open);
        if (provider != null) {
            update.setVisibility(View.VISIBLE);
            update.setOnClickListener(view -> openWebViewUpdate(provider.packageName));
        }
        findViewById(R.id.webview_update_retry).setOnClickListener(view -> recreate());
    }

    private void openWebViewUpdate(String packageName) {
        Uri storeUri = Uri.parse("market://details").buildUpon().appendQueryParameter("id", packageName).build();
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, storeUri));
        } catch (ActivityNotFoundException | SecurityException noStore) {
            Uri appInfo = Uri.fromParts("package", packageName, null);
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, appInfo));
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                Toast.makeText(this, R.string.webview_update_open_failed, Toast.LENGTH_LONG).show();
            }
        }
    }
}
