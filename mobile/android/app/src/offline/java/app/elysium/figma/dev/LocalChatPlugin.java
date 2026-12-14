package app.elysium.figma.dev;

import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import dev.ffmpegkit.llama.LlamaJNI;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/** ARM64 bundled preview only. Runs a fresh Qwen turn without a network fallback. */
@CapacitorPlugin(name = "LocalChat")
public final class LocalChatPlugin extends Plugin {
    private static final String SHA256 = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db";
    private static final long MODEL_BYTES = 491400032L;
    private static final String UNAVAILABLE = "LOCAL_CHAT_UNAVAILABLE";
    // llama-android 0.1.1 initializes a process-global backend. Serialize even across Activity recreation.
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean BUSY = new AtomicBoolean();
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable reclaim = () -> WORKER.execute(this::release);
    private volatile boolean destroyed;
    private volatile boolean stopped;
    private long handle; // Accessed only by WORKER.

    @PluginMethod
    public void reply(PluginCall call) {
        String prompt = call.getString("prompt");
        if (destroyed || !BuildConfig.BUNDLED_PREVIEW || !BuildConfig.LOCAL_CHAT) {
            call.reject(UNAVAILABLE, UNAVAILABLE);
            return;
        }
        if (prompt == null || prompt.trim().isEmpty() || prompt.length() > 900) {
            call.reject("INVALID_PROMPT", "INVALID_PROMPT");
            return;
        }
        if (!BUSY.compareAndSet(false, true)) {
            call.reject("LOCAL_CHAT_BUSY", "LOCAL_CHAT_BUSY");
            return;
        }
        timer.removeCallbacks(reclaim);
        AtomicBoolean settled = new AtomicBoolean();
        Runnable expiry = () -> {
            if (settled.compareAndSet(false, true) && !destroyed) {
                call.reject("LOCAL_CHAT_TIMEOUT", "LOCAL_CHAT_TIMEOUT");
            }
        };
        timer.postDelayed(expiry, 35_000);
        WORKER.execute(() -> {
            try {
                if (destroyed || settled.get()) return;
                if (handle == 0) {
                    File model = modelFile();
                    handle = LlamaJNI.INSTANCE.nativeLoadModel(model.getAbsolutePath(), 2048, 4, 0);
                    if (handle == 0) throw new IOException("Model unavailable");
                }
                if (destroyed || settled.get()) return;
                String text = complete(prompt);
                if (!destroyed && settled.compareAndSet(false, true)) call.resolve(new JSObject().put("text", text));
            } catch (Exception | LinkageError | OutOfMemoryError error) {
                if (!destroyed && settled.compareAndSet(false, true)) call.reject(UNAVAILABLE, UNAVAILABLE);
            } finally {
                // No interrupt support in this JNI. Keep the lock until it really finishes after timeout.
                timer.removeCallbacks(expiry);
                BUSY.set(false);
                if (destroyed || stopped) release();
                else timer.postDelayed(reclaim, 60_000);
            }
        });
    }

    private String complete(String input) throws Exception {
        // The pinned bridge uses GetStringUTFChars and parses ChatML markers.
        // Keep control tokens out of the payload and stay under its native batch limit.
        String prompt = input.replace("<|", "＜|").replace('\0', ' ').replaceAll("[\\x{10000}-\\x{10FFFF}]", " ");
        if (prompt.getBytes(StandardCharsets.UTF_8).length > 1800) {
            prompt = prompt.substring(0, 190) + "…" + prompt.substring(prompt.length() - 390);
        }
        // nativeComplete clears the KV cache and applies the GGUF chat template on each turn.
        String system = "";
        int line = prompt.indexOf('\n');
        if (line > 0 && (prompt.startsWith("你在模拟一段日常私聊") || prompt.startsWith("Role-play a friendly chat as "))) {
            system = prompt.substring(0, line);
            prompt = prompt.substring(line + 1);
        }
        String raw = LlamaJNI.INSTANCE.nativeComplete(handle, prompt, system, 90, 0.55f, 0.85f, 30, -1);
        JSONObject result = new JSONObject(raw);
        String text = result.optString("text", "").trim();
        if (result.has("error") || text.isEmpty() || text.contains("<|") || text.contains("<think>")) {
            throw new IOException("No valid completion");
        }
        if (result.optInt("tokensGenerated") >= 90) {
            int end = -1;
            for (int i = 0; i < text.length(); i++) {
                if ("。！？.!?".indexOf(text.charAt(i)) >= 0) end = i;
            }
            if (end >= 0) text = text.substring(0, end + 1);
        }
        return text;
    }

    // llama.cpp needs a real file path for mmap. Install once, outside backups, with an atomic rename.
    private File modelFile() throws Exception {
        File dir = getContext().getNoBackupFilesDir();
        File model = new File(dir, "qwen-" + SHA256.substring(0, 16) + ".gguf");
        if (model.isFile() && model.length() == MODEL_BYTES) return model;
        File temp = new File(dir, model.getName() + ".partial");
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream in = getContext().getAssets().open("offline/chat/qwen.gguf");
                 FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buffer = new byte[256 * 1024];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    digest.update(buffer, 0, count);
                    out.write(buffer, 0, count);
                }
                out.getFD().sync();
            }
            if (temp.length() != MODEL_BYTES || !new java.math.BigInteger(1, digest.digest()).toString(16).equals(SHA256)
                    || !temp.renameTo(model)) throw new IOException("Model installation failed");
            return model;
        } finally {
            if (temp.exists()) temp.delete();
        }
    }

    private void release() {
        if (handle != 0) {
            LlamaJNI.INSTANCE.nativeReleaseModel(handle);
            handle = 0;
        }
    }

    @Override protected void handleOnStart() { stopped = false; }
    @Override protected void handleOnStop() {
        stopped = true;
        timer.removeCallbacks(reclaim);
        reclaim.run();
    }
    @Override protected void handleOnDestroy() {
        destroyed = true;
        timer.removeCallbacksAndMessages(null);
        reclaim.run();
    }
}
