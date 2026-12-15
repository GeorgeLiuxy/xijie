package app.elysium.figma.dev;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.concurrent.TimeUnit;

public final class ChatPushService extends FirebaseMessagingService {
    private static final int ID = 1738;
    private static final String CHANNEL = "chat_messages_v1";
    static final String TAP = "xijie.chat.notification";

    static void cancel(Context context) {
        context.getSystemService(NotificationManager.class).cancel(ID);
    }

    static boolean allowed(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT < 26) return true;
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    // The SDK otherwise auto-renders notification payloads before onMessageReceived
    // in the background. This app accepts data messages only, including on cold start.
    @Override public void handleIntent(Intent intent) {
        Bundle extras = intent.getExtras();
        if (extras != null) {
            for (String key : extras.keySet()) {
                if (key.startsWith("gcm.n.") || key.startsWith("gcm.notification.")) return;
            }
        }
        super.handleIntent(intent);
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        if (!BuildConfig.FCM_SENDER_ID.equals(message.getFrom()) || message.getNotification() != null) return;
        runInService(() -> {
            ChatPushStore store = ChatPushStore.background(this);
            if (store.state == null || !allowed(this)) return;
            String nonce = store.state.receive(message.getData(), ChatPushPlugin.visible());
            if (nonce == null) return;
            store.save();
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.chat_push_channel),
                    NotificationManager.IMPORTANCE_DEFAULT);
                channel.setLockscreenVisibility(NotificationCompat.VISIBILITY_SECRET);
                manager.createNotificationChannel(channel);
            }
            Intent intent = new Intent(this, MainActivity.class).putExtra(TAP, nonce)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent tap = PendingIntent.getActivity(this, ID, intent,
                PendingIntent.FLAG_CANCEL_CURRENT | PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_ONE_SHOT);
            NotificationCompat.Builder notice = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_chat_push)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(getString(R.string.chat_push_text))
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_SECRET)
                .setAutoCancel(true).setLocalOnly(true).setContentIntent(tap)
                .setTimeoutAfter(Math.min(TimeUnit.HOURS.toMillis(24), Math.max(1, store.state.owner.expiresAt - System.currentTimeMillis())));
            if (ChatPushPlugin.visible() || !store.cookie.equals(OfflineHomePlugin.cookie(store.origin))) return;
            manager.notify(ID, notice.build());
            if (ChatPushPlugin.visible()) cancel(this);
        });
    }

    @Override public void onNewToken(String token) {
        runInService(() -> ChatPushPlugin.refresh(ChatPushStore.background(this), token));
    }

    private interface Work { void run() throws Exception; }

    private void runInService(Work work) {
        // Keep the service callback alive until local work completes. No network wait.
        try {
            ChatPushStore.SERIAL.submit(() -> { work.run(); return null; }).get(6, TimeUnit.SECONDS);
        } catch (Exception ignored) {
            // Invalid messages, expired cookies or missing permissions cannot generate a fallback notification.
        }
    }
}
