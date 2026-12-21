package app.elysium.figma.dev;

/** Host JDK test. Compile with PlayLaunchPermit.java, independent of any Play account or device. */
public final class PlayLaunchPermitTest {
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    public static void main(String[] args) {
        PlayLaunchPermit<String> permit = new PlayLaunchPermit<>();
        byte[] session = {1, 2}, other = {1, 3};
        String account = "test-account", price = "3900000";
        String old = permit.issue("old", account, price, session, 1);
        String id = permit.issue("current", account, price, session, 2);
        check(permit.take(old, account, price, session, 3) == null);
        check("current".equals(permit.take(id, account, price, session.clone(), 3)));
        check(permit.take(id, account, price, session, 3) == null);

        id = permit.issue("quote", account, price, session, 10);
        check(permit.take(id, account, price, other, 11) == null);
        check(permit.take(id, account, price, session, 12) == null);
        id = permit.issue("quote", account, price, session, 10);
        check(permit.take(id, "other-account", price, session, 11) == null);
        id = permit.issue("quote", account, price, session, 10);
        check(permit.take(id, account, "4000000", session, 11) == null);
        id = permit.issue("quote", account, price, session, 10);
        check(permit.take(id, account, price, session, 10 + PlayLaunchPermit.LIFETIME_MS) == null);
        id = permit.issue("quote", account, price, session, 10);
        permit.clear(); // Activity lost foreground before the WebView confirmed.
        check(permit.take(id, account, price, session, 11) == null);
        System.out.println("Play launch permit checks passed");
    }
}
