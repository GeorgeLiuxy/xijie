package app.elysium.figma.dev;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;

/** On-device speech recognition for the bundled Android experience. */
@CapacitorPlugin(name = "LocalVoice")
public final class LocalVoicePlugin extends Plugin {
    private static final String ASSETS = "offline/voice/";
    private static final int SAMPLE_RATE = 16000;
    private static final int MAX_BYTES = 65 * SAMPLE_RATE * 2;
    private static final String UNAVAILABLE = "VOICE_TRANSCRIPTION_UNAVAILABLE";
    private static final String INVALID = "INVALID_VOICE_AUDIO";
    private static final String NO_SPEECH = "NO_SPEECH";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean destroyed;

    // The worker owns both JNI objects, including their teardown.
    private OfflineRecognizer recognizer;
    private Vad detector;

    // Android merges the signed installation splits into this AssetManager.
    // Probe directory entries only. Opening compressed weights during launch can
    // allocate hundreds of MB before a single voice message is played.
    private boolean contains(String path, String... required) {
        try {
            String[] names = getContext().getAssets().list("offline/" + path);
            return names != null && java.util.Arrays.asList(names).containsAll(java.util.Arrays.asList(required));
        } catch (java.io.IOException | RuntimeException unavailable) {
            return false;
        }
    }

    @PluginMethod
    public void modelPacks(PluginCall call) {
        JSObject packs = new JSObject();
        packs.put("voice", contains("voice", "model.int8.onnx", "tokens.txt", "silero_vad.onnx"));
        packs.put("tts", contains("tts", "model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-zh.txt", "lexicon-us-en.txt")
                && contains("tts/espeak-ng-data", "phondata", "phontab", "phonindex", "intonations"));
        packs.put("clone", contains("clone", "encoder.int8.onnx", "decoder.int8.onnx", "vocos_24khz.onnx", "lexicon.txt", "tokens.txt"));
        packs.put("chat", BuildConfig.LOCAL_CHAT && contains("chat", "qwen.gguf"));
        call.resolve(packs);
    }

    @PluginMethod
    public void transcribe(PluginCall call) {
        String pcm = call.getString("pcm");
        if (call.getInt("sampleRate", 0) != SAMPLE_RATE || pcm == null || pcm.isEmpty()
                || pcm.length() > 4 * ((MAX_BYTES + 2) / 3) || pcm.length() % 4 != 0) {
            call.reject(INVALID, INVALID);
            return;
        }
        if (!busy.compareAndSet(false, true)) {
            call.reject("VOICE_TRANSCRIPTION_BUSY", "VOICE_TRANSCRIPTION_BUSY");
            return;
        }
        try {
            worker.execute(() -> {
                try {
                    runTranscription(call, pcm);
                } catch (RuntimeException | LinkageError | OutOfMemoryError failure) {
                    if (!destroyed) call.reject(UNAVAILABLE, UNAVAILABLE);
                } finally {
                    busy.set(false);
                }
            });
        } catch (RejectedExecutionException stopped) {
            busy.set(false);
            call.reject(UNAVAILABLE, UNAVAILABLE);
        }
    }

    private void runTranscription(PluginCall call, String pcm) {
        if (destroyed) return;
        byte[] bytes;
        try {
            bytes = Base64.decode(pcm, Base64.NO_WRAP);
        } catch (IllegalArgumentException malformed) {
            call.reject(INVALID, INVALID);
            return;
        }
        if (bytes.length == 0 || bytes.length > MAX_BYTES || bytes.length % 2 != 0
                || 4 * ((bytes.length + 2) / 3) != pcm.length()) {
            call.reject(INVALID, INVALID);
            return;
        }
        float[] samples = new float[bytes.length / 2];
        float peak = 0;
        for (int i = 0; i < samples.length; i++) {
            samples[i] = ((bytes[2 * i] & 255) | (bytes[2 * i + 1] << 8)) / 32768f;
            peak = Math.max(peak, Math.abs(samples[i]));
        }
        if (peak == 0 || !hasSpeech(samples, peak)) {
            call.reject(NO_SPEECH, NO_SPEECH);
            return;
        }
        if (destroyed) return;
        if (recognizer == null) {
            OfflineRecognizerConfig config = new OfflineRecognizerConfig();
            OfflineModelConfig model = config.getModelConfig();
            model.setNumThreads(3);
            model.setProvider("cpu");
            model.setTokens(ASSETS + "tokens.txt");
            model.getSenseVoice().setModel(ASSETS + "model.int8.onnx");
            model.getSenseVoice().setLanguage("auto");
            model.getSenseVoice().setUseInverseTextNormalization(true);
            recognizer = new OfflineRecognizer(getContext().getAssets(), config);
        }
        OfflineStream stream = recognizer.createStream();
        try {
            stream.acceptWaveform(samples, SAMPLE_RATE);
            recognizer.decode(stream);
            String text = recognizer.getResult(stream).getText().trim();
            if (destroyed) return;
            if (text.codePoints().noneMatch(Character::isLetterOrDigit)) {
                call.reject(NO_SPEECH, NO_SPEECH);
                return;
            }
            call.resolve(new JSObject().put("text", text));
        } finally {
            stream.release();
        }
    }

    private boolean hasSpeech(float[] samples, float peak) {
        if (detector == null) {
            VadModelConfig config = new VadModelConfig();
            config.setSampleRate(SAMPLE_RATE);
            SileroVadModelConfig silero = config.getSileroVadModelConfig();
            silero.setModel(ASSETS + "silero_vad.onnx");
            silero.setThreshold(0.5f);
            silero.setMinSpeechDuration(0.14f);
            silero.setMinSilenceDuration(0.18f);
            detector = new Vad(getContext().getAssets(), config);
        }
        // Match the server's gain normalization for detection only. Feed short windows
        // so even a 65-second input fits within the native detector's circular buffer.
        float gain = 0.5f / peak;
        float[] window = new float[512];
        try {
            for (int offset = 0; offset < samples.length; offset += window.length) {
                for (int j = 0; j < window.length; j++) {
                    window[j] = offset + j < samples.length ? samples[offset + j] * gain : 0;
                }
                detector.acceptWaveform(window);
                if (detector.isSpeechDetected() || !detector.empty()) return true;
            }
            detector.flush();
            return !detector.empty();
        } finally {
            detector.reset();
        }
    }

    private void releaseModels() {
        if (recognizer != null) {
            recognizer.release();
            recognizer = null;
        }
        if (detector != null) {
            detector.release();
            detector = null;
        }
    }

    @Override
    protected void handleOnStop() {
        worker.execute(this::releaseModels);
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        worker.execute(this::releaseModels);
        worker.shutdown();
    }
}
