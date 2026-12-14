package app.elysium.figma.dev;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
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
        StorePlugins.register(this);
        super.onCreate(savedInstanceState);
        if (bridge != null && bridge.getWebView() != null) {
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
}
