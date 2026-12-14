package app.elysium.figma.dev;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** The cookie is only used for the native check and to authenticate ciphertext, never persisted here. */
final class OfflineHomeScope {
    static final int MAX_BYTES = 512 * 1024;
    static final int IV_BYTES = 12, TAG_BYTES = 16;
    static final int MAX_FILE_BYTES = MAX_BYTES + IV_BYTES + TAG_BYTES;
    private static final String ID = "(?i)[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
    final String accountId, sessionId;
    final long expiresAt;

    OfflineHomeScope(Object account, Object session, Object expiry) {
        if (!(account instanceof String) || !((String) account).matches(ID)
            || !(session instanceof String) || !((String) session).matches(ID)
            || !(expiry instanceof Long || expiry instanceof Integer)) throw new IllegalArgumentException();
        accountId = (String) account;
        sessionId = (String) session;
        expiresAt = ((Number) expiry).longValue();
    }

    boolean matches(OfflineHomeScope other) {
        return accountId.equals(other.accountId) && sessionId.equals(other.sessionId) && expiresAt == other.expiresAt;
    }

    boolean verifiedBy(Object account, Object session, Object expiry) {
        // Match the identity service's Date.toISOString() exactly, including on Android 7.
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        return accountId.equals(account) && sessionId.equals(session) && iso.format(new Date(expiresAt)).equals(expiry);
    }

    static String origin(String url, boolean debug, boolean configuration) throws Exception {
        URI uri = new URI(url);
        boolean secure = "https".equals(uri.getScheme());
        int port = uri.getPort();
        boolean loopback = debug && "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost()) && port > 0;
        if ((!secure && !loopback) || port == 0 || port > 65535 || uri.getHost() == null || uri.getRawUserInfo() != null
            || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))
            || configuration && (uri.getRawQuery() != null || uri.getRawFragment() != null)) throw new SecurityException();
        return new URI(uri.getScheme(), null, uri.getHost().toLowerCase(Locale.ROOT), secure && port == 443 ? -1 : port, null, null, null).toASCIIString();
    }

    static String cookie(String origin, String header) {
        if (header == null || header.length() > 16384 || header.contains("\r") || header.contains("\n")) return null;
        String prefix = origin.startsWith("https://") ? "__Host-xijie_session=" : "xijie_dev_session=";
        String found = null;
        for (String pair : header.split(";")) {
            pair = pair.trim();
            if (!pair.startsWith(prefix)) continue;
            if (found != null || !pair.substring(prefix.length()).matches("[A-Za-z0-9_-]{43}")) return null;
            found = pair;
        }
        return found;
    }

    static byte[] digest(String origin, String cookie) throws Exception {
        if (cookie == null) throw new SecurityException();
        return MessageDigest.getInstance("SHA-256").digest((origin + "\n" + cookie).getBytes(StandardCharsets.UTF_8));
    }

    static byte[] seal(SecretKey key, byte[] digest, byte[] snapshot) throws Exception {
        return seal(key, digest, snapshot, MAX_BYTES);
    }

    static byte[] seal(SecretKey key, byte[] digest, byte[] snapshot, int limit) throws Exception {
        if (snapshot.length > limit) throw new IllegalArgumentException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(digest);
        byte[] iv = cipher.getIV(), encrypted = cipher.doFinal(snapshot);
        if (iv.length != IV_BYTES || encrypted.length != snapshot.length + TAG_BYTES) throw new SecurityException();
        byte[] output = new byte[IV_BYTES + encrypted.length];
        System.arraycopy(iv, 0, output, 0, IV_BYTES);
        System.arraycopy(encrypted, 0, output, IV_BYTES, encrypted.length);
        return output;
    }

    static String open(SecretKey key, byte[] digest, byte[] bytes) throws Exception {
        return new String(openBytes(key, digest, bytes, MAX_BYTES), StandardCharsets.UTF_8);
    }

    static byte[] openBytes(SecretKey key, byte[] digest, byte[] bytes, int limit) throws Exception {
        if (bytes.length < IV_BYTES + TAG_BYTES || bytes.length - IV_BYTES - TAG_BYTES > limit) throw new IllegalArgumentException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BYTES * 8, bytes, 0, IV_BYTES));
        cipher.updateAAD(digest);
        return cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES);
    }

    /** All access is serialized by the storage executor. Even an in-flight verification dies on clear. */
    static final class Bindings {
        private long generation, deadline;
        private String token;
        private byte[] digest;
        private OfflineHomeScope owner;

        long invalidate() {
            token = null;
            digest = null;
            owner = null;
            return ++generation;
        }

        void check(long attempt) {
            if (generation != attempt) throw new SecurityException();
        }

        String bind(long attempt, OfflineHomeScope scope, byte[] current, long elapsed) {
            check(attempt);
            owner = scope;
            deadline = elapsed + 15 * 60_000;
            digest = current;
            token = UUID.randomUUID().toString();
            return token;
        }

        void authorize(String supplied, OfflineHomeScope snapshot, byte[] current, long now, long elapsed) {
            if (token == null || !token.equals(supplied) || !live(snapshot, current, now, elapsed)) throw new SecurityException();
        }

        boolean live(OfflineHomeScope scope, byte[] current, long now, long elapsed) {
            return token != null && elapsed < deadline && now < owner.expiresAt &&
                owner.matches(scope) && MessageDigest.isEqual(digest, current);
        }
    }
}
