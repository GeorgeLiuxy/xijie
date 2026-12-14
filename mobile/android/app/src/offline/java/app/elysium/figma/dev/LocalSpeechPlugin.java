package app.elysium.figma.dev;

import android.content.Context;
import android.content.res.AssetManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.GenerationConfig;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsZipVoiceModelConfig;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;

/** Bundled experience only. No network. Only explicitly enabled voice references are persisted. */
@CapacitorPlugin(name = "LocalSpeech")
public final class LocalSpeechPlugin extends Plugin {
    private static final String DIR = "offline/tts/";
    private static final String CANCELLED = "SPEECH_CANCELLED";
    private static final String UNAVAILABLE = "SPEECH_UNAVAILABLE";
    private static final AudioAttributes SPEECH = new AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).setUsage(AudioAttributes.USAGE_MEDIA).build();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ExecutorService player = Executors.newSingleThreadExecutor();
    private OfflineTts chinese; // Only the worker creates, uses and releases the native handle.
    private OfflineTts cloneEngine;
    private volatile PluginCall active;
    private volatile SpeechReplay replay;
    private final Runnable expireReplay = () -> replay = null;
    private TextToSpeech system;
    private AudioManager audio;
    private boolean destroyed, paused;
    private final Runnable timeout = () -> finish(active, null, UNAVAILABLE);
    private final AudioManager.OnAudioFocusChangeListener focus = change -> {
        if (change < 0) main.post(this::cancelAndClear);
    };

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "").trim();
        Locale locale = Locale.forLanguageTag(call.getString("lang", "").replace('_', '-'));
        String voice = call.getString("voice", "female");
        String timbre = call.getString("timbre", "warm");
        if (text.isEmpty() || text.length() > TextToSpeech.getMaxSpeechInputLength()
                || locale.getLanguage().isEmpty()) {
            call.reject(UNAVAILABLE, UNAVAILABLE);
            return;
        }
        main.post(() -> {
            if (destroyed || paused) {
                call.reject(CANCELLED, CANCELLED);
                return;
            }
            finish(active, null, CANCELLED);
            active = call;
            try {
                audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
                if (audio.requestAudioFocus(focus, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                    finish(call, null, UNAVAILABLE);
                    return;
                }
                boolean cloneOnly = call.getString("referencePcm") != null || call.getBoolean("requireClone", false);
                boolean han = text.codePoints().anyMatch(cp -> Character.UnicodeScript.of(cp) == Character.UnicodeScript.HAN);
                if (cloneOnly || call.getString("referenceKey") != null && locale.getLanguage().equals("en") || han
                        || ("zh".equals(locale.getLanguage()) && text.codePoints().noneMatch(Character::isLetter))) {
                    // A cold load is independent of the length of the first sentence.
                    main.postDelayed(timeout, 60000L);
                    Locale fallback = han && !"zh".equals(locale.getLanguage()) ? Locale.SIMPLIFIED_CHINESE : locale;
                    worker.execute(() -> readChinese(call, text, speaker(voice, timbre), cloneOnly, fallback));
                } else {
                    startSystem(call, text, "zh".equals(locale.getLanguage()) ? Locale.US : locale);
                }
            } catch (RuntimeException error) {
                finish(call, null, UNAVAILABLE);
            }
        });
    }

    // Kokoro v1.1-zh has distinct Mandarin speakers. Use their recorded styles
    // directly so changing the voice never shifts the pitch of another speaker.
    private static int speaker(String voice, String timbre) {
        boolean male = "male".equals(voice);
        if ("bright".equals(timbre)) return male ? 65 : 12;
        if ("deep".equals(timbre)) return male ? 72 : 4;
        return male ? 79 : 7;
    }

    private OfflineTts createChinese() throws IOException {
        AssetManager assets = getContext().getAssets();
        // sherpa reads neural weights, lexicons and FSTs directly from Android
        // assets. eSpeak itself needs a permanent, real directory on disk.
        for (String name : new String[]{"model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-zh.txt"}) {
            try (InputStream in = assets.open(DIR + name)) {
                if (in.available() <= 0) throw new IOException("Missing speech data");
            }
        }
        File pronunciation = pronunciationDirectory(assets, getContext().getNoBackupFilesDir());
        OfflineTtsConfig config = new OfflineTtsConfig();
        config.getModel().setNumThreads(3);
        config.setSilenceScale(0.33f);
        OfflineTtsKokoroModelConfig model = config.getModel().getKokoro();
        model.setModel(DIR + "model.int8.onnx");
        model.setVoices(DIR + "voices.bin");
        model.setTokens(DIR + "tokens.txt");
        model.setDataDir(pronunciation.getAbsolutePath());
        model.setLexicon(DIR + "lexicon-us-en.txt," + DIR + "lexicon-zh.txt");
        config.setRuleFsts(DIR + "phone-zh.fst," + DIR + "date-zh.fst," + DIR + "number-zh.fst");
        OfflineTts tts = new OfflineTts(assets, config);
        if (tts.numSpeakers() != 103 || tts.sampleRate() != 24000) {
            tts.release();
            throw new IOException("Unexpected voice bank");
        }
        return tts;
    }

    private static synchronized File pronunciationDirectory(AssetManager assets, File root) throws IOException {
        // Both engines use the TTS split's normalization rules. An old extracted
        // eSpeak directory can survive removing that split, so check first.
        for (String name : new String[]{"phone-zh.fst", "date-zh.fst", "number-zh.fst"}) {
            try (InputStream in = assets.open(DIR + name)) {
                if (in.available() <= 0) throw new IOException("Missing pronunciation rules");
            }
        }
        File directory = new File(root, "kokoro-259c9c8b/espeak-ng-data");
        if (!directory.isDirectory()) {
            File temp = new File(directory.getParentFile(), "prepare");
            int count = copyTree(assets, DIR + "espeak-ng-data", temp, new byte[32768]);
            if (count != 355 || !temp.renameTo(directory)) throw new IOException("Incomplete phoneme data");
        }
        for (String name : new String[]{"phondata", "phontab", "phonindex", "intonations"}) {
            if (new File(directory, name).length() == 0) throw new IOException("Missing phoneme data");
        }
        return directory;
    }

    private static int copyTree(AssetManager assets, String path, File target, byte[] buffer) throws IOException {
        String[] entries = assets.list(path);
        if (entries == null) throw new IOException("Missing pronunciation assets");
        if (entries.length == 0) {
            try (InputStream in = assets.open(path); FileOutputStream out = new FileOutputStream(target)) {
                int length;
                while ((length = in.read(buffer)) != -1) out.write(buffer, 0, length);
            }
            return 1;
        }
        if (!target.isDirectory() && !target.mkdirs()) throw new IOException("Unable to stage pronunciation assets");
        int count = 0;
        for (String entry : entries) count += copyTree(assets, path + "/" + entry, new File(target, entry), buffer);
        return count;
    }

    // Preserve full phrases and numbers whenever possible. Keep the first
    // phrase short to allow playback while the next one is synthesized.
    private static int boundary(String text, int start) {
        int limit = Math.min(start + 42, text.length());
        int soft = -1;
        for (int j = start; j < limit; j++) {
            char c = text.charAt(j);
            if ("。！？!?；;\n".indexOf(c) >= 0 && j - start >= 3) {
                int end = j + 1;
                while (end < limit && "！？!?。…”’」』".indexOf(text.charAt(end)) >= 0) end++;
                return end;
            }
            if ("，、,：: ".indexOf(c) >= 0 && j - start >= 7) {
                soft = j + 1;
                if (start == 0 && text.length() > 20 && j >= 10) return soft;
            }
        }
        if (limit == text.length()) return limit;
        if (soft > start) return soft;
        if (Character.isHighSurrogate(text.charAt(limit - 1))) limit--;
        return limit;
    }

    // Keep the timeout tied to progress, so a slow first load or long response
    // cannot consume the time budget for the next sentence.
    private void progress(PluginCall call) {
        main.post(() -> {
            if (active != call) return;
            main.removeCallbacks(timeout);
            main.postDelayed(timeout, 60000L);
        });
    }

    @PluginMethod
    public void reference(PluginCall call) {
        String key = call.getString("referenceKey");
        String action = call.getString("action", "status");
        if (key == null) { call.reject(UNAVAILABLE, UNAVAILABLE); return; }
        main.post(() -> {
            if (destroyed) { call.reject(CANCELLED, CANCELLED); return; }
            if (!"status".equals(action)) cancelAndClear();
            worker.execute(() -> {
                try {
                    if ("save".equals(action)) VoiceReference.input(call).save(getContext(), key);
                    else if ("forget".equals(action)) VoiceReference.forget(getContext(), key);
                    else if (!"status".equals(action)) throw new IOException("Unknown action");
                    boolean ready = VoiceReference.load(getContext(), key) != null;
                    call.resolve(new JSObject().put("ready", ready));
                } catch (IOException | RuntimeException failure) { call.reject(UNAVAILABLE, UNAVAILABLE); }
            });
        });
    }

    private OfflineTts createClone() throws IOException {
        String dir = "offline/clone/";
        AssetManager assets = getContext().getAssets();
        for (String name : new String[]{"encoder.int8.onnx", "decoder.int8.onnx", "vocos_24khz.onnx", "tokens.txt", "lexicon.txt"}) {
            try (InputStream in = assets.open(dir + name)) {
                if (in.available() <= 0) throw new IOException("Missing voice model");
            }
        }
        OfflineTtsConfig config = new OfflineTtsConfig();
        config.getModel().setNumThreads(3);
        OfflineTtsZipVoiceModelConfig model = config.getModel().getZipvoice();
        model.setTokens(dir + "tokens.txt");
        model.setEncoder(dir + "encoder.int8.onnx");
        model.setDecoder(dir + "decoder.int8.onnx");
        model.setVocoder(dir + "vocos_24khz.onnx");
        model.setLexicon(dir + "lexicon.txt");
        model.setDataDir(pronunciationDirectory(assets, getContext().getNoBackupFilesDir()).getAbsolutePath());
        config.setRuleFsts(DIR + "phone-zh.fst," + DIR + "date-zh.fst," + DIR + "number-zh.fst");
        return new OfflineTts(assets, config);
    }

    private void readChinese(PluginCall call, String text, int sid, boolean cloneOnly, Locale fallback) {
        if (active != call) return;
        AtomicBoolean started = new AtomicBoolean();
        Future<?> playing = null;
        try {
            boolean preview = call.getString("referencePcm") != null;
            String referenceKey = call.getString("referenceKey");
            byte[] key = null;
            GenerationConfig generation = null;
            try {
                VoiceReference ref = preview ? VoiceReference.input(call)
                        : VoiceReference.load(getContext(), referenceKey);
                if (ref != null) {
                    GenerationConfig params = ref.generation();
                    if (cloneEngine == null) cloneEngine = createClone();
                    generation = params;
                } else if (!cloneOnly) {
                    key = SpeechReplay.key(referenceKey, call.getString("cacheScope"), call.getString("text"),
                            call.getString("lang"), call.getString("voice", "female"), call.getString("timbre", "warm"));
                }
            } catch (IOException | RuntimeException | LinkageError invalid) {
                if (cloneOnly) throw invalid;
            }
            if (generation == null && cloneOnly) throw new IOException("No reference");
            if (active != call) return;
            if (generation == null && text.codePoints().noneMatch(cp -> Character.UnicodeScript.of(cp) == Character.UnicodeScript.HAN)
                    && text.codePoints().anyMatch(Character::isLetter)) {
                main.post(() -> startSystem(call, text, Locale.US));
                return;
            }
            SpeechReplay previous = replay;
            List<GeneratedAudio> cached = previous == null ? null : previous.lookup(key, SystemClock.elapsedRealtime());
            SpeechReplay pending = cached == null && key != null ? new SpeechReplay(key) : null;
            if (cached == null && generation == null && chinese == null) chinese = createChinese();
            progress(call);
            for (int start = 0, index = 0; start < text.length() && active == call;) {
                int end = boundary(text, start);
                String part = text.substring(start, end).trim();
                start = end;
                if (part.isEmpty() || part.codePoints().noneMatch(Character::isLetterOrDigit)) continue;
                GeneratedAudio generated = null;
                if (generation != null) {
                    try {
                        generated = cloneEngine.generateWithConfig(part, generation);
                        if (generated.getSampleRate() <= 0 || generated.getSamples().length < generated.getSampleRate() / 20)
                            throw new IOException("Empty synthetic audio");
                    } catch (IOException | RuntimeException | LinkageError invalid) {
                        // Never present a preset as a successful clone preview, or switch voices mid-message.
                        if (cloneOnly || playing != null) throw invalid;
                        generation = null;
                        if (chinese == null) chinese = createChinese();
                    }
                }
                final GeneratedAudio sound = cached != null ? cached.get(index++)
                        : generation == null ? chinese.generate(part, sid, 1.0f) : generated;
                if (active != call) return;
                if (playing != null) playing.get();
                if (active != call) return;
                if (pending != null && !pending.append(sound)) pending = null;
                progress(call);
                playing = player.submit(() -> play(call, sound, started));
            }
            if (playing == null) throw new IllegalStateException("No readable text");
            playing.get();
            String engine = generation == null ? "kokoro-zh-v1.1/" + sid : "zipvoice-distill";
            SpeechReplay completed = pending;
            main.post(() -> {
                if (active != call) return;
                if (completed != null && completed.complete(SystemClock.elapsedRealtime())) {
                    main.removeCallbacks(expireReplay);
                    replay = completed;
                    main.postDelayed(expireReplay, SpeechReplay.TTL_MS);
                }
                finish(call, engine, null);
            });
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            main.post(() -> finish(call, null, CANCELLED));
        } catch (IOException | ExecutionException | RuntimeException | LinkageError | OutOfMemoryError failure) {
            // A queued track could still start. Never restart a phrase after the first audible chunk.
            if (!cloneOnly && (playing == null || playing.isDone()) && !started.get()) {
                main.post(() -> startSystem(call, text, fallback));
            } else {
                main.post(() -> finish(call, null, UNAVAILABLE));
            }
        }
    }

    private void play(PluginCall call, GeneratedAudio sound, AtomicBoolean started) {
        float[] samples = sound.getSamples();
        int rate = sound.getSampleRate();
        if (rate <= 0 || samples.length < rate / 20) throw new IllegalStateException();
        AudioFormat format = new AudioFormat.Builder().setSampleRate(rate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_FLOAT).build();
        AudioTrack track = new AudioTrack.Builder().setAudioAttributes(SPEECH).setAudioFormat(format)
                .setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(samples.length * 4).build();
        try {
            if (track.write(samples, 0, samples.length, AudioTrack.WRITE_BLOCKING) != samples.length)
                throw new IllegalStateException();
            if (active != call) return;
            track.play();
            started.set(true);
            // A successful write only queues samples. Wait for the playback head before resolving.
            long deadline = SystemClock.elapsedRealtime() + 3000 + samples.length * 1000L / rate;
            while (active == call && track.getPlaybackHeadPosition() < samples.length) {
                if (SystemClock.elapsedRealtime() > deadline) throw new IllegalStateException();
                SystemClock.sleep(15);
            }
        } finally {
            track.release();
        }
    }

    private void startSystem(PluginCall call, String text, Locale locale) {
        if (active != call) return;
        main.removeCallbacks(timeout);
        main.postDelayed(timeout, 15000L + 1000L * text.length());
        try {
            readSystem(call, text, locale);
        } catch (RuntimeException failure) {
            finish(call, null, UNAVAILABLE);
        }
    }

    private void readSystem(PluginCall call, String text, Locale locale) {
        system = new TextToSpeech(getContext().getApplicationContext(), status -> main.post(() -> {
            if (active != call) return;
            try {
                if (status != TextToSpeech.SUCCESS) throw new IllegalStateException();
                Voice best = null;
                for (Voice v : system.getVoices()) {
                    if (v.isNetworkConnectionRequired() || !locale.getLanguage().equals(v.getLocale().getLanguage())
                            || v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                    if (best == null || score(v, locale) > score(best, locale)) best = v;
                }
                if (best == null || system.setVoice(best) != TextToSpeech.SUCCESS
                        || !best.equals(system.getVoice())) throw new IllegalStateException();
                system.setAudioAttributes(SPEECH);
                system.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {}
                    @Override public void onDone(String id) { main.post(() -> finish(call, "android-offline", null)); }
                    @Override public void onError(String id) { main.post(() -> finish(call, null, UNAVAILABLE)); }
                    @Override public void onStop(String id, boolean interrupted) { main.post(() -> finish(call, null, CANCELLED)); }
                });
                Bundle params = new Bundle();
                params.putString(TextToSpeech.Engine.KEY_FEATURE_EMBEDDED_SYNTHESIS, "true");
                if (system.speak(text, TextToSpeech.QUEUE_FLUSH, params, call.getCallbackId()) != TextToSpeech.SUCCESS)
                    throw new IllegalStateException();
            } catch (RuntimeException failure) {
                finish(call, null, UNAVAILABLE);
            }
        }));
    }

    private static int score(Voice v, Locale locale) {
        return (locale.getCountry().equals(v.getLocale().getCountry()) ? 1000 : 0) + v.getQuality();
    }

    private void finish(PluginCall call, String engine, String error) {
        if (call == null || active != call) return;
        active = null;
        main.removeCallbacks(timeout);
        if (system != null) {
            system.stop();
            system.shutdown();
            system = null;
        }
        if (audio != null) audio.abandonAudioFocus(focus);
        if (error != null) call.reject(error, error);
        else call.resolve(new JSObject().put("engine", engine));
    }

    private void cancelAndClear() {
        main.removeCallbacks(expireReplay);
        replay = null;
        finish(active, null, CANCELLED);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            cancelAndClear();
            call.resolve();
        });
    }

    @Override protected void handleOnResume() { paused = false; }
    @Override protected void handleOnPause() {
        paused = true;
        cancelAndClear();
    }
    @Override protected void handleOnStop() {
        cancelAndClear();
        if (!destroyed) worker.execute(() -> {
            if (cloneEngine != null) {
                cloneEngine.release();
                cloneEngine = null;
            }
            if (chinese != null) {
                chinese.release();
                chinese = null;
            }
        });
    }
    @Override protected void handleOnDestroy() {
        destroyed = true;
        cancelAndClear();
        worker.shutdown();
        player.shutdown();
    }
}
