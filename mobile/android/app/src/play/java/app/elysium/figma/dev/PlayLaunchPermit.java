package app.elysium.figma.dev;

import java.security.MessageDigest;
import java.util.UUID;

/** A single quote for the JS round trip after Play returns product details. Main looper only. */
final class PlayLaunchPermit<T> {
    static final long LIFETIME_MS = 15000;
    private String id, account, micros;
    private byte[] session;
    private long issued;
    private T quote;

    String issue(T quote, String account, String micros, byte[] session, long elapsed) {
        this.quote = quote;
        this.account = account;
        this.micros = micros;
        this.session = session;
        issued = elapsed;
        id = UUID.randomUUID().toString();
        return id;
    }

    T take(String request, String account, String micros, byte[] session, long elapsed) {
        if (id == null || !id.equals(request)) return null;
        boolean valid = elapsed >= issued && elapsed - issued < LIFETIME_MS
            && this.account.equals(account) && this.micros.equals(micros)
            && this.session != null && session != null && MessageDigest.isEqual(this.session, session);
        T value = valid ? quote : null;
        clear();
        return value;
    }

    void clear() {
        id = account = micros = null;
        session = null;
        quote = null;
    }
}
