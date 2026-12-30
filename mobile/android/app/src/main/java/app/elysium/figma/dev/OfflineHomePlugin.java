package app.elysium.figma.dev;

import android.content.pm.ApplicationInfo;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import javax.crypto.BadPaddingException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.json.JSONException;
import org.json.JSONObject;

/** Read-only home data for the current WebView session. This is never proof of online authorization. */
@CapacitorPlugin(name = "OfflineHome")
public final class OfflineHomePlugin extends Plugin {
    private static final String ALIAS = "xijie.offline.home.v1";
    private static final String SESSION_PATH = "/v1/sessions/current";
    // Process-wide ordering also covers Activity recreation. A slow network check must not queue
    // in front of a cold read, logout or account change.
    static final Executor STORAGE = Executors.newSingleThreadExecutor();
    private static final Executor NETWORK = Executors.newFixedThreadPool(2);
    static final OfflineHomeScope.Bindings BINDINGS = new OfflineHomeScope.Bindings();

    // The process can survive recreation or a WebView reload. Keep cached
    // threads readable but require a new live session for drafts and images.
    static void newDocument() {
        STORAGE.execute(BINDINGS::invalidate);
    }

    private interface Work { void run() throws Exception; }
    private static void run(Executor executor, PluginCall call, Work work) {
        executor.execute(() -> {
            try { work.run(); }
            catch (Exception unavailable) {
                // No private data, exception messages, HTTP responses or paths in bridge errors.
                call.reject("Offline data unavailable.", "OFFLINE_HOME_UNAVAILABLE");
            }
        });
    }

    static String trustedOrigin(Plugin plugin) throws Exception {
        if (plugin.getBridge().getConfig().isLoggingEnabled()) throw new SecurityException();
        boolean debug = (plugin.getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        String configured = OfflineHomeScope.origin(plugin.getBridge().getConfig().getServerUrl(), debug, true);
        FutureTask<String> page = new FutureTask<>(() -> {
            if (plugin.getActivity().isFinishing() || plugin.getActivity().isDestroyed()) throw new SecurityException();
            return plugin.getBridge().getWebView().getUrl();
        });
        plugin.getBridge().executeOnMainThread(page);
        if (!configured.equals(OfflineHomeScope.origin(page.get(3, TimeUnit.SECONDS), debug, false))) throw new SecurityException();
        return configured;
    }

    static String cookie(String origin) {
        return OfflineHomeScope.cookie(origin, CookieManager.getInstance().getCookie(origin + SESSION_PATH));
    }

    static void unchanged(Plugin plugin, String origin, String previous) throws Exception {
        if (!origin.equals(trustedOrigin(plugin)) || !previous.equals(cookie(origin))) throw new SecurityException();
    }

    private static OfflineHomeScope scope(JSONObject data) {
        return new OfflineHomeScope(data.opt("accountId"), data.opt("sessionId"), data.opt("expiresAt"));
    }

    static SecretKey key(String alias) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(alias)) return (SecretKey) store.getKey(alias, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }

    private AtomicFile file() {
        File directory = getContext().getNoBackupFilesDir();
        if (directory == null) throw new IllegalStateException();
        return new AtomicFile(new File(directory, ALIAS));
    }

    private void delete() throws Exception {
        AtomicFile file = file();
        file.delete();
        OfflineCachePlugin.erase(getContext());
        if (file.getBaseFile().exists()) throw new IllegalStateException();
    }

