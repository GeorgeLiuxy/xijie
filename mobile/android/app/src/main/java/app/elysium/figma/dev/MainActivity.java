package app.elysium.figma.dev;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.webkit.WebView;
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

    private void revealWebView() {
        webVisible = true;
        if (launchScreen != null) {
            SplashScreenViewProvider screen = launchScreen;
            launchScreen = null;
            // A visual-state callback guarantees the *next* draw. Crossfade
            // the matching marks while that frame reaches the compositor.
            screen.getView().animate().alpha(0f).setDuration(160)
                .withEndAction(screen::remove).start();
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        registerPlugin(WindowSurfacePlugin.class);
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
                public void onPageCommitVisible(WebView view, String url) {
                    if (webVisible) return;
                    view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) { revealWebView(); }
                    });
                }
            });
            splash.setOnExitAnimationListener(screen -> {
                launchScreen = screen;
                if (webVisible) revealWebView();
                else web.postDelayed(this::revealWebView, 700); // A failed renderer must not trap the splash.
            });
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
