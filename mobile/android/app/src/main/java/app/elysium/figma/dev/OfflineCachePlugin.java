package app.elysium.figma.dev;

import android.content.Context;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;
import app.elysium.figma.dev.OfflineCacheScope.Kind;

/** Optional private storage. This bridge never grants a service permission or fetches a URL. */
@CapacitorPlugin(name = "OfflineCache")
public final class OfflineCachePlugin extends Plugin {
    private static final OfflineCacheScope SCOPE = new OfflineCacheScope();
    private static final OfflineCacheStore STORE = new OfflineCacheStore();
    private static final AtomicInteger PENDING = new AtomicInteger();
    private enum Operation { READ, WRITE, REMOVE, CLEAR }

    // These two entry points are native-only. A JS caller cannot assert its own binding.
    static void restore(Context context, OfflineHomeScope verified, byte[] digest) {
        try {
            STORE.adopt(context, SCOPE.restore(verified, digest));
        } catch (Exception unavailable) {
            // Failure of this optional store must never prevent the home screen opening.
            SCOPE.forget();
        }
    }

    static void erase(Context context) throws Exception {
        SCOPE.forget();
        STORE.erase(context);
    }

    private static byte[] bytes(Kind kind, String value) throws Exception {
        if (value == null || value.isEmpty()) throw new IllegalArgumentException();
        byte[] result;
        if (kind == Kind.IMAGE) {
            if (value.length() > 4 * ((kind.maxBytes + 2) / 3) || value.length() % 4 != 0)
                throw new IllegalArgumentException();
            result = Base64.decode(value, Base64.NO_WRAP);
            if (!Base64.encodeToString(result, Base64.NO_WRAP).equals(value)) throw new IllegalArgumentException();
        } else {
            if (value.length() > kind.maxBytes) throw new IllegalArgumentException();
            result = value.getBytes(StandardCharsets.UTF_8);
            if (result.length <= kind.maxBytes) new JSONObject(value);
        }
        if (result.length == 0 || result.length > kind.maxBytes) throw new IllegalArgumentException();
        return result;
    }

    private static String authorize(JSONObject data, byte[] digest, boolean online) {
        return SCOPE.authorize(data.opt("accountId"), data.opt("sessionId"), digest, online,
            OfflineHomePlugin.BINDINGS, System.currentTimeMillis(), SystemClock.elapsedRealtime());
    }

    private JSObject execute(Operation op, JSONObject data) throws Exception {
        int fields = op == Operation.CLEAR ? (data.has("kind") ? 3 : 2) : op == Operation.WRITE ? 6 : 4;
        if (data.length() != fields) throw new IllegalArgumentException();
        Kind kind = fields == 2 ? null : Kind.parse(data.opt("kind"));
        String origin = OfflineHomePlugin.trustedOrigin(this);
        String cookie = OfflineHomePlugin.cookie(origin);
        byte[] digest = OfflineHomeScope.digest(origin, cookie);
        // A cold, cookie-authenticated Home snapshot allows text reads only.
        // Images and unsent drafts require the current verified session.
        boolean live = op == Operation.WRITE || (op == Operation.READ && kind.needsLiveRead());
        String owner = authorize(data, digest, live);
        String key = op == Operation.CLEAR ? null : (String) data.opt("key");
        String slot = op == Operation.CLEAR ? null : SCOPE.slot(kind, key);
        boolean thumbnail = OfflineCacheScope.isThumbnail(kind, key);
        if (op == Operation.CLEAR) SCOPE.clear(kind);
        if (op == Operation.REMOVE) SCOPE.remove(kind, slot);
        if (op == Operation.WRITE) SCOPE.check(kind, slot, (String) data.opt("token"));
        STORE.open(getContext(), owner);
        JSObject result = new JSObject();
        if (op == Operation.CLEAR) STORE.clear(kind);
        else if (op == Operation.REMOVE) STORE.remove(kind, slot);
        else if (op == Operation.WRITE) {
            byte[] value = bytes(kind, (String) data.opt("value"));
            if (kind == Kind.DRAFT) {
                JSONObject draft = new JSONObject((String) data.opt("value"));
                if (draft.length() != 4 || !key.equals(draft.opt("personId"))
                    || !data.opt("accountId").equals(draft.opt("accountId"))
                    || !data.opt("sessionId").equals(draft.opt("sessionId"))
                    || !(draft.opt("text") instanceof String) || draft.getString("text").isEmpty()
                    || draft.getString("text").length() > 8192) throw new IllegalArgumentException();
            }
            STORE.write(SCOPE, kind, slot, thumbnail, System.currentTimeMillis(), value, () -> {
                OfflineHomePlugin.unchanged(this, origin, cookie);
                authorize(data, digest, true);
            });
            SCOPE.remove(kind, slot);
            result.put("token", SCOPE.token(kind, slot));
        } else {
            byte[] value = STORE.read(SCOPE, kind, slot, thumbnail, System.currentTimeMillis());
            if (value != null) result.put("value", kind == Kind.IMAGE
                ? Base64.encodeToString(value, Base64.NO_WRAP) : new String(value, StandardCharsets.UTF_8));
            OfflineHomePlugin.unchanged(this, origin, cookie);
            authorize(data, digest, live);
            result.put("token", SCOPE.token(kind, slot));
        }
        return result;
    }

    private static void unavailable(PluginCall call) {
        call.reject("Offline cache unavailable.", "OFFLINE_CACHE_UNAVAILABLE");
    }

    private void enqueue(Operation op, PluginCall call) {
        // Bound outstanding base64 strings. Never drop a privacy invalidation.
        boolean limited = op == Operation.READ || op == Operation.WRITE;
        if (limited && PENDING.incrementAndGet() > 16) {
            PENDING.decrementAndGet();
            unavailable(call);
            return;
        }
        OfflineHomePlugin.STORAGE.execute(() -> {
            try { call.resolve(execute(op, call.getData())); }
            catch (Exception error) { unavailable(call); }
            finally { if (limited) PENDING.decrementAndGet(); }
        });
    }

    @PluginMethod public void read(PluginCall call) { enqueue(Operation.READ, call); }
    @PluginMethod public void write(PluginCall call) { enqueue(Operation.WRITE, call); }
    @PluginMethod public void remove(PluginCall call) { enqueue(Operation.REMOVE, call); }
    @PluginMethod public void clear(PluginCall call) { enqueue(Operation.CLEAR, call); }
}
