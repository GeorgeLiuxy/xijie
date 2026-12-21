package app.elysium.figma.dev;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import com.android.billingclient.api.*;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Play distribution only. Entitlement, verification and consumption belong to the server. */
@CapacitorPlugin(name = "PlayCatalog")
public final class PlayCatalogPlugin extends Plugin {
    private static final String PRODUCT = "postage_40";
    private static final String UNAVAILABLE = "PLAY_UNAVAILABLE";
    private static final String NOT_LAUNCHED = "PLAY_LAUNCH_UNAVAILABLE";
    private final Handler main = new Handler(Looper.getMainLooper());
    // Mutated only on the main looper. Each SDK callback checks its original call.
    private final Map<PluginCall, Runnable> deadlines = new LinkedHashMap<>();
    private final Map<PluginCall, Runnable> waiting = new LinkedHashMap<>();
    private PluginCall flow;
    private final PlayLaunchPermit<BillingFlowParams> permit = new PlayLaunchPermit<>();
    private final Runnable forgetQuote = permit::clear;
    private boolean launched;
    private BillingClient client;
    private boolean destroyed, connecting;

    // Compare the same first-party session before and after the asynchronous
    // Play query. No cookie or digest crosses the WebView bridge.
    private byte[] currentSession() {
        try {
            String origin = OfflineHomeScope.origin(getBridge().getConfig().getServerUrl(), false, true);
            return OfflineHomeScope.digest(origin, OfflineHomePlugin.cookie(origin));
        } catch (Exception unavailable) { return null; }
    }

    private void clearQuote() {
        main.removeCallbacks(forgetQuote);
        permit.clear();
    }

    private boolean firstParty() {
        try {
            if (destroyed || getActivity() == null || getActivity().isFinishing() || getActivity().isDestroyed()) return false;
            URI target = new URI(getBridge().getConfig().getServerUrl());
            URI page = new URI(getBridge().getWebView().getUrl());
            return "https".equals(page.getScheme()) && "https".equals(target.getScheme())
                && target.getRawUserInfo() == null && page.getRawUserInfo() == null
                && target.getHost() != null && target.getHost().equalsIgnoreCase(page.getHost())
                && (target.getPort() == -1 ? 443 : target.getPort()) == (page.getPort() == -1 ? 443 : page.getPort());
        } catch (Exception invalid) { return false; }
    }

    private void deadline(PluginCall call, long delay) {
        Runnable timeout = () -> finish(call, null, UNAVAILABLE);
        Runnable previous = deadlines.put(call, timeout);
        if (previous != null) main.removeCallbacks(previous);
        main.postDelayed(timeout, delay);
    }

    private void finish(PluginCall call, JSObject result, String error) {
        Runnable timeout = deadlines.remove(call);
        if (timeout == null) return;
        main.removeCallbacks(timeout);
        waiting.remove(call);
        if (flow == call) { flow = null; launched = false; }
        if (waiting.isEmpty() && connecting) disconnect();
        if (destroyed || !firstParty()) call.release(getBridge());
        else if (result != null) call.resolve(result);
        else call.reject("Google Play did not complete the request", error);
    }

    private void disconnect() {
        BillingClient old = client;
        client = null;
        connecting = false;
        if (old != null) {
            try { old.endConnection(); } catch (RuntimeException ignored) { }
        }
    }

    private void connected(BillingClient owner, boolean ok) {
        if (owner != client || !connecting) return;
        connecting = false;
        if (!ok) disconnect();
        for (PluginCall call : new ArrayList<>(waiting.keySet())) {
            Runnable action = waiting.remove(call);
            if (ok && firstParty()) run(call, action);
            else finish(call, null, UNAVAILABLE);
        }
    }

    private void run(PluginCall call, Runnable action) {
        try { action.run(); } catch (RuntimeException unavailable) { finish(call, null, UNAVAILABLE); }
    }

    private void withClient(PluginCall call, Runnable action) {
        deadline(call, 15000);
        if (client != null && !connecting) {
            // Automatic reconnection retries API calls after service disconnection.
            run(call, action);
            return;
        }
        waiting.put(call, action);
        if (connecting) return;
        connecting = true;
        try {
            BillingClient owner = BillingClient.newBuilder(getContext())
                .setListener((status, purchases) -> main.post(() -> updated(status, purchases)))
                .enableAutoServiceReconnection()
                .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .build();
            client = owner;
            owner.startConnection(new BillingClientStateListener() {
                public void onBillingServiceDisconnected() { main.post(() -> connected(owner, false)); }
                public void onBillingSetupFinished(BillingResult result) {
                    main.post(() -> connected(owner, result.getResponseCode() == BillingClient.BillingResponseCode.OK));
                }
            });
        } catch (RuntimeException unavailable) { connected(client, false); }
    }

