package qa.elynear;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public final class AuthPreparation extends Instrumentation {
    private static WebView find(View root) {
        if (root instanceof WebView) return (WebView) root;
        if (root instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) root;
            for (int i=0; i<group.getChildCount(); i++) {
                WebView child = find(group.getChildAt(i));
                if (child != null) return child;
            }
        }
        return null;
    }
    @Override public void onCreate(Bundle args) { super.onCreate(args); start(); }
    private String evaluate(Activity activity, String script) throws Exception {
        AtomicReference<String> outcome = new AtomicReference<>("unavailable");
        CountDownLatch done = new CountDownLatch(1);
        runOnMainSync(() -> {
            WebView page = find(activity.getWindow().getDecorView());
            if (page == null || !("https://app.reunion.chat/".equals(page.getUrl()) || "https://app.reunion.chat".equals(page.getUrl()))) {
                done.countDown();
                return;
            }
            page.evaluateJavascript(script, value -> { outcome.set(value); done.countDown(); });
        });
        if (!done.await(4,TimeUnit.SECONDS)) throw new IllegalStateException();
        return outcome.get();
    }
    @Override public void onStart() {
        String result = "FAIL";
        try {
            String app = getTargetContext().getPackageName();
            if (!Build.HARDWARE.equals("ranchu") || !app.equals("app.elysium.figma.dev")) throw new IllegalStateException();
            Intent launch = new Intent().setClassName(app,"app.elysium.figma.dev.MainActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Activity activity = startActivitySync(launch);
            for (int i=0; i<50; i++) {
                if ("true".equals(evaluate(activity, "typeof window.Capacitor?.nativePromise === 'function' && document.readyState === 'complete'"))) break;
                Thread.sleep(350);
            }
            String ready = evaluate(activity, """
                (() => {
                  if (!window.Capacitor || !window.Capacitor.nativePromise) return false;
                  window.elynearAuthQa = 'WAIT';
                  (async () => {
                    const call = (method, input = {}) => window.Capacitor.nativePromise('NativeAuth', method, input);
                    const caps = await call('getCapabilities');
                    if (caps.hasReturnTarget !== true || !caps.browserProviders.includes('google')) return 'CAPABILITIES';
                    if ((await call('getPending')).pending) return 'NOT_EMPTY';
                    const input = {provider:'google',purpose:'sign_in'};
                    const first = await call('prepare',input);
                    try {
                      if (first.transport !== 'browser' || !first.pending || first.stage !== 'prepared' || !first.startKey ||
                          first.attemptId || first.ticket || first.verifier || first.googleToken) return 'PREPARATION';
                      const duplicate = await call('prepare',input);
                      const read = await call('getPending');
                      if (duplicate.startKey !== first.startKey || read.startKey !== first.startKey) return 'IDEMPOTENCE';
                    } finally {
                      await call('clear',{startKey:first.startKey});
                    }
                    if ((await call('getPending')).pending) return 'CANCELLATION';
                    const retry = await call('prepare',input);
                    try {
                      if (!retry.startKey || retry.startKey === first.startKey) return 'RETRY';
                      await call('clear',{startKey:first.startKey});
                      if ((await call('getPending')).startKey !== retry.startKey) return 'STALE_CANCEL';
                    } finally {
                      await call('clear',{startKey:retry.startKey});
                    }
                    if ((await call('getPending')).pending) return 'FINAL_CLEAR';
                    return 'PASS';
                  })().then(status => {window.elynearAuthQa = status}, () => {window.elynearAuthQa = 'BRIDGE_FAILED'});
                  return true;
                })()
                """);
            if (!"true".equals(ready)) throw new IllegalStateException();
            for (int i=0; i<50; i++) {
                String status = evaluate(activity,"window.elynearAuthQa");
                if (status.matches("\"[A-Z_]+\"") && !status.equals("\"WAIT\"")) {
                    result = status.replace("\"",""); break;
                }
                Thread.sleep(250);
            }
        } catch (Exception e) { result = "FAIL_" + e.getClass().getSimpleName(); }
        Bundle response = new Bundle();
        response.putString("preparation",result);
        finish("PASS".equals(result) ? Activity.RESULT_OK : Activity.RESULT_CANCELED, response);
    }
}
