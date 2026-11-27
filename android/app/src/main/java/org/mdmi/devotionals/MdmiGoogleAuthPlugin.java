package org.mdmi.devotionals;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.tasks.Task;
import java.security.MessageDigest;

@CapacitorPlugin(name = "MdmiGoogleAuth")
public class MdmiGoogleAuthPlugin extends Plugin {
    private static final int SIGN_IN_CANCELLED = 12501;

    @PluginMethod
    public void getSigningInfo(PluginCall call) {
        JSObject info = new JSObject();
        info.put("packageName", getContext().getPackageName());
        info.put("sha1", getAppCertificateSha("SHA-1"));
        info.put("sha256", getAppCertificateSha("SHA-256"));
        call.resolve(info);
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            serverClientId = call.getString("clientId");
        }
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            serverClientId = getContext().getString(R.string.server_client_id);
        }

        GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestIdToken(serverClientId)
            .requestEmail()
            .requestProfile()
            .build();

        if (getActivity() == null) {
            call.reject("Activity unavailable for Google Sign-In.", "NO_ACTIVITY");
            return;
        }

        GoogleSignInClient client = GoogleSignIn.getClient(getActivity(), gso);

        // Clear cached Play Services selection so user gets a reliable chooser and fresh ID token
        client.signOut().addOnCompleteListener(getActivity(), task -> {
            if (getActivity() == null || getActivity().isFinishing()) {
                call.reject("Activity closed before Google Sign-In started.", "NO_ACTIVITY");
                return;
            }
            Intent signInIntent = client.getSignInIntent();
            startActivityForResult(call, signInIntent, "handleSignInResult");
        });
    }

    @ActivityCallback
    protected void handleSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }

        Intent data = result != null ? result.getData() : null;
        if (data == null && result != null && result.getResultCode() == Activity.RESULT_CANCELED) {
            call.reject("Sign in was cancelled.", String.valueOf(SIGN_IN_CANCELLED));
            return;
        }

        Task<GoogleSignInAccount> completedTask = GoogleSignIn.getSignedInAccountFromIntent(data);

        try {
            GoogleSignInAccount account = completedTask.getResult(ApiException.class);
            if (account == null) {
                call.reject("Google Sign-In returned no account.", "NO_ACCOUNT");
                return;
            }

            String idToken = account.getIdToken();
            if (idToken == null || idToken.trim().isEmpty()) {
                call.reject("Google Sign-In succeeded without an ID token. Check OAuth Web Client ID.", "NO_ID_TOKEN");
                return;
            }

            JSObject payload = new JSObject();
            payload.put("idToken", idToken);
            payload.put("email", account.getEmail());
            payload.put("displayName", account.getDisplayName());
            payload.put("photoUrl", account.getPhotoUrl() != null ? account.getPhotoUrl().toString() : null);
            call.resolve(payload);
        } catch (ApiException e) {
            int statusCode = e.getStatusCode();
            if (statusCode == SIGN_IN_CANCELLED) {
                call.reject("Sign in was cancelled.", String.valueOf(statusCode));
            } else if (statusCode == 10) {
                String runtimeSha1 = getAppCertificateSha("SHA-1");
                call.reject(
                    "Google Sign-In failed with status 10 (DEVELOPER_ERROR). Package: " +
                    getContext().getPackageName() + " SHA-1: " + runtimeSha1,
                    "10"
                );
            } else {
                call.reject("Google Sign-In failed with status " + statusCode + ": " + e.getMessage(), String.valueOf(statusCode));
            }
        } catch (Exception e) {
            call.reject("Google Sign-In error: " + e.getMessage(), "UNKNOWN");
        }
    }

    private String getAppCertificateSha(String algorithm) {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkg = getContext().getPackageName();
            Signature[] signatures;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo packageInfo = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                if (packageInfo.signingInfo == null) return "unknown";
                signatures = packageInfo.signingInfo.hasMultipleSigners()
                    ? packageInfo.signingInfo.getApkContentsSigners()
                    : packageInfo.signingInfo.getSigningCertificateHistory();
            } else {
                @SuppressWarnings("deprecation")
                PackageInfo packageInfo = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                @SuppressWarnings("deprecation")
                Signature[] legacySigs = packageInfo.signatures;
                signatures = legacySigs;
            }
            if (signatures == null || signatures.length == 0) return "unknown";
            MessageDigest md = MessageDigest.getInstance(algorithm);
            byte[] digest = md.digest(signatures[0].toByteArray());
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) hex.append(':');
                hex.append(String.format("%02X", digest[i]));
            }
            return hex.toString();
        } catch (Exception e) {
            return "error:" + e.getMessage();
        }
    }
}
