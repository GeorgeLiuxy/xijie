package app.elysium.figma.dev;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import javax.crypto.BadPaddingException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import app.elysium.figma.dev.OfflineCacheScope.Kind;

/** Run with the two scope classes on a host JDK. Does not require an Android runtime. */
public final class OfflineCacheScopeTest {
    private interface Action { void run() throws Exception; }
    private static void denied(Action action) throws Exception {
        try { action.run(); }
        catch (SecurityException | IllegalArgumentException | BadPaddingException expected) { return; }
        throw new AssertionError("Expected a denied operation");
    }
    private static void check(boolean ok) { if (!ok) throw new AssertionError(); }

    public static void main(String[] args) throws Exception {
        String user = "52f4eec4-c7ca-4b68-a6bf-d31044e37302";
        String id = "8ef73406-12ef-4baa-84a0-820d4d616d69";
        long now = 1_800_000_000_000L, end = now + 20 * 86_400_000L;
        OfflineHomeScope owner = new OfflineHomeScope(user, id, end);
        OfflineHomeScope other = new OfflineHomeScope(id, user, end);
        byte[] cookie = OfflineHomeScope.digest("https://app.example", "synthetic-a");
        byte[] changed = OfflineHomeScope.digest("https://app.example", "synthetic-b");
        OfflineHomeScope.Bindings binding = new OfflineHomeScope.Bindings();
        OfflineCacheScope cache = new OfflineCacheScope();
        denied(() -> cache.authorize(user, id, cookie, false, binding, now, 1));
        String namespace = cache.restore(owner, cookie);
        check(namespace.matches("[a-f0-9]{64}"));
        check(cache.authorize(user, id, cookie, false, binding, now, 1).equals(namespace));
        denied(() -> cache.authorize(user, id, cookie, true, binding, now, 1));
        denied(() -> cache.authorize(user, id, changed, false, binding, now, 1));
        denied(() -> cache.authorize(user, user, cookie, false, binding, now, 1));
        denied(() -> cache.authorize(id, id, cookie, false, binding, now, 1));
        denied(() -> cache.authorize(user, id, cookie, false, binding, end, 1));
        binding.bind(binding.invalidate(), owner, cookie, 100);
        check(cache.authorize(user, id, cookie, true, binding, now, 101).equals(namespace));
        denied(() -> cache.authorize(user, id, cookie, true, binding, now, 900100));

        String first = cache.slot(Kind.THREAD, id), photo = cache.slot(Kind.IMAGE, id);
        check(first.matches("[a-f0-9]{64}") && !first.equals(photo));
        denied(() -> cache.slot(Kind.THREAD, ""));
        denied(() -> cache.slot(Kind.IMAGE, "a\nb"));
        denied(() -> cache.slot(Kind.IMAGE, "🍊".repeat(257)));
        denied(() -> Kind.parse("profile"));
        check(Kind.THREAD.fresh(now, now + 14 * 86_400_000L - 1));
        check(!Kind.THREAD.fresh(now, now + 14 * 86_400_000L));
        check(!Kind.IMAGE.fresh(now, now + 48 * 3_600_000L));
        check(!Kind.IMAGE.fresh(now + 1, now));

        byte[] bytes = "This text is synthetic.".getBytes(StandardCharsets.UTF_8);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] aad = cache.aad(Kind.THREAD, first, now);
        byte[] encrypted = OfflineHomeScope.seal(key, aad, bytes, Kind.THREAD.maxBytes);
        check(!Arrays.equals(encrypted, OfflineHomeScope.seal(key, aad, bytes, Kind.THREAD.maxBytes)));
        check(Arrays.equals(bytes, OfflineHomeScope.openBytes(key, aad, encrypted, Kind.THREAD.maxBytes)));
        denied(() -> OfflineHomeScope.openBytes(key, cache.aad(Kind.THREAD, first, now+1), encrypted, Kind.THREAD.maxBytes));
        denied(() -> OfflineHomeScope.openBytes(key, cache.aad(Kind.IMAGE, photo, now), encrypted, Kind.IMAGE.maxBytes));
        denied(() -> OfflineHomeScope.openBytes(key, cache.aad(Kind.THREAD, photo, now), encrypted, Kind.THREAD.maxBytes));
        denied(() -> OfflineHomeScope.seal(key, aad, new byte[Kind.IMAGE.maxBytes + 1], Kind.IMAGE.maxBytes));
        encrypted[13] ^= 1;
        denied(() -> OfflineHomeScope.openBytes(key, aad, encrypted, Kind.THREAD.maxBytes));

        String a = cache.token(Kind.THREAD, first), b = cache.token(Kind.IMAGE, photo);
        check(namespace.equals(cache.restore(owner, cookie)));
        cache.check(Kind.THREAD, first, a);
        denied(() -> cache.check(Kind.THREAD, first, b));
        cache.clear(Kind.IMAGE);
        denied(() -> cache.check(Kind.IMAGE, photo, b));
        cache.check(Kind.THREAD, first, a);
        cache.remove(Kind.THREAD, first);
        denied(() -> cache.check(Kind.THREAD, first, a));
        String c = cache.token(Kind.THREAD, first);
        check(!c.equals(a));
        check(!namespace.equals(cache.restore(other, cookie)));
        check(!first.equals(cache.slot(Kind.THREAD, id)));
        denied(() -> cache.check(Kind.THREAD, first, c));
        check(!namespace.equals(cache.restore(owner, changed)));
        check(!first.equals(cache.slot(Kind.THREAD, id)));
        cache.restore(owner, cookie);
        String d = cache.token(Kind.THREAD, first);
        cache.forget();
        cache.restore(owner, cookie);
        denied(() -> cache.check(Kind.THREAD, first, d));
        cache.clear(null);
        System.out.println("OfflineCacheScope checks passed");
    }
}