    private boolean validate(PluginCall call, int fields) {
        if (destroyed) { call.release(getBridge()); return false; }
        if (!firstParty() || call.getData().length() != fields || !PRODUCT.equals(call.getData().opt("productId"))) {
            call.reject("Product unavailable", UNAVAILABLE);
            return false;
        }
        return true;
    }

    @PluginMethod public void lookup(PluginCall call) {
        main.post(() -> { if (validate(call, 1)) withClient(call, () -> details(call, null, false)); });
    }

    @PluginMethod public void prepare(PluginCall call) {
        purchase(call, true);
    }

    @PluginMethod public void buy(PluginCall call) {
        purchase(call, false);
    }

    private void purchase(PluginCall call, boolean prepare) {
        main.post(() -> {
            boolean confirm = !prepare && call.getData().has("launchId");
            if (!validate(call, confirm ? 4 : 3)) return;
            if (flow != null) { call.reject("Purchase in progress", "PLAY_IN_PROGRESS"); return; }
            if (!call.getString("obfuscatedAccountId", "").matches("[A-Za-z0-9_-]{22,64}")
                || !call.getString("priceMicros", "").matches("[1-9][0-9]{0,15}")) {
                call.reject("Invalid purchase request", UNAVAILABLE);
                return;
            }
            byte[] session = currentSession();
            if (session == null) { call.reject("Session unavailable", NOT_LAUNCHED); return; }
            if (confirm) {
                BillingFlowParams params = permit.take(call.getString("launchId"), call.getString("obfuscatedAccountId"),
                    call.getString("priceMicros"), session, SystemClock.elapsedRealtime());
                if (params == null) { call.reject("Quote expired", NOT_LAUNCHED); return; }
                clearQuote();
                flow = call;
                deadline(call, 15000);
                run(call, () -> launch(call, params));
                return;
            }
            clearQuote();
            flow = call;
            // Older WebViews use buy without a launch ID and still require a fresh price.
            withClient(call, () -> details(call, session, prepare));
        });
    }

    private void details(PluginCall call, byte[] session, boolean prepare) {
        QueryProductDetailsParams.Product product = QueryProductDetailsParams.Product.newBuilder()
            .setProductType(BillingClient.ProductType.INAPP).setProductId(PRODUCT).build();
        QueryProductDetailsParams request = QueryProductDetailsParams.newBuilder()
            .setProductList(Collections.singletonList(product)).build();
        client.queryProductDetailsAsync(request, (result, data) -> main.post(() -> {
            if (!deadlines.containsKey(call)) return;
            run(call, () -> {
                if (!firstParty() || result.getResponseCode() != BillingClient.BillingResponseCode.OK
                    || data.getProductDetailsList().size() != 1 || !data.getUnfetchedProductList().isEmpty()) {
                    finish(call, null, UNAVAILABLE);
                    return;
                }
                ProductDetails item = data.getProductDetailsList().get(0);
                List<ProductDetails.OneTimePurchaseOfferDetails> offers = item.getOneTimePurchaseOfferDetailsList();
                if (!PRODUCT.equals(item.getProductId()) || !BillingClient.ProductType.INAPP.equals(item.getProductType())
                    || offers == null || offers.size() != 1) { finish(call, null, UNAVAILABLE); return; }
                ProductDetails.OneTimePurchaseOfferDetails offer = offers.get(0);
                if (offer.getOfferId() != null || offer.getDiscountDisplayInfo() != null || offer.getPriceAmountMicros() <= 0
                    || offer.getFormattedPrice().isEmpty() || !offer.getPriceCurrencyCode().matches("[A-Z]{3}")) {
                    finish(call, null, UNAVAILABLE);
                    return;
                }
                String micros = Long.toString(offer.getPriceAmountMicros());
                if (session == null) {
                    JSObject price = new JSObject();
                    price.put("productId", PRODUCT);
                    price.put("currency", offer.getPriceCurrencyCode());
                    price.put("priceMicros", micros);
                    price.put("formattedPrice", offer.getFormattedPrice());
                    finish(call, price, null);
                    return;
                }
                if (!"SGD".equals(offer.getPriceCurrencyCode()) || !micros.equals(call.getString("priceMicros"))) {
                    finish(call, null, "PLAY_PRICE_CHANGED");
                    return;
                }
                byte[] current = currentSession();
                if (!getActivity().hasWindowFocus() || current == null || !MessageDigest.isEqual(session, current)) {
                    finish(call, null, NOT_LAUNCHED);
                    return;
                }
                BillingFlowParams.ProductDetailsParams.Builder detail = BillingFlowParams.ProductDetailsParams.newBuilder()
                    .setProductDetails(item);
                if (offer.getOfferToken() != null && !offer.getOfferToken().isEmpty()) detail.setOfferToken(offer.getOfferToken());
                BillingFlowParams params = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(Collections.singletonList(detail.build()))
                    .setObfuscatedAccountId(call.getString("obfuscatedAccountId")).build();
                if (prepare) {
                    // The caller must still own a mounted sheet in the same session
                    // after this asynchronous quote. Preparing never opens Play.
                    String id = permit.issue(params, call.getString("obfuscatedAccountId"), micros, session, SystemClock.elapsedRealtime());
                    main.postDelayed(forgetQuote, PlayLaunchPermit.LIFETIME_MS);
                    JSObject resultData = new JSObject();
                    resultData.put("launchId", id);
                    finish(call, resultData, null);
                } else launch(call, params);
            });
        }));
    }

