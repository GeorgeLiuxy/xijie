package app.elysium.figma.dev;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Builds without a matching Android Firebase client contain no messaging SDK. */
@CapacitorPlugin(name = "ChatPush")
public final class ChatPushPlugin extends Plugin {
    static void checkSession(Context context, String origin) {}
    @PluginMethod public void status(PluginCall call) {
        call.resolve(new JSObject().put("available", false).put("permission", "prompt"));
    }
    @PluginMethod public void enable(PluginCall call) { status(call); }
    @PluginMethod public void bind(PluginCall call) { call.unavailable(); }
    @PluginMethod public void disable(PluginCall call) { call.resolve(new JSObject()); }
    @PluginMethod public void clear(PluginCall call) { call.resolve(new JSObject()); }
    @PluginMethod public void consume(PluginCall call) { call.resolve(new JSObject()); }
}
