package app.elysium.figma.dev;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.text.SimpleDateFormat;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;

/** A delivery can only open a route through a matching local, user-authorized binding.
 * Intent extras carry a one-time nonce, never the remote IDs or a URL. */
final class ChatPushState {
    final OfflineHomeScope owner;
    String token, bindingId = "", pending = "";
    boolean tokenChanged;
    private String nonce = "", deliveryId = "";

    ChatPushState(OfflineHomeScope owner, String token) {
        this.owner = owner;
        refresh(token);
    }

    static boolean randomId(String value) {
        return value != null && value.matches("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}");
    }

    static OfflineHomeScope verify(String account, String session, Object remoteAccount, Object remoteSession,
                                   String expiry, long now) throws Exception {
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        iso.setLenient(false);
        OfflineHomeScope owner = new OfflineHomeScope(account, session, iso.parse(expiry).getTime());
        if (!owner.verifiedBy(remoteAccount, remoteSession, expiry) || owner.expiresAt <= now) throw new SecurityException();
        return owner;
    }

    boolean refresh(String value) {
        if (value == null || !value.matches("[A-Za-z0-9:_-]{16,4096}")) throw new SecurityException();
        if (value.equals(token)) return false;
        token = value;
        tokenChanged = !bindingId.isEmpty();
        return true;
    }

    void bind(String id, String value) {
        if (!token.equals(value) || !randomId(id)) throw new SecurityException();
        if (!bindingId.equals(id)) {
            nonce = deliveryId = pending = "";
            bindingId = id;
        }
        tokenChanged = false;
    }

    String receive(Map<String, String> data, boolean foreground) {
        String delivery = data.get("deliveryId");
        if (foreground || data.size() != 2 || bindingId.isEmpty() || !bindingId.equals(data.get("bindingId"))
            || !randomId(delivery) || delivery.equals(deliveryId)) return null;
        deliveryId = delivery;
        nonce = UUID.randomUUID().toString();
        return nonce;
    }

    boolean tap(String value) {
        if (nonce.isEmpty() || !nonce.equals(value)) return false;
        nonce = "";
        pending = deliveryId;
        return true;
    }

    byte[] encode() throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.writeUTF(owner.accountId);
            out.writeUTF(owner.sessionId);
            out.writeLong(owner.expiresAt);
            out.writeUTF(token);
            out.writeUTF(bindingId);
            out.writeBoolean(tokenChanged);
            out.writeUTF(nonce);
            out.writeUTF(deliveryId);
            out.writeUTF(pending);
        }
        return bytes.toByteArray();
    }

    static ChatPushState decode(byte[] bytes, long now) throws Exception {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes))) {
            OfflineHomeScope owner = new OfflineHomeScope(in.readUTF(), in.readUTF(), in.readLong());
            if (owner.expiresAt <= now) throw new SecurityException();
            ChatPushState state = new ChatPushState(owner, in.readUTF());
            state.bindingId = in.readUTF();
            state.tokenChanged = in.readBoolean();
            state.nonce = in.readUTF();
            state.deliveryId = in.readUTF();
            state.pending = in.readUTF();
            return state;
        }
    }
}
