package app.elysium.figma.dev;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.CookieManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.TaskCompletionSource;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.json.JSONObject;

@CapacitorPlugin(name = "ChatPush", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public final class ChatPushPlugin extends Plugin {
    private static final Executor NETWORK = Executors.newSingleThreadExecutor();
    private static final Executor FIREBASE = Executors.newSingleThreadExecutor();
    private static final ScheduledExecutorService DEADLINES = Executors.newSingleThreadScheduledExecutor();
    private static volatile ChatPushPlugin foreground;
    private static boolean initialized;
    private static long nextRefreshAt;
    private Request requesting;
    private record Request(PluginCall call, String origin, String cookie, long generation, OfflineHomeScope owner) {}
    private interface Work { void run() throws Exception; }

    private static void run(Executor executor, PluginCall call, Work work) {
        executor.execute(() -> {
            try { work.run(); }
            catch (Exception unavailable) {
                if (call != null) call.reject("Notifications unavailable.", "CHAT_PUSH_UNAVAILABLE");
            }
        });
    }

    static boolean visible() { return foreground != null; }

    static void checkSession(Context context, String origin) {
        // An offline-data clear can also mean preferences changed. Only a missing,
        // changed or expired session invalidates an otherwise active push binding.
        run(ChatPushStore.SERIAL, null, () -> new ChatPushStore(context, origin));
    }

    private static void changed() {
        ChatPushPlugin plugin = foreground;
        if (plugin != null) plugin.getBridge().triggerWindowJSEvent("xijie:push-changed");
    }

    @Override protected void handleOnStart() {
        foreground = this;
        ChatPushService.cancel(getContext());
    }

    @Override protected void handleOnStop() {
        if (foreground == this) foreground = null;
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        String nonce = intent.getStringExtra(ChatPushService.TAP);
        if (!ChatPushState.randomId(nonce)) return;
        intent.removeExtra(ChatPushService.TAP);
        run(ChatPushStore.SERIAL, null, () -> {
            ChatPushStore store = ChatPushStore.background(getContext());
            if (store.state == null || !store.state.tap(nonce)) return;
            store.save();
            ChatPushService.cancel(getContext());
            // onNewIntent can run before handleOnStart on a warm notification tap.
            getBridge().triggerWindowJSEvent("xijie:push-changed");
        });
    }

    private ChatPushStore checked(PluginCall call) throws Exception {
        String origin = OfflineHomePlugin.trustedOrigin(this);
        ChatPushStore store = new ChatPushStore(getContext(), origin);
        OfflineHomeScope caller = new OfflineHomeScope(call.getData().opt("accountId"), call.getData().opt("sessionId"), 0);
        if (store.state != null && (!caller.accountId.equals(store.state.owner.accountId)
            || !caller.sessionId.equals(store.state.owner.sessionId))) throw new SecurityException();
        return store;
    }

    private boolean available() {
        return GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(getContext()) == ConnectionResult.SUCCESS;
    }

    private String permission() {
        if (ChatPushService.allowed(getContext())) return "granted";
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) return "prompt";
        return "denied";
    }

    private JSObject status(ChatPushStore store, boolean enabling) throws Exception {
        boolean ready = available();
        String permission = permission();
        JSObject result = new JSObject().put("available", ready).put("permission", permission);
        ChatPushState state = store.state;
        if (state != null && (enabling || !state.bindingId.isEmpty())) {
            // Keep the random installation handle available for server-side unbind after
            // OS permission revocation or loss of Google Play services. Never return the token then.
            result.put("installationId", store.installationId());
            if (!state.bindingId.isEmpty()) result.put("bindingId", state.bindingId);
            if (ready && "granted".equals(permission)) {
                result.put("token", state.token);
                if (state.tokenChanged) result.put("tokenChanged", true);
                if (!enabling && SystemClock.elapsedRealtime() >= nextRefreshAt) {
                    // Only a still-authorized, explicitly opted-in user refreshes the SDK token.
                    nextRefreshAt = SystemClock.elapsedRealtime() + 60_000;
                    long generation = ChatPushStore.generation;
                    token().addOnSuccessListener(ChatPushStore.SERIAL, value -> {
                        try {
                            if (generation != ChatPushStore.generation) return;
                            ChatPushStore current = ChatPushStore.background(getContext());
                            if (current.state != null && state.owner.matches(current.state.owner)
                                && current.state.token.equals(state.token)) {
                                refresh(current, value);
                                nextRefreshAt = SystemClock.elapsedRealtime() + 3_600_000;
                            }
                        } catch (Exception ignored) { /* No fallback across a session change. */ }
                    });
                }
            }
            OfflineHomePlugin.unchanged(this, store.origin, store.cookie);
        }
        return result;
    }

    @PluginMethod public void status(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> call.resolve(status(checked(call), false)));
    }

    // This backend addresses FCM registration tokens, not Firebase installation IDs.
    @SuppressWarnings("deprecation")
    private Task<String> token() {
        // Start only after the permission decision. Both SDK initialization and the
        // registration RPC can stall. Neither may block status, logout or this timer.
        Context context = getContext().getApplicationContext();
        TaskCompletionSource<String> result = new TaskCompletionSource<>();
        var timeout = DEADLINES.schedule(() -> result.trySetException(new TimeoutException()), 30, TimeUnit.SECONDS);
        FIREBASE.execute(() -> {
            if (result.getTask().isComplete()) return;
            try {
                if (!initialized) {
                    FirebaseApp.initializeApp(context, new FirebaseOptions.Builder()
                        .setProjectId(BuildConfig.FCM_PROJECT_ID).setApplicationId(BuildConfig.FCM_APP_ID)
                        .setGcmSenderId(BuildConfig.FCM_SENDER_ID).setApiKey(BuildConfig.FCM_API_KEY).build());
                    initialized = true;
                }
                if (result.getTask().isComplete()) return;
                FirebaseMessaging.getInstance().getToken().addOnCompleteListener(FIREBASE, task -> {
                    // getToken itself cannot be cancelled. A late result cannot complete the bridge twice.
                    if (task.isSuccessful()) result.trySetResult(task.getResult());
                    else result.trySetException(new IllegalStateException());
                    timeout.cancel(false);
                });
            } catch (RuntimeException unavailable) {
                result.trySetException(new IllegalStateException());
                timeout.cancel(false);
            }
        });
        return result.getTask();
    }

    static void refresh(ChatPushStore store, String token) throws Exception {
        if (store.state != null && store.state.refresh(token)) {
            store.save();
            changed();
        }
    }

    @Override @PluginMethod public void requestPermissions(PluginCall call) { call.unavailable(); }

    @PluginMethod public void settings(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            if (checked(call).cookie == null || !"denied".equals(permission())) throw new SecurityException();
            WindowSurfacePlugin.openSettings(this, call, true);
        });
    }

    @PluginMethod public void enable(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            ChatPushStore store = checked(call);
            if (!available()) { call.resolve(status(store, false)); return; }
            if (store.cookie == null || requesting != null) throw new SecurityException();
            String account = call.getString("accountId"), session = call.getString("sessionId");
            long attempt = ++ChatPushStore.generation;
            run(NETWORK, call, () -> {
                JSONObject current = OfflineHomePlugin.currentSession(store.origin, store.cookie, session);
                OfflineHomeScope owner = ChatPushState.verify(account, session, current.opt("accountId"), current.opt("id"),
                    current.getString("expiresAt"), System.currentTimeMillis());
                CookieManager.getInstance().flush();
                Request request = new Request(call, store.origin, store.cookie, attempt, owner);
                run(ChatPushStore.SERIAL, call, () -> {
                    check(request);
                    if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
                        requesting = request;
                        getBridge().executeOnMainThread(() -> requestPermissionForAlias("notifications", call, "authorized"));
                    } else {
                        register(request);
                    }
                });
            });
        });
    }

    private void check(Request request) throws Exception {
        if (request.generation != ChatPushStore.generation || request.owner.expiresAt <= System.currentTimeMillis()) {
            throw new SecurityException();
        }
        OfflineHomePlugin.unchanged(this, request.origin, request.cookie);
    }

    @PermissionCallback private void authorized(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            Request request = requesting;
            if (request == null || request.call != call) throw new SecurityException();
            requesting = null;
            register(request);
        });
    }

    private void register(Request request) throws Exception {
        check(request);
        PluginCall call = request.call;
        if (!"granted".equals(permission())) { call.resolve(status(checked(call), false)); return; }
        token().addOnCompleteListener(ChatPushStore.SERIAL, task -> run(ChatPushStore.SERIAL, call, () -> {
            if (!task.isSuccessful()) {
                if (request.generation == ChatPushStore.generation) ChatPushStore.generation++;
                call.reject("Notifications unavailable.",
                    task.getException() instanceof TimeoutException ? "CHAT_PUSH_TIMEOUT" : "CHAT_PUSH_UNAVAILABLE");
                return;
            }
            check(request);
            ChatPushStore store = checked(call);
            if (request.generation != ChatPushStore.generation || store.cookie == null
                || !store.cookie.equals(request.cookie) || !"granted".equals(permission())) {
                throw new SecurityException();
            }
            if (store.state == null) store.state = new ChatPushState(request.owner, task.getResult());
            else store.state.refresh(task.getResult());
            store.save();
            nextRefreshAt = SystemClock.elapsedRealtime() + 3_600_000;
            call.resolve(status(store, true));
        }));
    }

    @PluginMethod public void bind(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            ChatPushStore store = checked(call);
            if (store.state == null || !"granted".equals(permission())) throw new SecurityException();
            store.state.bind(call.getString("bindingId"), call.getString("token"));
            store.save();
            call.resolve(new JSObject());
        });
    }

    @PluginMethod public void disable(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            checked(call).erase();
            call.resolve(new JSObject());
        });
    }

    @PluginMethod public void clear(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            checked(call);
            ChatPushService.cancel(getContext());
            call.resolve(new JSObject());
        });
    }

    @PluginMethod public void consume(PluginCall call) {
        run(ChatPushStore.SERIAL, call, () -> {
            ChatPushStore store = checked(call);
            JSObject result = new JSObject();
            if (store.state != null && !store.state.pending.isEmpty()) {
                result.put("bindingId", store.state.bindingId).put("deliveryId", store.state.pending);
                store.state.pending = "";
                store.save();
                OfflineHomePlugin.unchanged(this, store.origin, store.cookie);
            }
            call.resolve(result);
        });
    }
}
