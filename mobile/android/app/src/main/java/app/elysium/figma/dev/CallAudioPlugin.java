package app.elysium.figma.dev;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;

@CapacitorPlugin(name = "CallAudio")
@SuppressWarnings("deprecation")
public final class CallAudioPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private AudioManager audio;
    private String owner;
    private int beforeMode;
    private boolean beforeSpeaker, registered, selected;
    private AudioManager.OnAudioFocusChangeListener focus;
    private Object request, communicationListener;
    private AudioDeviceCallback devices;

    private boolean trusted() {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()
            || getBridge() == null || getBridge().getWebView() == null) return false;
        String page = getBridge().getWebView().getUrl();
        if (!WindowSurfacePlugin.trustedPage(getBridge().getConfig().getServerUrl(), page, BuildConfig.DEBUG)) return false;
        String path = URI.create(page).getRawPath();
        return path.isEmpty() || path.equals("/");
    }

    private static boolean external(int type) {
        return type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || type == AudioDeviceInfo.TYPE_WIRED_HEADSET
            || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
            || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_USB_DEVICE
            || type == AudioDeviceInfo.TYPE_BLE_HEADSET || type == AudioDeviceInfo.TYPE_HEARING_AID;
    }

    private AudioDeviceInfo target(int type) {
        if (Build.VERSION.SDK_INT >= 31) {
            for (AudioDeviceInfo d : audio.getAvailableCommunicationDevices()) if (d.getType() == type) return d;
        } else {
            for (AudioDeviceInfo d : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) if (d.getType() == type) return d;
        }
        return null;
    }

    private JSObject state() {
        String route = "external";
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo current = audio.getCommunicationDevice();
            int type = current == null ? -1 : current.getType();
            if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) route = "speaker";
            if (type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) route = "receiver";
        } else {
            boolean headset = audio.isBluetoothScoOn() || audio.isWiredHeadsetOn();
            for (AudioDeviceInfo d : audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS))
                if (external(d.getType())) headset = true;
            if (!headset) route = audio.isSpeakerphoneOn() ? "speaker" : "receiver";
        }
        JSObject result = new JSObject();
        result.put("route", route);
        result.put("switchable", !"external".equals(route)
            && target(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) != null
            && target(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) != null);
        return result;
    }

    private void event(String id, boolean interrupted) {
        if (!id.equals(owner) || !trusted()) return;
        JSObject result;
        try { result = interrupted ? new JSObject() : state(); }
        catch (RuntimeException unavailable) { release(id, true); return; }
        result.put("id", id);
        result.put("interrupted", interrupted);
        JSObject event = new JSObject();
        event.put("detail", result);
        getBridge().triggerWindowJSEvent("xijie:call-audio", event.toString());
    }

    private void acquire(String id) {
        beforeMode = audio.getMode();
        if (beforeMode != AudioManager.MODE_NORMAL && beforeMode != AudioManager.MODE_IN_COMMUNICATION)
            throw new IllegalStateException();
        beforeSpeaker = audio.isSpeakerphoneOn();
        owner = id;
        focus = change -> {
            if (change < 0) main.post(() -> release(id, true));
        };
        int granted;
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest callFocus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setOnAudioFocusChangeListener(focus, main).setWillPauseWhenDucked(true).build();
            request = callFocus;
            granted = audio.requestAudioFocus(callFocus);
        } else {
            granted = audio.requestAudioFocus(focus, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
        }
        if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw new IllegalStateException();
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        devices = new AudioDeviceCallback() {
            @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) {
                if (!id.equals(owner)) return;
                for (AudioDeviceInfo d : removed) {
                    if (d.isSink() && external(d.getType())) { release(id, true); return; }
                }
                event(id, false);
            }
            @Override public void onAudioDevicesAdded(AudioDeviceInfo[] added) {
                if (!id.equals(owner)) return;
                for (AudioDeviceInfo d : added) {
                    if (d.isSink() && external(d.getType()) && selected) {
                        try {
                            if (Build.VERSION.SDK_INT >= 31) audio.clearCommunicationDevice();
                            else audio.setSpeakerphoneOn(false);
                        } catch (RuntimeException unavailable) { release(id, true); return; }
                        selected = false;
                    }
                }
                event(id, false);
            }
        };
        audio.registerAudioDeviceCallback(devices, main);
        registered = true;
        if (Build.VERSION.SDK_INT >= 31) {
            AudioManager.OnCommunicationDeviceChangedListener changed = device -> event(id, false);
            audio.addOnCommunicationDeviceChangedListener(main::post, changed);
            communicationListener = changed;
        }
    }

    // Device removal and a concurrent audio-service restart can invalidate
    // a listener. Still relinquish any remaining focus and mode we own.
    private static void cleanup(Runnable action) {
        try { action.run(); } catch (RuntimeException ignored) {}
    }

    private void release(String id, boolean notify) {
        if (id == null || !id.equals(owner)) return;
        if (notify) cleanup(() -> event(id, true));
        owner = null;
        if (registered) cleanup(() -> audio.unregisterAudioDeviceCallback(devices));
        if (Build.VERSION.SDK_INT >= 31) {
            if (communicationListener != null)
                cleanup(() -> audio.removeOnCommunicationDeviceChangedListener(
                    (AudioManager.OnCommunicationDeviceChangedListener) communicationListener));
            if (selected) cleanup(() -> audio.clearCommunicationDevice());
        } else if (selected) cleanup(() -> audio.setSpeakerphoneOn(beforeSpeaker));
        cleanup(() -> {
            if (audio.getMode() == AudioManager.MODE_IN_COMMUNICATION && beforeMode != AudioManager.MODE_IN_COMMUNICATION)
                audio.setMode(beforeMode);
        });
        if (Build.VERSION.SDK_INT >= 26 && request != null)
            cleanup(() -> audio.abandonAudioFocusRequest((AudioFocusRequest) request));
        else if (focus != null) cleanup(() -> audio.abandonAudioFocus(focus));
        request = null;
        communicationListener = null;
        devices = null;
        focus = null;
        registered = selected = false;
    }

    private void run(PluginCall call, String action) {
        main.post(() -> {
            String id = call.getString("id");
            boolean starting = false;
            try {
                if (id == null || !id.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
                    || call.getData().length() != ("select".equals(action) ? 2 : 1)) throw new IllegalArgumentException();
                if ("end".equals(action)) { release(id, false); call.resolve(); return; }
                if (!trusted() || !getActivity().getLifecycle().getCurrentState().isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
                    || getActivity().checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
                    throw new IllegalStateException();
                if ("begin".equals(action)) {
                    if (owner != null) throw new IllegalStateException();
                    audio = (AudioManager) getActivity().getSystemService(Context.AUDIO_SERVICE);
                    starting = true;
                    acquire(id);
                } else {
                    if (!id.equals(owner) || !(call.getData().opt("speaker") instanceof Boolean)) throw new IllegalArgumentException();
                    if (state().optBoolean("switchable")) {
                        boolean speaker = call.getData().optBoolean("speaker");
                        if (Build.VERSION.SDK_INT >= 31) {
                            AudioDeviceInfo device = target(speaker ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE);
                            if (device != null && audio.setCommunicationDevice(device)) selected = true;
                        } else {
                            audio.setSpeakerphoneOn(speaker);
                            selected = true;
                        }
                    }
                }
                call.resolve(state());
            } catch (RuntimeException unavailable) {
                if (starting) release(id, false);
                call.reject("Audio output unavailable.", "AUDIO_OUTPUT_UNAVAILABLE");
            }
        });
    }

    @PluginMethod public void begin(PluginCall call) { run(call, "begin"); }
    @PluginMethod public void select(PluginCall call) { run(call, "select"); }
    @PluginMethod public void end(PluginCall call) { run(call, "end"); }
    @Override protected void handleOnStop() { release(owner, true); }
    @Override protected void handleOnDestroy() { release(owner, false); }
}
