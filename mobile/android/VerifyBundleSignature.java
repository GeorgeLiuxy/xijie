import java.io.OutputStream;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.HexFormat;
import java.util.jar.JarFile;

// Run in Java source-file mode during local release verification, never in the app.
class VerifyBundleSignature {
    public static void main(String[] args) throws Exception {
        byte[] apkSigner = HexFormat.of().parseHex(args[1]);
        int count = 0;
        try (var bundle = new JarFile(Path.of(args[0]).toFile(), true)) {
            var entries = bundle.entries();
            while (entries.hasMoreElements()) {
                var entry = entries.nextElement();
                if (entry.isDirectory() || entry.getName().matches(
                        "(?i)META-INF/(MANIFEST\\.MF|[^/]+\\.(SF|RSA|DSA|EC))")) continue;
                // Reading the complete entry triggers the JDK's signed JAR digest checks.
                try (var bytes = bundle.getInputStream(entry)) {
                    bytes.transferTo(OutputStream.nullOutputStream());
                }
                var signers = entry.getCodeSigners();
                if (signers == null || signers.length != 1) {
                    throw new SecurityException("Missing or ambiguous signer for " + entry.getName());
                }
                var cert = (X509Certificate) signers[0].getSignerCertPath().getCertificates().get(0);
                cert.checkValidity();
                byte[] hash = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
                if (!MessageDigest.isEqual(apkSigner, hash)) {
                    throw new SecurityException("APK/AAB signer mismatch at " + entry.getName());
                }
                count++;
            }
        }
        if (count == 0) throw new SecurityException("Empty bundle");
        System.out.println("Verified signed bundle entries: " + count);
    }
}
