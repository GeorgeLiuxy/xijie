package app.elysium.figma.dev;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Only used on OfflineHome's storage executor. No account, session or item ID is a database key. */
final class OfflineCacheScope {
    private static final int MIB = 1024 * 1024;

    enum Kind {
        THREAD("thread", MIB / 2, 64, 12 * MIB, 14),
        IMAGE("image", MIB, 256, 48 * MIB, 2),
        DRAFT("draft", 32 * 1024, 32, MIB, 1);

        final String name;
        final int maxBytes, maxRows, budget;
        final long lifetime;

        Kind(String name, int maxBytes, int maxRows, int budget, int days) {
            this.name = name;
            this.maxBytes = maxBytes;
            this.maxRows = maxRows;
            this.budget = budget;
            this.lifetime = days * 86_400_000L;
        }

        static Kind parse(Object value) {
            for (Kind kind : values()) if (kind.name.equals(value)) return kind;
            throw new IllegalArgumentException();
        }

        boolean needsLiveRead() { return this != THREAD; }

        boolean fresh(long written, long now) {
            return written > 0 && written <= now && now - written < lifetime;
        }
    }

    // This is an eviction hint, not a new bridge kind or a different key.
    // Image read grants, HMAC slots, authenticated data and clear() stay shared.
    static boolean isThumbnail(Kind kind, String key) {
        String prefix = "photo-v1:", suffix = ":thumb";
        return kind == Kind.IMAGE && key != null && key.startsWith(prefix) && key.endsWith(suffix)
            && key.length() > prefix.length() + suffix.length()
            && key.indexOf(':', prefix.length()) == key.length() - suffix.length();
    }

    /** Consume metadata in thumbnail-first, most recently used order. The
     * protected subset counts against the image total. Full images can use
     * all space not currently occupied by thumbnails, including on upgrade. */
    static final class Quota {
        private final Kind kind;
        private final long now;
        private long remainingBytes, thumbnailBytes = 8L * MIB;
        private int remainingRows, thumbnailRows = 128;

        Quota(Kind kind, long now) {
            this.kind = kind;
            this.now = now;
            this.remainingBytes = kind.budget;
            this.remainingRows = kind.maxRows;
        }

        boolean keep(long written, long sealedBytes, boolean thumbnail) {
            if (!kind.fresh(written, now) || sealedBytes <= 0 || sealedBytes > remainingBytes || remainingRows == 0)
                return false;
            if (thumbnail && kind == Kind.IMAGE) {
                if (sealedBytes > thumbnailBytes || thumbnailRows == 0) return false;
                thumbnailBytes -= sealedBytes;
                thumbnailRows--;
            }
            remainingBytes -= sealedBytes;
            remainingRows--;
            return true;
        }
    }

    private OfflineHomeScope owner;
    private byte[] digest;
    private String namespace;
    private final LinkedHashMap<String,String> tokens = new LinkedHashMap<>(64, 0.75f, true);

    void forget() {
        owner = null;
        digest = null;
        namespace = null;
        tokens.clear();
    }

    String restore(OfflineHomeScope verified, byte[] current) throws Exception {
        if (owner != null && owner.matches(verified) && MessageDigest.isEqual(digest, current)) return namespace;
        forget();
        namespace = hex(mac(current, "offline-cache-v1\n" + verified.accountId + "\n"
            + verified.sessionId + "\n" + verified.expiresAt));
        owner = verified;
        digest = current.clone();
        return namespace;
    }

    String authorize(Object account, Object session, byte[] current, boolean online,
                     OfflineHomeScope.Bindings bindings, long now, long elapsed) {
        if (owner == null || !owner.accountId.equals(account) || !owner.sessionId.equals(session)
            || now >= owner.expiresAt || !MessageDigest.isEqual(digest, current)
            || (online && !bindings.live(owner, current, now, elapsed))) throw new SecurityException();
        return namespace;
    }

    private static byte[] mac(byte[] secret, String value) throws Exception {
        Mac signer = Mac.getInstance("HmacSHA256");
        signer.init(new SecretKeySpec(secret, "HmacSHA256"));
        return signer.doFinal(value.getBytes(StandardCharsets.UTF_8));
    }

    private static String hex(byte[] bytes) {
        final String alphabet = "0123456789abcdef";
        StringBuilder result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(alphabet.charAt((value >>> 4) & 15)).append(alphabet.charAt(value & 15));
        return result.toString();
    }

    String slot(Kind kind, String key) throws Exception {
        if (kind == Kind.DRAFT && (key == null || !key.matches("(?i)[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")))
            throw new IllegalArgumentException();
        if (key == null || key.isEmpty() || key.length() > 1024 || key.getBytes(StandardCharsets.UTF_8).length > 1024)
            throw new IllegalArgumentException();
        for (int i = 0; i < key.length(); i++) {
            char c = key.charAt(i);
            if (Character.isISOControl(c)) throw new IllegalArgumentException();
            if (Character.isSurrogate(c) && (!Character.isHighSurrogate(c) || ++i == key.length()
                || !Character.isLowSurrogate(key.charAt(i)))) throw new IllegalArgumentException();
        }
        return hex(mac(digest, namespace + "\n" + kind.name + "\n" + key));
    }

    byte[] aad(Kind kind, String slot, long written) throws Exception {
        // The timestamp is authenticated so that touching metadata cannot extend the lifetime.
        return mac(digest, "record\n" + namespace + "\n" + kind.name + "\n" + slot + "\n" + written);
    }

    // A request holds a revision while it fetches a page or a photo. Neither an
    // older fetch nor a deleted record can overwrite the next committed version.
    String token(Kind kind, String slot) {
        String key = kind.name + ":" + slot;
        String value = tokens.get(key);
        if (value == null) {
            value = UUID.randomUUID().toString();
            tokens.put(key, value);
            if (tokens.size() > 384) tokens.remove(tokens.keySet().iterator().next());
        }
        return value;
    }

    void check(Kind kind, String slot, String supplied) {
        if (supplied == null || !supplied.equals(tokens.get(kind.name + ":" + slot))) throw new SecurityException();
    }

    void remove(Kind kind, String slot) { tokens.remove(kind.name + ":" + slot); }

    void clear(Kind kind) {
        if (kind == null) tokens.clear();
        else tokens.keySet().removeIf(key -> key.startsWith(kind.name + ":"));
    }
}
