package app.elysium.figma.dev;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import javax.crypto.BadPaddingException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** Run this main with OfflineHomeScope.java on a host JDK, without an Android emulator. */
public final class OfflineHomeScopeTest {
    private interface Action { void run() throws Exception; }
    private static void denied(Action action) throws Exception {
        try { action.run(); }
        catch (SecurityException | IllegalArgumentException | BadPaddingException expected) { return; }
        throw new AssertionError("Unexpected access");
    }
    private static void check(boolean result) { if (!result) throw new AssertionError(); }

    public static void main(String[] args) throws Exception {
        String origin = OfflineHomeScope.origin("https://APP.example:443/", false, true);
        check(origin.equals("https://app.example"));
        check(origin.equals(OfflineHomeScope.origin(origin + "/?welcome=1#home", false, false)));
        check(!origin.equals(OfflineHomeScope.origin(origin + ":444/", false, false)));
        check(!origin.equals(OfflineHomeScope.origin(origin + ".example/", false, false)));
        denied(() -> OfflineHomeScope.origin(origin + "/invite/abc", false, false));
        denied(() -> OfflineHomeScope.origin(origin + "/%2F", false, false));
        denied(() -> OfflineHomeScope.origin("https://someone@app.example/", false, false));
        denied(() -> OfflineHomeScope.origin("http://127.0.0.1:5174", false, true));
        denied(() -> OfflineHomeScope.origin("http://app.example:5174", true, true));
        String usb = OfflineHomeScope.origin("http://127.0.0.1:5174", true, true);
        String name = "__Host-xijie_session=", proof = "a".repeat(43);
        String cookie = name + proof, debug = "xijie_dev_session=" + proof;
        check(cookie.equals(OfflineHomeScope.cookie(origin, "lang=zh; " + cookie + "; misc=true")));
        check(debug.equals(OfflineHomeScope.cookie(usb, debug)));
        for (String bad : new String[] { null, debug, name, cookie + "; " + cookie, cookie + "\n", cookie + "z", "other_" + cookie }) {
            check(OfflineHomeScope.cookie(origin, bad) == null);
        }

        byte[] current = OfflineHomeScope.digest(origin, cookie);
        byte[] switched = OfflineHomeScope.digest(origin, name + "b".repeat(43));
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] text = "真实的最近列表".getBytes(StandardCharsets.UTF_8);
        byte[] stored = OfflineHomeScope.seal(key, current, text);
        check(!Arrays.equals(stored, OfflineHomeScope.seal(key, current, text)));
        check(Arrays.equals(text, OfflineHomeScope.open(key, current, stored).getBytes(StandardCharsets.UTF_8)));
        denied(() -> OfflineHomeScope.open(key, switched, stored));
        denied(() -> OfflineHomeScope.open(key, OfflineHomeScope.digest(origin + ":444", cookie), stored));
        denied(() -> OfflineHomeScope.open(key, current, new byte[11]));
        stored[18] ^= 1;
        denied(() -> OfflineHomeScope.open(key, current, stored));
        check(OfflineHomeScope.seal(key, current, new byte[512 * 1024]).length == OfflineHomeScope.MAX_FILE_BYTES);
        denied(() -> OfflineHomeScope.seal(key, current, new byte[512 * 1024 + 1]));

        String account = "a37bb8d5-0093-47b0-a2ad-49a515319c80", session = "09e45382-09aa-4483-8d78-02c316158b1d";
        long expires = 1_893_456_000_001L;
        OfflineHomeScope first = new OfflineHomeScope(account, session, expires);
        OfflineHomeScope second = new OfflineHomeScope(session, account, expires);
        check(first.verifiedBy(account, session, "2030-01-01T00:00:00.001Z"));
        check(!first.verifiedBy(account, session, "2030-01-01T00:00:00.002Z"));
        check(!first.verifiedBy(session, account, "2030-01-01T00:00:00.001Z"));
        denied(() -> new OfflineHomeScope(account, session, "1893456000001"));
        OfflineHomeScope.Bindings state = new OfflineHomeScope.Bindings();
        long attempt = state.invalidate();
        String binding = state.bind(attempt, first, current, 100);
        state.authorize(binding, first, current, expires - 1, 101);
        denied(() -> state.authorize(binding, first, current, expires, 101));
        denied(() -> state.authorize(binding, first, current, expires - 1, 900100));
        denied(() -> state.authorize(binding, first, switched, expires - 1, 101));
        denied(() -> state.authorize(binding, second, current, expires - 1, 101));
        denied(() -> state.authorize(binding, new OfflineHomeScope(account, session, expires + 1), current, expires - 1, 101));
        state.invalidate();
        denied(() -> state.bind(attempt, first, current, 102));
        denied(() -> state.authorize(binding, first, current, expires - 1, 102));
        String replacement = state.bind(state.invalidate(), second, switched, 103);
        denied(() -> state.bind(attempt, first, current, 104));
        denied(() -> state.authorize(binding, first, current, expires - 1, 104));
        state.authorize(replacement, second, switched, expires - 1, 105);
        System.out.println("OfflineHomeScope checks passed");
    }
}
