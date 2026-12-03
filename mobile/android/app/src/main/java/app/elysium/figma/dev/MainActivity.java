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
import com.getcapacitor.BridgeActivity;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    // Vite 8's default production bundle targets Chromium 111 and Safari 16.4.
    private static final int MINIMUM_CHROMIUM = 111;
    private static final Pattern CHROMIUM_VERSION = Pattern.compile("\\bChrome/([1-9][0-9]{0,3})\\.");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(WindowSurfacePlugin.class);
        registerPlugin(NativeAuthPlugin.class);
        registerPlugin(DataExportPlugin.class);
        registerPlugin(ChatCapturePlugin.class);
        super.onCreate(savedInstanceState);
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
