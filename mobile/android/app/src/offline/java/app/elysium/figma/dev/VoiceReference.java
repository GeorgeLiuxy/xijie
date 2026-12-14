package app.elysium.figma.dev;

import android.content.Context;
import android.util.AtomicFile;
import android.util.Base64;
import com.getcapacitor.PluginCall;
import com.k2fsa.sherpa.onnx.GenerationConfig;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** One explicitly authorized, local-only reference per account and character. */
final class VoiceReference {
    private final String text;
    private final byte[] pcm;

    private VoiceReference(String text, byte[] pcm) throws IOException {
        if (text.trim().isEmpty() || text.length() > 180 || text.codePoints().noneMatch(Character::isLetter)
                || pcm.length < 96000 || pcm.length > 384000 || pcm.length % 2 != 0)
            throw new IOException("Invalid reference");
        this.text = text.trim();
        this.pcm = pcm;
    }

    static VoiceReference input(PluginCall call) throws IOException {
        String data = call.getString("referencePcm", "");
        if (!Boolean.TRUE.equals(call.getBoolean("authorized")) || data.length() > 512000)
            throw new IOException("Invalid voice request");
        return new VoiceReference(call.getString("referenceText", ""), Base64.decode(data, Base64.NO_WRAP));
    }

    GenerationConfig generation() throws IOException {
        float[] samples = new float[pcm.length / 2];
        double energy = 0;
        for (int i = 0; i < samples.length; i++) {
            samples[i] = ((pcm[i*2] & 255) | (pcm[i*2+1] << 8)) / 32768f;
            energy += samples[i] * samples[i];
        }
        if (energy < samples.length * 0.00001) throw new IOException("Silent reference");
        GenerationConfig cfg = new GenerationConfig();
        cfg.setReferenceAudio(samples);
        cfg.setReferenceSampleRate(16000);
        cfg.setReferenceText(text);
        cfg.setNumSteps(4);
        return cfg;
    }

    private static AtomicFile file(Context context, String key) throws IOException {
        if (key == null || key.length() < 36 || key.length() > 512) throw new IOException("No role");
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
            String name = Base64.encodeToString(digest, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return new AtomicFile(new File(context.getNoBackupFilesDir(), "voice-v1-" + name));
        } catch (NoSuchAlgorithmException e) { throw new IOException(e); }
    }

    static VoiceReference load(Context context, String key) throws IOException {
        if (key == null) return null;
        try (DataInputStream in = new DataInputStream(new BufferedInputStream(file(context, key).openRead()))) {
            if (in.readInt() != 1) throw new IOException("Unknown reference version");
            String text = in.readUTF();
            int length = in.readInt();
            if (length < 96000 || length > 384000) throw new IOException("Invalid reference size");
            byte[] data = new byte[length];
            in.readFully(data);
            return new VoiceReference(text, data);
        } catch (FileNotFoundException missing) { return null; }
    }

    void save(Context context, String key) throws IOException {
        generation();
        AtomicFile target = file(context, key);
        FileOutputStream stream = target.startWrite();
        try {
            DataOutputStream out = new DataOutputStream(stream);
            out.writeInt(1);
            out.writeUTF(text);
            out.writeInt(pcm.length);
            out.write(pcm);
            out.flush();
            target.finishWrite(stream);
        } catch (IOException | RuntimeException e) {
            target.failWrite(stream);
            throw e;
        }
    }

    static void forget(Context context, String key) throws IOException {
        AtomicFile target = file(context, key);
        target.delete();
        if (target.getBaseFile().exists()) throw new IOException("Could not remove reference");
    }
}