    private static byte[] bytes(InputStream in, int limit) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int count; (count = in.read(buffer)) != -1;) {
            if (out.size() + count > limit) throw new IllegalArgumentException();
            out.write(buffer, 0, count);
        }
        return out.toByteArray();
    }

    private String loadSnapshot(String origin, String cookie, OfflineHomeScope expected) throws Exception {
        String snapshot = null;
        OfflineHomeScope saved = null;
        try (InputStream in = file().openRead()) {
            byte[] data = bytes(in, OfflineHomeScope.MAX_FILE_BYTES);
            String value = OfflineHomeScope.open(key(ALIAS), OfflineHomeScope.digest(origin, cookie), data);
            saved = scope(new JSONObject(value));
            snapshot = value;
        } catch (FileNotFoundException empty) {
            return null;
        } catch (BadPaddingException | IllegalArgumentException | JSONException invalid) {
            // GCM rejects a changed cookie or origin as well as tampered data.
        }
        unchanged(this, origin, cookie);
        if (saved == null || saved.expiresAt <= System.currentTimeMillis() || expected != null && !expected.matches(saved)) {
            delete();
            return null;
        }
        return snapshot;
    }

    @PluginMethod public void read(PluginCall call) {
        run(STORAGE, call, () -> {
            if (call.getData().length() != 0) throw new IllegalArgumentException();
            String origin = trustedOrigin(this), cookie = cookie(origin);
            ChatPushPlugin.checkSession(getContext(), origin);
            if (cookie == null) {
                BINDINGS.invalidate();
                delete();
                call.resolve(new JSObject().put("sessionPresent", false));
                return;
            }
            String value = loadSnapshot(origin, cookie, null);
            if (value != null) OfflineCachePlugin.restore(getContext(), scope(new JSONObject(value)), OfflineHomeScope.digest(origin, cookie));
            // A missing snapshot says nothing about the current sign-in.
            // Only the server can verify it. Keep the cookie in the WebView.
            JSObject result = new JSObject().put("sessionPresent", true);
            if (value != null) result.put("snapshot", value);
            call.resolve(result);
        });
    }

    private static void verify(String origin, String cookie, OfflineHomeScope scope) throws Exception {
        JSONObject data = currentSession(origin, cookie, scope.sessionId);
        if (!scope.verifiedBy(data.opt("accountId"), data.opt("id"), data.opt("expiresAt"))) throw new SecurityException();
    }

    static JSONObject currentSession(String origin, String cookie, String sessionId) throws Exception {
        HttpURLConnection request = (HttpURLConnection) new URL(origin + SESSION_PATH).openConnection();
        request.setRequestMethod("GET");
        request.setInstanceFollowRedirects(false);
        request.setUseCaches(false);
        request.setConnectTimeout(6000);
        request.setReadTimeout(6000);
        request.setRequestProperty("Cookie", cookie);
        request.setRequestProperty("Origin", origin);
        request.setRequestProperty("X-Xijie-Expected-Session", sessionId);
        request.setRequestProperty("Accept", "application/json");
        request.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (request.getResponseCode() != 200 || request.getContentType() == null
                || !"application/json".equalsIgnoreCase(request.getContentType().split(";", 2)[0].trim())) throw new SecurityException();
            try (InputStream in = request.getInputStream()) {
                return new JSONObject(new String(bytes(in, 16384), StandardCharsets.UTF_8)).getJSONObject("data");
            }
        } finally { request.disconnect(); }
    }

    @PluginMethod public void bind(PluginCall call) {
        run(STORAGE, call, () -> {
            if (call.getData().length() != 3) throw new IllegalArgumentException();
            OfflineHomeScope scope = scope(call.getData());
            String origin = trustedOrigin(this), cookie = cookie(origin);
            if (cookie == null || scope.expiresAt <= System.currentTimeMillis()) throw new SecurityException();
            long attempt = BINDINGS.invalidate();
            run(NETWORK, call, () -> {
                verify(origin, cookie, scope);
                // The session cookie has a Max-Age. Persist it before acknowledging the first
                // snapshot so that an immediate process restart cannot strand unreadable data.
                CookieManager.getInstance().flush();
                run(STORAGE, call, () -> {
                    BINDINGS.check(attempt);
                    unchanged(this, origin, cookie);
                    ChatPushPlugin.checkSession(getContext(), origin);
                    loadSnapshot(origin, cookie, scope);
                    if (scope.expiresAt <= System.currentTimeMillis()) throw new SecurityException();
                    byte[] digest = OfflineHomeScope.digest(origin, cookie);
                    String binding = BINDINGS.bind(attempt, scope, digest, SystemClock.elapsedRealtime());
                    OfflineCachePlugin.restore(getContext(), scope, digest);
                    call.resolve(new JSObject().put("binding", binding));
                });
            });
        });
    }

    @PluginMethod public void write(PluginCall call) {
        run(STORAGE, call, () -> {
            if (call.getData().length() != 2) throw new IllegalArgumentException();
            String origin = trustedOrigin(this), cookie = cookie(origin);
            String binding = call.getString("binding"), value = call.getString("snapshot");
            if (value == null || value.length() > OfflineHomeScope.MAX_BYTES) throw new IllegalArgumentException();
            byte[] data = value.getBytes(StandardCharsets.UTF_8);
            if (data.length > OfflineHomeScope.MAX_BYTES) throw new IllegalArgumentException();
            OfflineHomeScope scope = scope(new JSONObject(value));
            byte[] digest = OfflineHomeScope.digest(origin, cookie);
            BINDINGS.authorize(binding, scope, digest, System.currentTimeMillis(), SystemClock.elapsedRealtime());
            byte[] encrypted = OfflineHomeScope.seal(key(ALIAS), digest, data);
            AtomicFile file = file();
            FileOutputStream stream = file.startWrite();
            try {
                stream.write(encrypted);
                unchanged(this, origin, cookie);
                BINDINGS.authorize(binding, scope, digest, System.currentTimeMillis(), SystemClock.elapsedRealtime());
                file.finishWrite(stream);
            } catch (Exception failure) {
                file.failWrite(stream);
                throw failure;
            }
            call.resolve(new JSObject());
        });
    }

    @PluginMethod public void clear(PluginCall call) {
        run(STORAGE, call, () -> {
            if (call.getData().length() != 0) throw new IllegalArgumentException();
            ChatPushPlugin.checkSession(getContext(), trustedOrigin(this));
            BINDINGS.invalidate();
            delete();
            call.resolve(new JSObject());
        });
    }
}
