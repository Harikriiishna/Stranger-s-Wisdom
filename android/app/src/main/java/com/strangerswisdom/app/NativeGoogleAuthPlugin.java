package com.strangerswisdom.app;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException;
import java.security.MessageDigest;

@CapacitorPlugin(name = "NativeGoogleAuth")
public class NativeGoogleAuthPlugin extends Plugin {

    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Missing Google OAuth client ID configuration.", "MISSING_CLIENT_ID");
            return;
        }

        if (getActivity() == null) {
            call.reject("Android activity is not available for sign-in.", "NO_ACTIVITY");
            return;
        }

        CredentialManager credentialManager = CredentialManager.create(getActivity());
        GetSignInWithGoogleOption signInWithGoogleOption =
            new GetSignInWithGoogleOption.Builder(serverClientId.trim()).build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
            .addCredentialOption(signInWithGoogleOption)
            .build();

        credentialManager.getCredentialAsync(
            getActivity(),
            request,
            null,
            ContextCompat.getMainExecutor(getActivity()),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(@NonNull GetCredentialResponse result) {
                    Credential credential = result.getCredential();
                    if (
                        credential instanceof CustomCredential &&
                        GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(
                            credential.getType()
                        )
                    ) {
                        try {
                            GoogleIdTokenCredential googleIdTokenCredential =
                                GoogleIdTokenCredential.createFrom(credential.getData());
                            String idToken = googleIdTokenCredential.getIdToken();
                            if (idToken == null || idToken.trim().isEmpty()) {
                                call.reject("Google sign-in did not return an ID token.", "MISSING_ID_TOKEN");
                                return;
                            }
                            JSObject ret = new JSObject();
                            ret.put("idToken", idToken);
                            call.resolve(ret);
                        } catch (GoogleIdTokenParsingException e) {
                            call.reject(
                                "Unable to parse Google sign-in token: " + e.getMessage(),
                                "TOKEN_PARSE_ERROR",
                                e
                            );
                        }
                    } else {
                        call.reject("Unexpected credential type returned by Google.", "UNEXPECTED_CREDENTIAL");
                    }
                }

                @Override
                public void onError(@NonNull GetCredentialException e) {
                    if (e instanceof GetCredentialCancellationException) {
                        call.reject("Google sign-in was cancelled.", "CANCELLED", e);
                        return;
                    }

                    String rawMessage = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    boolean needsShaConfig =
                        e instanceof NoCredentialException ||
                        e instanceof GetCredentialProviderConfigurationException ||
                        rawMessage.contains("10:") ||
                        rawMessage.contains("16:") ||
                        rawMessage.contains("28444") ||
                        rawMessage.contains("DEVELOPER_ERROR") ||
                        rawMessage.contains("Cannot find a matching credential");

                    if (needsShaConfig) {
                        String sha1 = getAppSha1();
                        String details = sha1 != null
                            ? "Android package com.strangerswisdom.app (SHA-1: " + sha1 + ") is not authorized for Google Sign-In in Firebase Console."
                            : "Android package com.strangerswisdom.app is not authorized for Google Sign-In in Firebase Console.";
                        call.reject(details, "ANDROID_OAUTH_CONFIG", e);
                        return;
                    }

                    call.reject("Google sign-in failed: " + rawMessage, "SIGN_IN_FAILED", e);
                }
            }
        );
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        if (getActivity() == null) {
            call.resolve();
            return;
        }
        CredentialManager credentialManager = CredentialManager.create(getActivity());
        ClearCredentialStateRequest request = new ClearCredentialStateRequest();
        credentialManager.clearCredentialStateAsync(
            request,
            null,
            ContextCompat.getMainExecutor(getActivity()),
            new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override
                public void onResult(Void result) {
                    call.resolve();
                }

                @Override
                public void onError(@NonNull ClearCredentialException e) {
                    call.resolve();
                }
            }
        );
    }

    @SuppressWarnings("deprecation")
    private String getAppSha1() {
        try {
            PackageManager pm = getContext().getPackageManager();
            String packageName = getContext().getPackageName();
            Signature[] signatures = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo info = pm.getPackageInfo(
                    packageName,
                    PackageManager.GET_SIGNING_CERTIFICATES
                );
                if (info.signingInfo != null) {
                    signatures = info.signingInfo.hasMultipleSigners()
                        ? info.signingInfo.getApkContentsSigners()
                        : info.signingInfo.getSigningCertificateHistory();
                }
            } else {
                PackageInfo info = pm.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
                signatures = info.signatures;
            }
            if (signatures == null || signatures.length == 0) {
                return null;
            }
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            byte[] digest = md.digest(signatures[0].toByteArray());
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < digest.length; i++) {
                if (i > 0) hex.append(':');
                String part = Integer.toHexString(digest[i] & 0xFF).toUpperCase();
                if (part.length() == 1) hex.append('0');
                hex.append(part);
            }
            return hex.toString();
        } catch (Exception ignored) {
            return null;
        }
    }
}
