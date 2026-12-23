package com.myfin.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "MyfinSessionVault")
public class MyfinSessionVaultPlugin extends Plugin {
    private static final String ALIAS = "myfin.session.vault.v1";
    private static final String PREFS = "myfin_session_vault_v1";
    private static final String SESSION = "encrypted_session_v1";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        if (!create || prefs().contains(SESSION)) {
            throw new IllegalStateException("MYFIN session-vault key is missing; refusing to discard or replace an existing encrypted session.");
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(false)
            .build());
        return generator.generateKey();
    }
    private android.content.SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE);
    }

    @PluginMethod
    public void readSession(PluginCall call) {
        try {
            String stored = prefs().getString(SESSION, null);
            JSObject result = new JSObject();
            if (stored == null) {
                result.put("sessionJson", (String) null);
                call.resolve(result);
                return;
            }
            byte[] payload = Base64.decode(stored, Base64.NO_WRAP);
            if (payload.length <= IV_BYTES + 16) throw new IllegalStateException("Encrypted MYFIN session is truncated.");
            byte[] iv = java.util.Arrays.copyOfRange(payload, 0, IV_BYTES);
            byte[] ciphertext = java.util.Arrays.copyOfRange(payload, IV_BYTES, payload.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(TAG_BITS, iv));
            String sessionJson = new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
            result.put("sessionJson", sessionJson);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Unable to decrypt MYFIN session; refusing to reset the session vault.", e);
        }
    }

    @PluginMethod
    public void writeSession(PluginCall call) {
        try {
            String sessionJson = call.getString("sessionJson", "");
            if (sessionJson.length() < 2 || sessionJson.length() > 16384) throw new IllegalArgumentException("Invalid MYFIN session payload size.");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] iv = cipher.getIV();
            byte[] ciphertext = cipher.doFinal(sessionJson.getBytes(StandardCharsets.UTF_8));
            byte[] payload = new byte[iv.length + ciphertext.length];
            System.arraycopy(iv, 0, payload, 0, iv.length);
            System.arraycopy(ciphertext, 0, payload, iv.length, ciphertext.length);
            if (!prefs().edit().putString(SESSION, Base64.encodeToString(payload, Base64.NO_WRAP)).commit())
                throw new IllegalStateException("Unable to persist encrypted MYFIN session.");
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to encrypt and persist MYFIN session.", e);
        }
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        try {
            if (!prefs().edit().remove(SESSION).commit()) throw new IllegalStateException("Unable to clear MYFIN session.");
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to clear MYFIN session.", e);
        }
    }
}
