package app.elysium.figma.dev;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.view.Window;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.net.URISyntaxException;

@CapacitorPlugin(name = "WindowSurface")
public class WindowSurfacePlugin extends Plugin {
    private Integer pageColor;

    @Override
    protected void handleOnConfigurationChanged(Configuration config) {
        // Capacitor restores the launch window color while reapplying system bar
        // styles. Wait until all plugins have run, then restore the current page.
        Activity activity = getActivity();
        if (activity == null || pageColor == null) return;
        activity.getWindow().getDecorView().post(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) {
                activity.getWindow().getDecorView().setBackgroundColor(pageColor);
            }
        });
    }

    static boolean trustedPage(String server, String page, boolean debug) {
        if (server == null || page == null) return false;
        try {
            URI base = new URI(server), current = new URI(page);
            boolean https = "https".equals(base.getScheme());
            boolean local = debug && "http".equals(base.getScheme())
                && "127.0.0.1".equals(base.getHost()) && base.getPort() > 0;
            int defaultPort = https ? 443 : 80;
            return (https || local) && base.getHost() != null && base.getRawUserInfo() == null
                && base.getRawQuery() == null && base.getRawFragment() == null
                && ("".equals(base.getRawPath()) || "/".equals(base.getRawPath()))
                && base.getPort() != 0 && base.getPort() <= 65535
                && base.getScheme().equals(current.getScheme()) && current.getRawUserInfo() == null
                && base.getHost().equalsIgnoreCase(current.getHost())
                && (base.getPort() < 0 ? defaultPort : base.getPort())
                    == (current.getPort() < 0 ? defaultPort : current.getPort());
        } catch (URISyntaxException invalid) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private String distributionChannel(PackageManager packages, String packageName) {
        if (BuildConfig.DEBUG) return "debug";
        try {
            // Billing support alone tells us nothing about which store installed this copy.
            String source = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? packages.getInstallSourceInfo(packageName).getInitiatingPackageName()
                : packages.getInstallerPackageName(packageName);
            return "com.android.vending".equals(source) ? "google-play" : "unknown";
        } catch (PackageManager.NameNotFoundException | SecurityException | IllegalArgumentException unavailable) {
            return "unknown";
        }
    }

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void getClientInfo(PluginCall call) {
        PackageManager packages = getContext().getPackageManager();
        String packageName = getContext().getPackageName();
        JSObject result = new JSObject();
        try {
            PackageInfo info = packages.getPackageInfo(packageName, 0);
            long build = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
            if (info.versionName == null || info.versionName.trim().isEmpty() || build <= 0) {
                call.reject("Package version is unavailable.", "UNAVAILABLE");
                return;
            }
            result.put("appVersion", info.versionName);
            result.put("build", Long.toString(build));
            result.put("channel", distributionChannel(packages, packageName));
        } catch (PackageManager.NameNotFoundException | SecurityException unavailable) {
            call.reject("Package version is unavailable.", "UNAVAILABLE");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null || activity.isFinishing() || activity.isDestroyed() || getBridge().getWebView() == null
                || !trustedPage(getBridge().getConfig().getServerUrl(), getBridge().getWebView().getUrl(), BuildConfig.DEBUG)) {
                call.reject("Client information is unavailable.", "UNAVAILABLE");
                return;
            }
            call.resolve(result);
        });
    }

    // No URL, package, action or permission can be selected by the WebView.
    static void openSettings(Plugin plugin, PluginCall call, boolean notifications) {
        plugin.getBridge().executeOnMainThread(() -> {
            try {
                Activity activity = plugin.getActivity();
                String url = plugin.getBridge().getWebView().getUrl();
                if (activity == null || activity.isFinishing() || activity.isDestroyed() || !activity.hasWindowFocus()
                    || !trustedPage(plugin.getBridge().getConfig().getServerUrl(), url, BuildConfig.DEBUG)
                    || !"/".equals(URI.create(url).getRawPath())) {
                    call.reject("Settings unavailable.", "UNAVAILABLE");
                    return;
                }
                Intent target = notifications && Build.VERSION.SDK_INT >= 26
                    ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName())
                    : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", activity.getPackageName(), null));
                activity.startActivity(target);
                call.resolve();
            } catch (RuntimeException unavailable) {
                call.reject("Settings unavailable.", "UNAVAILABLE");
            }
        });
    }

    @PluginMethod
    public void openPermissionSettings(PluginCall call) { openSettings(this, call, false); }

    @PluginMethod
    public void setBackground(PluginCall call) {
        String color = call.getString("color");
        if (color == null || !color.matches("#[0-9a-fA-F]{6}")) {
            call.reject("Expected a color in #RRGGBB format.");
            return;
        }
        final int surfaceColor = Color.parseColor(color);
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null || activity.isFinishing() || activity.isDestroyed()) {
                call.reject("Window is not available.");
                return;
            }
            Window window = activity.getWindow();
            pageColor = surfaceColor;
            window.getDecorView().setBackgroundColor(surfaceColor);
            if (Build.VERSION.SDK_INT < 35) {
                window.setStatusBarColor(surfaceColor);
                window.setNavigationBarColor(surfaceColor);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    window.setNavigationBarContrastEnforced(false);
                }
            }
            call.resolve();
        });
    }
}
