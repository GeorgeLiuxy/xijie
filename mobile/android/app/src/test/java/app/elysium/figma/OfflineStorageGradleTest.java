package app.elysium.figma;

import app.elysium.figma.dev.OfflineCacheScopeTest;
import app.elysium.figma.dev.OfflineHomeScopeTest;
import org.junit.Test;

/** Keep the original checks runnable with just javac and expose each suite to Gradle. */
public final class OfflineStorageGradleTest {
    @Test
    public void homeVerifiesOriginSessionAndExpiry() throws Exception {
        OfflineHomeScopeTest.main(new String[0]);
    }

    @Test
    public void cacheEnforcesEncryptionRevisionsAndQuotas() throws Exception {
        OfflineCacheScopeTest.main(new String[0]);
    }
}
