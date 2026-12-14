package app.elysium.figma.dev;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;

/** One completed Kokoro utterance, at most 2 MiB of PCM (about 21 s at 24 kHz). */
final class SpeechReplay {
    static final long TTL_MS = 90_000L;
    static final int MAX_SAMPLES = 2 * 1024 * 1024 / Float.BYTES;
    private static final String PUBLIC_PREVIEW = "你回来啦。今天过得怎么样？坐一会儿，慢慢跟我说。";
    private final byte[] key;
    private final List<GeneratedAudio> parts = new ArrayList<>();
    private int remaining = MAX_SAMPLES;
    private long completedAt = -1;

    SpeechReplay(byte[] key) { this.key = key; }

    // Call only after checking the reference store. Keep neither the text nor the account name.
    static byte[] key(String referenceKey, String scope, String text, String lang, String voice, String timbre) {
        if (scope != null && (scope.trim().isEmpty() || scope.length() > 512 || "login.undefined".equals(scope))) return null;
        if (referenceKey == null && scope == null && !PUBLIC_PREVIEW.equals(text)) return null;
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            for (String value : new String[]{referenceKey, scope, text, lang, voice, timbre}) {
                // Length-prefixed UTF-16 preserves exact JS strings, including embedded separators.
                int n = value == null ? -1 : value.length();
                if (n > 65534) return null;
                digest.update((byte) (n >>> 8));
                digest.update((byte) n);
                for (int i = 0; i < n; i++) {
                    digest.update((byte) (value.charAt(i) >>> 8));
                    digest.update((byte) value.charAt(i));
                }
            }
            return digest.digest();
        } catch (NoSuchAlgorithmException unavailable) {
            return null;
        }
    }

    // The worker owns a pending take. Publication is conditional on successful playback
    // of every part, and happens on the main thread while the request is still active.
    boolean append(GeneratedAudio audio) {
        if (completedAt >= 0 || remaining < 0) return false;
        remaining -= audio.getSamples().length;
        if (remaining < 0) {
            parts.clear();
            return false;
        }
        parts.add(audio);
        return true;
    }

    boolean complete(long now) {
        if (completedAt >= 0 || parts.isEmpty() || remaining < 0) return false;
        completedAt = now;
        return true;
    }

    List<GeneratedAudio> lookup(byte[] requested, long now) {
        return completedAt >= 0 && now >= completedAt && now - completedAt < TTL_MS
                && requested != null && MessageDigest.isEqual(key, requested) ? parts : null;
    }
}