    private void launch(PluginCall call, BillingFlowParams params) {
        if (client == null || !firstParty() || !getActivity().hasWindowFocus()) {
            finish(call, null, NOT_LAUNCHED);
            return;
        }
        deadline(call, 180000);
        launched = true;
        BillingResult launch = client.launchBillingFlow(getActivity(), params);
        if (launch.getResponseCode() != BillingClient.BillingResponseCode.OK) updated(launch, null);
    }

    private JSObject receipts(List<Purchase> purchases, String expected) {
        JSArray items = new JSArray();
        if (purchases != null) for (Purchase p : purchases) {
            if (!p.getProducts().equals(Collections.singletonList(PRODUCT))) continue;
            if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED && p.getPurchaseState() != Purchase.PurchaseState.PENDING) continue;
            AccountIdentifiers ids = p.getAccountIdentifiers();
            if (expected != null && (ids == null || !expected.equals(ids.getObfuscatedAccountId()))) continue;
            JSObject item = new JSObject();
            item.put("purchaseToken", p.getPurchaseToken());
            item.put("pending", p.getPurchaseState() == Purchase.PurchaseState.PENDING);
            items.put(item);
        }
        JSObject data = new JSObject();
        data.put("purchases", items);
        return data;
    }

    private void updated(BillingResult result, List<Purchase> purchases) {
        if (destroyed) return;
        PluginCall current = flow;
        int code = result.getResponseCode();
        if (current != null && launched) {
            if (code == BillingClient.BillingResponseCode.OK) {
                run(current, () -> {
                    JSObject items = receipts(purchases, current.getString("obfuscatedAccountId"));
                    if (items.optJSONArray("purchases").length() > 0) finish(current, items, null);
                    else finish(current, null, "PLAY_OWNED"); // Recover without guessing which intent owns this token.
                });
            } else {
                finish(current, null, code == BillingClient.BillingResponseCode.USER_CANCELED ? "PLAY_CANCELLED"
                    : code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED ? "PLAY_OWNED" : UNAVAILABLE);
            }
        }
        if (firstParty() && code != BillingClient.BillingResponseCode.USER_CANCELED)
            getBridge().triggerWindowJSEvent("elynearPlayChanged");
    }

    @PluginMethod public void owned(PluginCall call) {
        main.post(() -> {
            if (!validate(call, 1)) return;
            withClient(call, () -> client.queryPurchasesAsync(QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.INAPP).build(), (response, purchases) -> main.post(() -> {
                if (!deadlines.containsKey(call)) return;
                run(call, () -> {
                    if (response.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                        JSObject owned = receipts(purchases, null);
                        owned.put("preparePurchase", true);
                        finish(call, owned, null);
                    } else finish(call, null, UNAVAILABLE);
                });
            })));
        });
    }

    @Override protected void handleOnPause() {
        // Play itself pauses the Activity. Keep its launched flow recoverable.
        clearQuote();
        if (flow != null && !launched) finish(flow, null, NOT_LAUNCHED);
        super.handleOnPause();
    }

    @Override protected void handleOnResume() {
        super.handleOnResume();
        if (client != null && firstParty()) getBridge().triggerWindowJSEvent("elynearPlayChanged");
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
        clearQuote();
        for (PluginCall call : new ArrayList<>(deadlines.keySet())) finish(call, null, UNAVAILABLE);
        disconnect();
        super.handleOnDestroy();
    }
}
