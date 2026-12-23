package com.myfin.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.content.SharedPreferences;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.text.SimpleDateFormat;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.crypto.SecretKeyFactory;
import javax.crypto.Mac;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.KeyGenerator;
import javax.crypto.spec.PBEKeySpec;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

/** Native, process-scoped owner authorization. No credential or verifier is returned to JavaScript. */
@CapacitorPlugin(name = "MyfinOwnerVault")
public final class MyfinOwnerVaultPlugin extends Plugin {
    private static final String PREFS = "myfin_local_owner_v1";
    private static final String OWNER_ID = "owner_id";
    private static final String DISPLAY_NAME = "display_name";
    private static final String LOCALE = "locale";
    private static final String CREATED_AT = "created_at";
    private static final String SALT = "credential_salt";
    private static final String VERIFIER = "credential_verifier";
    private static final String PIN_SALT = "pin_salt";
    private static final String PIN_VERIFIER = "pin_verifier";
    private static final String PIN_PEPPER_ALIAS = "myfin.owner.pin.pepper.v1";
    private static final String BIO_ALIAS = "myfin.owner.biometric.v1";
    private static final String BIO_CIPHERTEXT = "biometric_unlock_ciphertext";
    private static final String BIO_IV = "biometric_unlock_iv";
    private static final String BIO_DIGEST = "biometric_unlock_digest";
    private static final String FAILURES = "failed_attempts";
    private static final String LOCKED_UNTIL = "locked_until";
    private static final int ITERATIONS = 600000;
    private static final ExecutorService OWNER_KDF_EXECUTOR = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "myfin-owner-kdf");
        thread.setDaemon(true);
        return thread;
    });
    private static final int SALT_BYTES = 16;
    private static final int VERIFIER_BYTES = 32;
    private static final int MAX_FAILURES = 5;
    private static final long BASE_LOCK_MS = 30000L;
    private static volatile boolean unlocked = false;
    private static volatile JSObject activeSession = null;
    private static volatile long sessionExpiresAt = 0L;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isUnlocked() {
        if (unlocked && activeSession != null && System.currentTimeMillis() < sessionExpiresAt) return true;
        lockForLifecycle();
        return false;
    }

    private static final long LIFECYCLE_LOCK_GRACE_MS = 5L * 60L * 1000L;
    private static final Handler LIFECYCLE_HANDLER = new Handler(Looper.getMainLooper());
    private static Runnable pendingLifecycleLock;

    /** Schedule a background lock after a grace period so transient Activity stops do not interrupt active work. */
    public static synchronized void scheduleLifecycleLock() {
        if (pendingLifecycleLock != null) LIFECYCLE_HANDLER.removeCallbacks(pendingLifecycleLock);
        pendingLifecycleLock = () -> {
            synchronized (MyfinOwnerVaultPlugin.class) {
                pendingLifecycleLock = null;
                lockForLifecycle();
            }
        };
        LIFECYCLE_HANDLER.postDelayed(pendingLifecycleLock, LIFECYCLE_LOCK_GRACE_MS);
    }

    /** Cancel a pending background lock when the Activity returns to the foreground. */
    public static synchronized void cancelLifecycleLock() {
        if (pendingLifecycleLock != null) {
            LIFECYCLE_HANDLER.removeCallbacks(pendingLifecycleLock);
            pendingLifecycleLock = null;
        }
    }

    /** Explicit lock and delayed lifecycle lock both clear all owner-scoped business grants. */
    public static synchronized void lockForLifecycle() {
        cancelLifecycleLock();
        unlocked = false;
        activeSession = null;
        sessionExpiresAt = 0L;
        MyfinKeyVaultPlugin.lockAllBusinessDatabases();
    }

    private static void requireCompleteOwner(SharedPreferences p) {
        String id=p.getString(OWNER_ID,null), name=p.getString(DISPLAY_NAME,null);
        String locale=p.getString(LOCALE,null), created=p.getString(CREATED_AT,null);
        String salt=p.getString(SALT,null), verifier=p.getString(VERIFIER,null);
        if (id==null || name==null || locale==null || created==null || salt==null || verifier==null ||
            !(locale.equals("am") || locale.equals("en")) || name.trim().length()<2 ||
            Base64.decode(salt,Base64.NO_WRAP).length!=SALT_BYTES ||
            Base64.decode(verifier,Base64.NO_WRAP).length!=VERIFIER_BYTES) {
            throw new IllegalStateException("MYFIN local owner record is incomplete or corrupt. Data was not changed.");
        }
    }

    private static void validateProfile(String name, String locale) {
        if (name==null || name.trim().length()<2 || name.trim().length()>100)
            throw new IllegalArgumentException("Enter a display name between 2 and 100 characters.");
        if (!"am".equals(locale) && !"en".equals(locale))
            throw new IllegalArgumentException("Choose Amharic or English.");
    }

    private static char[] credential(PluginCall call) {
        String value=call.getString("credential","");
        if (value.length()<8 || value.length()>128)
            throw new IllegalArgumentException("Use an unlock passphrase between 8 and 128 characters.");
        return value.toCharArray();
    }

    private static byte[] derivePin(char[] pin, byte[] salt) throws Exception {
        long started=android.os.SystemClock.elapsedRealtime();
        PBEKeySpec spec=new PBEKeySpec(pin,salt,ITERATIONS,VERIFIER_BYTES*8);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        finally {
            spec.clearPassword();
            android.util.Log.i("MYFIN_OWNER_KDF_TIMING","PBKDF2WithHmacSHA256 purpose=pin iterations="+ITERATIONS+
                " elapsed_ms="+(android.os.SystemClock.elapsedRealtime()-started));
        }
    }

    private byte[] protectPinVerifier(byte[] derived) throws Exception {
        java.security.KeyStore store=java.security.KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        java.security.Key key=store.getKey(PIN_PEPPER_ALIAS,null);
        if(key==null){
            KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256,"AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(PIN_PEPPER_ALIAS,KeyProperties.PURPOSE_SIGN)
                .setDigests(KeyProperties.DIGEST_SHA256).build());
            key=generator.generateKey();
        }
        Mac mac=Mac.getInstance("HmacSHA256");mac.init(key);return mac.doFinal(derived);
    }

    private static byte[] derive(char[] credential, byte[] salt) throws Exception {
        long started=android.os.SystemClock.elapsedRealtime();
        PBEKeySpec spec=new PBEKeySpec(credential,salt,ITERATIONS,VERIFIER_BYTES*8);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        finally {
            spec.clearPassword();
            android.util.Log.i("MYFIN_OWNER_KDF_TIMING","PBKDF2WithHmacSHA256 iterations="+ITERATIONS+
                " elapsed_ms="+(android.os.SystemClock.elapsedRealtime()-started));
        }
    }

    private static String isoTimestamp(long timeMillis) {
        SimpleDateFormat format=new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(timeMillis));
    }

    private static JSObject session(SharedPreferences p) {
        JSObject owner=new JSObject();
        owner.put("ownerId",p.getString(OWNER_ID,""));
        owner.put("displayName",p.getString(DISPLAY_NAME,""));
        owner.put("locale",p.getString(LOCALE,"am"));
        owner.put("createdAt",p.getString(CREATED_AT,""));
        long now=System.currentTimeMillis();
        JSObject result=new JSObject();
        result.put("owner",owner);
        result.put("issuedAt",isoTimestamp(now));
        result.put("expiresAt",isoTimestamp(now+12L*60L*60L*1000L));
        return result;
    }

    private static synchronized void beginSession(SharedPreferences p) {
        activeSession=session(p);
        sessionExpiresAt=System.currentTimeMillis()+12L*60L*60L*1000L;
        unlocked=true;
        if (!p.edit().putInt(FAILURES,0).putLong(LOCKED_UNTIL,0L).commit()) {
            lockForLifecycle();
            throw new IllegalStateException("Unable to persist MYFIN owner unlock state.");
        }
    }

    @PluginMethod
    public synchronized void hasOwner(PluginCall call) {
        try {
            SharedPreferences p=prefs();
            boolean exists=p.contains(OWNER_ID) || p.contains(SALT) || p.contains(VERIFIER);
            if (exists) requireCompleteOwner(p);
            JSObject result=new JSObject();
            result.put("hasOwner",exists);
            call.resolve(result);
        } catch(Exception e) { call.reject("MYFIN local owner record is unavailable; refusing to reset it.",e); }
    }

    @PluginMethod
    public synchronized void enroll(PluginCall call) {
        char[] secret=null;
        try {
            SharedPreferences p=prefs();
            if (p.contains(OWNER_ID) || p.contains(SALT) || p.contains(VERIFIER))
                throw new IllegalStateException("A MYFIN local owner already exists. Unlock it instead.");
            String name=call.getString("displayName","");
            String locale=call.getString("locale","am");
            validateProfile(name,locale);
            secret=credential(call);
            byte[] salt=new byte[SALT_BYTES]; new SecureRandom().nextBytes(salt);
            byte[] verifier=derive(secret,salt);
            String id=UUID.randomUUID().toString();
            String created=isoTimestamp(System.currentTimeMillis());
            boolean saved=p.edit().putString(OWNER_ID,id).putString(DISPLAY_NAME,name.trim())
                .putString(LOCALE,locale).putString(CREATED_AT,created)
                .putString(SALT,Base64.encodeToString(salt,Base64.NO_WRAP))
                .putString(VERIFIER,Base64.encodeToString(verifier,Base64.NO_WRAP))
                .putInt(FAILURES,0).putLong(LOCKED_UNTIL,0L).commit();
            Arrays.fill(verifier,(byte)0);
            if(!saved) throw new IllegalStateException("Unable to persist MYFIN local owner securely.");
            beginSession(p);
            call.resolve(session(p));
        } catch(Exception e) { lockForLifecycle(); call.reject(e.getMessage()==null?"MYFIN owner enrollment failed.":e.getMessage(),e); }
        finally { if(secret!=null) Arrays.fill(secret,Character.MIN_VALUE); }
    }

    @PluginMethod
    public void unlock(PluginCall call) {
        final char[] secret;
        try {
            secret = credential(call);
        } catch (Exception e) {
            lockForLifecycle();
            call.reject(e.getMessage()==null?"Unable to unlock MYFIN.":e.getMessage(),e);
            return;
        }

        // PBKDF2 is deliberately isolated from the Capacitor plugin/bridge executor.
        // Keep the native call pending until the derivation and session transition finish;
        // resolving only after beginSession guarantees JavaScript receives the real result.
        try {
            OWNER_KDF_EXECUTOR.execute(() -> {
                byte[] expected = null;
                byte[] actual = null;
                try {
                    SharedPreferences p = prefs();
                    requireCompleteOwner(p);
                    long now = System.currentTimeMillis(), until = p.getLong(LOCKED_UNTIL,0L);
                    if (now < until) throw new IllegalStateException("Unlock is temporarily unavailable. Wait and try again.");

                    byte[] salt = Base64.decode(p.getString(SALT,""),Base64.NO_WRAP);
                    expected = Base64.decode(p.getString(VERIFIER,""),Base64.NO_WRAP);
                    actual = derive(secret,salt);
                    boolean matches = MessageDigest.isEqual(expected,actual);
                    Arrays.fill(actual,(byte)0);
                    actual = null;
                    Arrays.fill(expected,(byte)0);
                    expected = null;

                    if (!matches) {
                        int failures = p.getInt(FAILURES,0)+1;
                        long delay = failures<MAX_FAILURES?0L:Math.min(15*60*1000L,BASE_LOCK_MS*(1L<<Math.min(8,failures-MAX_FAILURES)));
                        if (!p.edit().putInt(FAILURES,failures).putLong(LOCKED_UNTIL,delay==0?0L:now+delay).commit()) {
                            throw new IllegalStateException("Unable to persist the MYFIN unlock throttle state.");
                        }
                        throw new SecurityException("Unable to unlock MYFIN. Check your passphrase and try again.");
                    }

                    beginSession(p);
                    JSObject unlockedSession = session(p);
                    call.resolve(unlockedSession);
                } catch (Exception e) {
                    lockForLifecycle();
                    call.reject(e.getMessage()==null?"Unable to unlock MYFIN.":e.getMessage(),e);
                } finally {
                    if (actual != null) Arrays.fill(actual,(byte)0);
                    if (expected != null) Arrays.fill(expected,(byte)0);
                    Arrays.fill(secret,Character.MIN_VALUE);
                }
            });
        } catch (RejectedExecutionException e) {
            Arrays.fill(secret,Character.MIN_VALUE);
            lockForLifecycle();
            call.reject("MYFIN owner unlock is busy. Try again.",e);
        }
    }

    @PluginMethod
    public synchronized void hasPin(PluginCall call) {
        JSObject result=new JSObject();result.put("hasPin",prefs().contains(PIN_SALT)&&prefs().contains(PIN_VERIFIER));call.resolve(result);
    }

    @PluginMethod
    public synchronized void setPin(PluginCall call) {
        char[] pin=null;byte[] derived=null;
        try{
            if(!isUnlocked())throw new SecurityException("Unlock MYFIN with your passphrase before setting a PIN.");
            String value=call.getString("pin","");
            if(!value.matches("[0-9]{6,12}"))throw new IllegalArgumentException("Use a 6 to 12 digit PIN.");
            pin=value.toCharArray();byte[] salt=new byte[SALT_BYTES];new SecureRandom().nextBytes(salt);
            derived=derivePin(pin,salt);byte[] verifier=protectPinVerifier(derived);
            if(!prefs().edit().putString(PIN_SALT,Base64.encodeToString(salt,Base64.NO_WRAP))
                .putString(PIN_VERIFIER,Base64.encodeToString(verifier,Base64.NO_WRAP)).commit())
                throw new IllegalStateException("Unable to save the local PIN.");
            Arrays.fill(verifier,(byte)0);call.resolve();
        }catch(Exception e){call.reject(e.getMessage()==null?"Unable to set MYFIN PIN.":e.getMessage(),e);}
        finally{if(pin!=null)Arrays.fill(pin,Character.MIN_VALUE);if(derived!=null)Arrays.fill(derived,(byte)0);}
    }

    @PluginMethod
    public void unlockWithPin(PluginCall call) {
        final char[] pin;
        try {
            String value=call.getString("pin","");
            if(!value.matches("[0-9]{6,12}"))throw new IllegalArgumentException("Enter your 6 to 12 digit PIN.");
            pin=value.toCharArray();
        } catch(Exception e) {
            lockForLifecycle();
            call.reject(e.getMessage()==null?"Unable to unlock MYFIN with PIN.":e.getMessage(),e);
            return;
        }
        try {
            OWNER_KDF_EXECUTOR.execute(() -> {
                byte[] derived=null, expected=null, actual=null;
                try {
                    SharedPreferences p=prefs();
                    requireCompleteOwner(p);
                    if(!p.contains(PIN_SALT)||!p.contains(PIN_VERIFIER))
                        throw new IllegalStateException("A local PIN has not been configured. Use your passphrase.");
                    long now=System.currentTimeMillis(), until=p.getLong(LOCKED_UNTIL,0L);
                    if(now<until)throw new IllegalStateException("Unlock is temporarily unavailable. Wait and try again.");
                    byte[] salt=Base64.decode(p.getString(PIN_SALT,""),Base64.NO_WRAP);
                    expected=Base64.decode(p.getString(PIN_VERIFIER,""),Base64.NO_WRAP);
                    derived=derivePin(pin,salt);
                    android.util.Log.i("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_DERIVE_COMPLETE");
                    actual=protectPinVerifier(derived);
                    android.util.Log.i("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_PEPPER_HMAC_COMPLETE");
                    boolean matches=MessageDigest.isEqual(expected,actual);
                    android.util.Log.i("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_VERIFIER_"+(matches?"MATCH":"MISMATCH"));
                    if(!matches) {
                        int failures=p.getInt(FAILURES,0)+1;
                        long delay=failures<MAX_FAILURES?0L:Math.min(15*60*1000L,BASE_LOCK_MS*(1L<<Math.min(8,failures-MAX_FAILURES)));
                        if(!p.edit().putInt(FAILURES,failures).putLong(LOCKED_UNTIL,delay==0?0L:now+delay).commit())
                            throw new IllegalStateException("Unable to persist the MYFIN unlock throttle state.");
                        throw new SecurityException("Unable to unlock MYFIN. Check your PIN and try again.");
                    }
                    beginSession(p);
                    JSObject unlockedSession=session(p);
                    android.util.Log.i("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_SESSION_ESTABLISHED");
                    // Deliver the one-shot result on the Android UI thread so the
                    // Capacitor WebView receives the native PIN result deterministically.
                    new Handler(Looper.getMainLooper()).post(() -> {
                        android.util.Log.i("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_RESULT_DELIVERED");
                        call.resolve(unlockedSession);
                    });
                } catch(Exception e) {
                    android.util.Log.e("MYFIN_OWNER_ACCEPTANCE","PIN_TRACE_REJECT_"+e.getClass().getSimpleName());
                    lockForLifecycle();
                    new Handler(Looper.getMainLooper()).post(() ->
                        call.reject(e.getMessage()==null?"Unable to unlock MYFIN with PIN.":e.getMessage(),e));
                } finally {
                    if(actual!=null)Arrays.fill(actual,(byte)0);
                    if(expected!=null)Arrays.fill(expected,(byte)0);
                    if(derived!=null)Arrays.fill(derived,(byte)0);
                    Arrays.fill(pin,Character.MIN_VALUE);
                }
            });
        } catch(RejectedExecutionException e) {
            Arrays.fill(pin,Character.MIN_VALUE);
            lockForLifecycle();
            call.reject("MYFIN PIN unlock is busy. Try again.",e);
        }
    }

    private SecretKey biometricKey(boolean create) throws Exception {
        java.security.KeyStore store=java.security.KeyStore.getInstance("AndroidKeyStore");store.load(null);
        if(store.containsAlias(BIO_ALIAS))return (SecretKey)store.getKey(BIO_ALIAS,null);
        if(!create)throw new IllegalStateException("Biometric unlock key is unavailable. Use your passphrase or PIN.");
        KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        KeyGenParameterSpec.Builder builder=new KeyGenParameterSpec.Builder(BIO_ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).setUserAuthenticationRequired(true);
        if(android.os.Build.VERSION.SDK_INT>=30)builder.setUserAuthenticationParameters(0,KeyProperties.AUTH_BIOMETRIC_STRONG);
        else builder.setUserAuthenticationValidityDurationSeconds(-1);
        if(android.os.Build.VERSION.SDK_INT>=24)builder.setInvalidatedByBiometricEnrollment(true);
        generator.init(builder.build());return generator.generateKey();
    }

    private BiometricPrompt biometricPrompt(PluginCall call, String title, BiometricPrompt.AuthenticationCallback callback) {
        call.setKeepAlive(true);
        return new BiometricPrompt((FragmentActivity)getActivity(),ContextCompat.getMainExecutor(getContext()),callback);
    }

    private BiometricPrompt.PromptInfo biometricPromptInfo(String title) {
        return new BiometricPrompt.PromptInfo.Builder().setTitle(title)
            .setSubtitle("Authenticate to unlock your encrypted MYFIN vault")
            .setNegativeButtonText("Use passphrase or PIN")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG).build();
    }

    @PluginMethod
    public synchronized void biometricStatus(PluginCall call) {
        JSObject result=new JSObject();
        boolean enabled=prefs().contains(BIO_CIPHERTEXT)&&prefs().contains(BIO_IV)&&prefs().contains(BIO_DIGEST);
        int available=BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
        result.put("enabled",enabled);
        result.put("available",available==BiometricManager.BIOMETRIC_SUCCESS);
        call.resolve(result);
    }

    @PluginMethod
    public synchronized void enableBiometric(PluginCall call) {
        try{
            if(!isUnlocked())throw new SecurityException("Unlock MYFIN with your passphrase or PIN before enabling biometrics.");
            int available=BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            if(available!=BiometricManager.BIOMETRIC_SUCCESS)throw new IllegalStateException("Strong biometric authentication is not enrolled or available on this device.");
            java.security.KeyStore store=java.security.KeyStore.getInstance("AndroidKeyStore");store.load(null);if(store.containsAlias(BIO_ALIAS))store.deleteEntry(BIO_ALIAS);
            SecretKey key=biometricKey(true);Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE,key);
            byte[] token=new byte[32];new SecureRandom().nextBytes(token);
            byte[] digest=MessageDigest.getInstance("SHA-256").digest(token);
            BiometricPrompt prompt=biometricPrompt(call,"Enable MYFIN biometric unlock",new BiometricPrompt.AuthenticationCallback(){
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result){
                    try{
                        Cipher authorized=result.getCryptoObject().getCipher();byte[] encrypted=authorized.doFinal(token);byte[] iv=authorized.getIV();
                        boolean saved=prefs().edit().putString(BIO_CIPHERTEXT,Base64.encodeToString(encrypted,Base64.NO_WRAP))
                            .putString(BIO_IV,Base64.encodeToString(iv,Base64.NO_WRAP)).putString(BIO_DIGEST,Base64.encodeToString(digest,Base64.NO_WRAP)).commit();
                        if(!saved)throw new IllegalStateException("Unable to save biometric unlock material.");
                        // The biometric system prompt may trigger Activity.onPause, which locks
                        // the process-scoped owner session. Re-establish it after the verified
                        // setup operation so the current unlocked workspace remains usable.
                        beginSession(prefs());
                        call.resolve();
                    }catch(Exception e){call.reject("Unable to enable MYFIN biometric unlock.",e);}
                    finally{Arrays.fill(token,(byte)0);Arrays.fill(digest,(byte)0);}
                }
                @Override public void onAuthenticationError(int code,CharSequence message){
                    Arrays.fill(token,(byte)0);Arrays.fill(digest,(byte)0);
                    try{beginSession(prefs());}catch(Exception restoreError){android.util.Log.e("MYFIN_BIOMETRIC","Unable to restore owner session after cancelled setup.",restoreError);}
                    call.reject("Biometric setup cancelled or unavailable: "+message);
                }
                @Override public void onAuthenticationFailed(){android.util.Log.w("MYFIN_BIOMETRIC","Biometric enrollment attempt not recognized.");}
            });
            prompt.authenticate(biometricPromptInfo("Enable MYFIN biometric unlock"),new BiometricPrompt.CryptoObject(cipher));
        }catch(Exception e){call.reject(e.getMessage()==null?"Unable to enable biometric unlock.":e.getMessage(),e);}
    }

    @PluginMethod
    public synchronized void unlockWithBiometric(PluginCall call) {
        try{
            SharedPreferences p=prefs();requireCompleteOwner(p);
            String storedCipher=p.getString(BIO_CIPHERTEXT,null),storedIv=p.getString(BIO_IV,null),storedDigest=p.getString(BIO_DIGEST,null);
            if(storedCipher==null||storedIv==null||storedDigest==null)throw new IllegalStateException("Biometric unlock is not enabled. Use your passphrase or PIN.");
            byte[] iv=Base64.decode(storedIv,Base64.NO_WRAP),ciphertext=Base64.decode(storedCipher,Base64.NO_WRAP),expected=Base64.decode(storedDigest,Base64.NO_WRAP);
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.DECRYPT_MODE,biometricKey(false),new GCMParameterSpec(128,iv));
            BiometricPrompt prompt=biometricPrompt(call,"Unlock MYFIN",new BiometricPrompt.AuthenticationCallback(){
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result){
                    byte[] token=null;
                    try{
                        token=result.getCryptoObject().getCipher().doFinal(ciphertext);
                        byte[] actual=MessageDigest.getInstance("SHA-256").digest(token);
                        boolean valid=MessageDigest.isEqual(expected,actual);Arrays.fill(actual,(byte)0);
                        if(!valid)throw new SecurityException("Biometric unlock verification failed.");
                        beginSession(p);call.resolve(session(p));
                    }catch(Exception e){lockForLifecycle();call.reject("Biometric unlock failed. Use your passphrase or PIN.",e);}
                    finally{if(token!=null)Arrays.fill(token,(byte)0);Arrays.fill(expected,(byte)0);Arrays.fill(ciphertext,(byte)0);}
                }
                @Override public void onAuthenticationError(int code,CharSequence message){call.reject("Biometric unlock cancelled or unavailable: "+message);}
                @Override public void onAuthenticationFailed(){android.util.Log.w("MYFIN_BIOMETRIC","Biometric unlock attempt not recognized.");}
            });
            prompt.authenticate(biometricPromptInfo("Unlock MYFIN"),new BiometricPrompt.CryptoObject(cipher));
        }catch(Exception e){call.reject(e.getMessage()==null?"Unable to unlock with biometrics.":e.getMessage(),e);}
    }

    @PluginMethod
    public synchronized void disableBiometric(PluginCall call) {
        try{
            if(!isUnlocked())throw new SecurityException("Unlock MYFIN before changing biometric settings.");
            java.security.KeyStore store=java.security.KeyStore.getInstance("AndroidKeyStore");store.load(null);if(store.containsAlias(BIO_ALIAS))store.deleteEntry(BIO_ALIAS);
            if(!prefs().edit().remove(BIO_CIPHERTEXT).remove(BIO_IV).remove(BIO_DIGEST).commit())throw new IllegalStateException("Unable to remove biometric settings.");
            call.resolve();
        }catch(Exception e){call.reject("Unable to disable biometric unlock.",e);}
    }

    @PluginMethod
    public synchronized void currentSession(PluginCall call) {
        JSObject result=new JSObject();
        if(isUnlocked() && activeSession!=null) result.put("session",activeSession);
        else result.put("session",(JSObject)null);
        call.resolve(result);
    }

    @PluginMethod
    public synchronized void isUnlocked(PluginCall call) {
        JSObject result=new JSObject(); result.put("unlocked",isUnlocked()); call.resolve(result);
    }

    @PluginMethod
    public synchronized void lock(PluginCall call) {
        lockForLifecycle();
        JSObject result=new JSObject(); result.put("locked",true); call.resolve(result);
    }

    /** Test-build-only log marker for emulator acceptance; never accepts secrets or arbitrary log text. */
    @PluginMethod
    public void recordAcceptanceMarker(PluginCall call) {
        if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            call.reject("Owner-vault acceptance markers are debug-build only.");
            return;
        }
        String marker=call.getString("marker","");
        if (!marker.matches("[A-Z0-9_]{1,80}")) {
            call.reject("Invalid owner-vault acceptance marker.");
            return;
        }
        android.util.Log.i("MYFIN_OWNER_ACCEPTANCE", marker);
        call.resolve();
    }
}
