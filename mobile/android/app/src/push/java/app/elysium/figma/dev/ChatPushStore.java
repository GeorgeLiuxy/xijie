package app.elysium.figma.dev;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.util.AtomicFile;
import com.getcapacitor.CapConfig;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** All access from callbacks, the WebView and FCM shares a single writer, even across activity recreation. */
final class ChatPushStore {
    static final ExecutorService SERIAL = Executors.newSingleThreadExecutor();
    static long generation;
    private static final String NAME = "xijie.chat.push.v1";
    private static final int LIMIT = 8192;
    final Context context;
    final String origin, cookie;
    private final AtomicFile file;
    ChatPushState state;

    static ChatPushStore background(Context context) throws Exception {
        CapConfig config = CapConfig.loadDefault(context);
        if (config.isLoggingEnabled()) throw new SecurityException();
        boolean debug = (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        return new ChatPushStore(context, OfflineHomeScope.origin(config.getServerUrl(), debug, true));
    }

    ChatPushStore(Context context, String origin) throws Exception {
        this.context = context.getApplicationContext();
        this.origin = origin;
        cookie = OfflineHomePlugin.cookie(origin);
        file = file(NAME);
        try {
            byte[] encrypted = file.readFully();
            byte[] bytes = OfflineHomeScope.openBytes(OfflineHomePlugin.key(NAME), digest(), encrypted, LIMIT);
            state = ChatPushState.decode(bytes, System.currentTimeMillis());
        } catch (FileNotFoundException absent) {
            // No prior opt-in.
        } catch (Exception stale) {
            erase();
        }
    }

    private AtomicFile file(String name) {
        File directory = context.getNoBackupFilesDir();
        if (directory == null) throw new IllegalStateException();
        return new AtomicFile(new File(directory, name));
    }

    private byte[] digest() throws Exception {
        return OfflineHomeScope.digest(origin + "\n" + BuildConfig.FCM_APP_ID, cookie);
    }

    String installationId() throws Exception {
        AtomicFile installation = file(NAME + ".installation");
        try {
            String id = new String(installation.readFully(), StandardCharsets.US_ASCII);
            if (ChatPushState.randomId(id)) return id;
        } catch (FileNotFoundException absent) {
            // Random per installation. No hardware, advertising, app or account identifiers.
        }
        String id = UUID.randomUUID().toString();
        write(installation, id.getBytes(StandardCharsets.US_ASCII));
        return id;
    }

    void save() throws Exception {
        byte[] data = OfflineHomeScope.seal(OfflineHomePlugin.key(NAME), digest(), state.encode(), LIMIT);
        if (!cookie.equals(OfflineHomePlugin.cookie(origin)) || state.owner.expiresAt <= System.currentTimeMillis()) {
            erase();
            throw new SecurityException();
        }
        write(file, data);
    }

    private static void write(AtomicFile file, byte[] data) throws Exception {
        FileOutputStream out = file.startWrite();
        try {
            out.write(data);
            file.finishWrite(out);
        } catch (Exception failure) {
            file.failWrite(out);
            throw failure;
        }
    }

    void erase() {
        generation++;
        state = null;
        file.delete();
        ChatPushService.cancel(context);
        if (file.getBaseFile().exists()) throw new IllegalStateException();
    }
}
