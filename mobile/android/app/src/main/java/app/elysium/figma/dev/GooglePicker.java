package app.elysium.figma.dev;

import android.app.Activity;
import android.content.Context;
import android.os.CancellationSignal;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.util.concurrent.Executor;

/** The explicit Google button always allows the user to choose the account. */
final class GooglePicker {
    interface Result { void finish(String token, String error); }

    static boolean available(Context context) {
        return !BuildConfig.GOOGLE_WEB_CLIENT_ID.isEmpty() &&
            GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == 0;
    }

    static void show(Activity activity, String nonce, CancellationSignal cancellation, Executor executor, Result result) {
        GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_WEB_CLIENT_ID)
            .setNonce(nonce).build();
        GetCredentialRequest request = new GetCredentialRequest.Builder().addCredentialOption(option).build();
        CredentialManager.create(activity).getCredentialAsync(activity, request, cancellation, executor,
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override public void onResult(GetCredentialResponse response) {
                    Credential credential = response.getCredential();
                    if (credential instanceof CustomCredential &&
                        GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                        try {
                            String token = GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken();
                            if (NativeAuthState.validGoogleToken(token)) {
                                result.finish(token, null);
                                return;
                            }
                        } catch (Exception ignored) { /* Never log a credential or an SDK exception. */ }
                    }
                    result.finish(null, "AUTH_PROVIDER_UNAVAILABLE");
                }
                @Override public void onError(GetCredentialException error) {
                    result.finish(null, error instanceof GetCredentialCancellationException
                        ? "AUTH_CANCELLED" : "AUTH_PROVIDER_UNAVAILABLE");
                }
            });
    }
    private GooglePicker() {}
}
