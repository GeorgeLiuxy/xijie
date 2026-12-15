package app.elysium.figma.dev;

import java.util.Map;
import java.util.UUID;
import javax.crypto.AEADBadTagException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/** Host JDK test. Compile with OfflineHomeScope.java and ChatPushState.java. No Firebase credentials needed. */
public final class ChatPushStateTest {
    private interface Action { void run() throws Exception; }
    private static String id() { return UUID.randomUUID().toString(); }
    private static void expect(boolean ok) { if (!ok) throw new AssertionError(); }
    private static void reject(Action action) throws Exception {
        try { action.run(); }
        catch (SecurityException | AEADBadTagException expected) { return; }
        throw new AssertionError("Unexpected access");
    }

    public static void main(String[] args) throws Exception {
        String account = id(), session = id(), expiry = "2030-01-01T00:00:00.000Z";
        OfflineHomeScope owner = ChatPushState.verify(account, session, account, session, expiry, 1);
        reject(() -> ChatPushState.verify(account, session, id(), session, expiry, 1));
        reject(() -> ChatPushState.verify(account, session, account, id(), expiry, 1));
        reject(() -> ChatPushState.verify(account, session, account, session, expiry, owner.expiresAt));
        String binding = id(), delivery = id(), token = id(), replacement = id();
        Map<String,String> data = Map.of("bindingId", binding, "deliveryId", delivery);
        ChatPushState state = new ChatPushState(owner, token);
        expect(state.receive(data, false) == null);
        reject(() -> state.bind(binding, replacement));
        reject(() -> state.bind("not-an-id", token));
        state.bind(binding, token);
        expect(state.receive(data, true) == null);
        expect(state.receive(Map.of("bindingId", id(), "deliveryId", delivery), false) == null);
        expect(state.receive(Map.of("bindingId", binding, "deliveryId", delivery, "body", "private"), false) == null);
        expect(state.receive(Map.of("bindingId", binding, "deliveryId", "https://example.com"), false) == null);
        String nonce = state.receive(data, false);
        expect(ChatPushState.randomId(nonce) && !delivery.equals(nonce));
        expect(state.receive(data, false) == null);
        SecretKey key = KeyGenerator.getInstance("AES").generateKey();
        byte[] aad = OfflineHomeScope.digest("https://example.com", "cookieA");
        byte[] sealed = OfflineHomeScope.seal(key, aad, state.encode());
        reject(() -> OfflineHomeScope.openBytes(key, OfflineHomeScope.digest("https://example.com", "cookieB"), sealed, 8192));
        byte[] decoded = OfflineHomeScope.openBytes(key, aad, sealed, 8192);
        reject(() -> ChatPushState.decode(decoded, owner.expiresAt));
        ChatPushState cold = ChatPushState.decode(decoded, owner.expiresAt - 1);
        expect(!cold.tap(id()) && !cold.tap(delivery) && cold.tap(nonce) && !cold.tap(nonce));
        expect(cold.pending.equals(delivery));
        expect(cold.refresh(replacement) && cold.tokenChanged && cold.bindingId.equals(binding));
        reject(() -> cold.bind(binding, token));
        cold.bind(binding, replacement);
        expect(!cold.tokenChanged && !cold.refresh(replacement) && cold.pending.equals(delivery));
        cold.bind(id(), replacement);
        expect(cold.pending.isEmpty() && cold.receive(data, false) == null);
        System.out.println("ChatPushStateTest passed");
    }
}
