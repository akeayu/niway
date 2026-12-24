package com.myfin.app;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;
import android.content.SharedPreferences;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import net.zetetic.database.sqlcipher.SQLiteDatabase;
import net.zetetic.database.sqlcipher.SQLiteNotADatabaseException;

@CapacitorPlugin(name = "MyfinKeyVault")
public class MyfinKeyVaultPlugin extends Plugin {
    private static final String ALIAS = "myfin.database.key.wrap.v1";

    @Override
    public void load() {
        super.load();
        // The fresh-install emulator handoff is deliberately outside app data:
        // Android does not create files/ until Context.getFilesDir() is first
        // requested. Import only this fixed, adb-staged test file in debuggable
        // builds, before the WebView can ask the smoke flow to read it.
        if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) return;
        // External app storage is optional for this debug-only recovery handoff.
        // Emulators can report boot-complete while emulated storage is still unavailable;
        // absence of this optional staged file must never prevent native plugin startup.
        java.io.File external;
        try {
            external = getContext().getExternalFilesDir(null);
        } catch (RuntimeException unavailable) {
            trace("RECOVERY_BACKUP_IMPORT_SKIPPED externalDirUnavailable=" + unavailable.getClass().getSimpleName());
            return;
        }
        if (external == null) {
            trace("RECOVERY_BACKUP_IMPORT_SKIPPED externalDirUnavailable=true");
            return;
        }
        java.io.File staged = new java.io.File(external, "myfin-smoke-backup.json");
        trace("RECOVERY_BACKUP_IMPORT_CHECK externalDir=" + external.getAbsolutePath() +
            " stagedPath=" + staged.getAbsolutePath() + " stagedExists=" + staged.isFile() +
            " stagedBytes=" + (staged.isFile() ? staged.length() : 0));
        if (!staged.isFile()) return;
        java.io.File directory = getContext().getFilesDir();
        if (!directory.isDirectory() && !directory.mkdirs() && !directory.isDirectory()) {
            throw new IllegalStateException("Unable to create app-private files directory for staged recovery.");
        }
        java.io.File destination = new java.io.File(directory, "myfin-smoke-backup.json");
        try (java.io.FileInputStream input = new java.io.FileInputStream(staged);
             java.io.FileOutputStream output = new java.io.FileOutputStream(destination, false)) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            output.getFD().sync();
            if (destination.length() < 64) throw new IllegalStateException("Staged recovery backup is incomplete.");
            if (!staged.delete()) throw new IllegalStateException("Unable to remove external recovery staging file.");
            trace("RECOVERY_BACKUP_IMPORTED_FROM_DEVICE bytes=" + destination.length());
        } catch (Exception e) {
            trace("RECOVERY_BACKUP_IMPORT_ERROR " + e.getClass().getSimpleName());
            throw new IllegalStateException("Unable to import staged encrypted recovery backup.", e);
        }
    }
    private static final String PREFS = "myfin_key_vault_v1";
    private static final String ACTIVE = "wrapped_database_key";
    private static final String PENDING = "pending_wrapped_database_key";
    private static final String PENDING_ID = "pending_rotation_id";
    private static final int GCM_TAG_BITS = 128;
    private static final int KEY_BYTES = 32;
    private static final int PBKDF2_ITERATIONS = 600000;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, android.content.Context.MODE_PRIVATE);
    }

    private void trace(String step) { android.util.Log.i("MYFIN_KEYVAULT_TRACE", step); }

    /** Return bounded exception context for CI diagnosis; never log key material or arguments. */
    private String safeDiagnosticMessage(Exception error) {
        String message = error.getMessage();
        if (message == null) return "NO_MESSAGE";
        String sanitized = message.replaceAll("[A-Za-z0-9+/]{32,}={0,2}", "[REDACTED]")
            .replaceAll("(?i)(password|passphrase|secret|token)\\s*[:=]\\s*[^ ,;]+", "$1=[REDACTED]")
            .replaceAll("[\\r\\n\\t]", " ");
        return sanitized.substring(0, Math.min(sanitized.length(), 180));
    }

    private SecretKey wrappingKey(boolean createIfMissing) throws Exception {
        trace("WRAPPING_KEY_KEYSTORE_INSTANCE_BEGIN");
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        trace("WRAPPING_KEY_KEYSTORE_LOAD_BEGIN");
        ks.load(null);
        trace("WRAPPING_KEY_KEYSTORE_LOAD_COMPLETE");
        if (ks.containsAlias(ALIAS)) {
            trace("WRAPPING_KEY_ALIAS_PRESENT_GET_BEGIN");
            SecretKey existing = (SecretKey) ks.getKey(ALIAS, null);
            trace("WRAPPING_KEY_ALIAS_PRESENT_GET_COMPLETE");
            return existing;
        }
        if (!createIfMissing) throw new IllegalStateException("MYFIN Android Keystore wrapping key is missing; refusing to generate a replacement.");
        trace("WRAPPING_KEY_GENERATOR_BEGIN");
        javax.crypto.KeyGenerator generator = javax.crypto.KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(false)
            .build());
        trace("WRAPPING_KEY_GENERATE_BEGIN");
        SecretKey generated = generator.generateKey();
        trace("WRAPPING_KEY_GENERATE_COMPLETE");
        return generated;
    }

    private byte[] wrap(byte[] plaintext) throws Exception {
        trace("WRAP_CIPHER_BEGIN");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        trace("WRAP_KEY_FETCH_BEGIN");
        SecretKey key = wrappingKey(true);
        trace("WRAP_KEY_FETCH_COMPLETE");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        trace("WRAP_CIPHER_INIT_COMPLETE");
        byte[] iv = cipher.getIV();
        byte[] ciphertext = cipher.doFinal(plaintext);
        trace("WRAP_CIPHER_FINAL_COMPLETE");
        byte[] result = new byte[1 + iv.length + ciphertext.length];
        result[0] = (byte) iv.length;
        System.arraycopy(iv, 0, result, 1, iv.length);
        System.arraycopy(ciphertext, 0, result, 1 + iv.length, ciphertext.length);
        return result;
    }

    private byte[] unwrap(byte[] wrapped) throws Exception {
        trace("UNWRAP_BEGIN");
        int ivLength = wrapped[0] & 0xff;
        byte[] iv = java.util.Arrays.copyOfRange(wrapped, 1, 1 + ivLength);
        byte[] ciphertext = java.util.Arrays.copyOfRange(wrapped, 1 + ivLength, wrapped.length);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        trace("UNWRAP_KEY_FETCH_BEGIN");
        SecretKey key = wrappingKey(false);
        trace("UNWRAP_KEY_FETCH_COMPLETE");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        trace("UNWRAP_CIPHER_INIT_COMPLETE");
        byte[] plaintext = cipher.doFinal(ciphertext);
        trace("UNWRAP_CIPHER_FINAL_COMPLETE");
        return plaintext;
    }

    private java.io.File databaseFile(String database) {
        if (database == null || !database.matches("[a-zA-Z0-9_-]{1,64}"))
            throw new IllegalArgumentException("Invalid MYFIN database name.");
        return getContext().getDatabasePath(database + "SQLite.db");
    }

    private boolean hasProtectedDatabaseArtifacts() {
        java.io.File root = databaseFile("myfin_finance_v2").getParentFile();
        if (root == null) return false;
        java.io.File[] files = root.listFiles((directory, name) -> name.startsWith("myfin_") && name.endsWith("SQLite.db"));
        return files != null && files.length > 0;
    }

    private boolean hasBusinessDatabaseArtifacts() {
        java.io.File root = databaseFile("myfin_finance_v2").getParentFile();
        if (root == null) return false;
        java.io.File[] files = root.listFiles((directory, name) -> name.startsWith("myfin_business_") && name.endsWith("SQLite.db"));
        return files != null && files.length > 0;
    }

    private boolean hasDatabaseArtifacts(String database) {
        java.io.File file = databaseFile(database);
        String path = file.getAbsolutePath();
        String[] artifacts = { path, path + "-wal", path + "-shm", path + "-journal" };
        for (String artifact : artifacts) if (new java.io.File(artifact).isFile()) return true;
        return false;
    }

    private void refuseProvisioningIfDatabaseArtifactsExist(String database) {
        if (hasDatabaseArtifacts(database)) {
            throw new IllegalStateException("MYFIN encrypted database artifacts exist but this database has no active Keystore key. Refusing to generate a replacement key; restore the original key and database together.");
        }
    }

    private static final String BUSINESS_PEPPER_ALIAS = "myfin.business.password.pepper.v1";
    private static final java.util.Set<String> UNLOCKED_BUSINESS_DATABASES =
        java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static final int BUSINESS_PASSWORD_ITERATIONS = 600000;
    private static final int BUSINESS_MAX_FAILURES = 5;
    private static final long BUSINESS_BASE_LOCK_MS = 30000L;

    private void requireOwnerUnlocked() {
        if (BuildConfig.MYFIN_LOCAL_FIRST && !MyfinOwnerVaultPlugin.isUnlocked()) {
            throw new SecurityException("Unlock MYFIN before accessing the encrypted finance database.");
        }
    }

    private void validateBusinessDatabase(String database) {
        if (database == null || !database.matches("myfin_business_[a-f0-9]{32}"))
            throw new IllegalArgumentException("Invalid MYFIN business database identifier.");
    }

    /**
     * New installs use an independently wrapped SQLCipher key per database.
     * ACTIVE remains the legacy shared-key preference so existing installations
     * can continue opening databases created before database-scoped keys existed.
     */
    private String activePreference(String database) {
        if (database == null || !database.matches("[a-zA-Z0-9_-]{1,64}"))
            throw new IllegalArgumentException("Invalid MYFIN database name.");
        return ACTIVE + "_db_" + database;
    }

    private String storedActivePreference(String database) {
        String scoped = activePreference(database);
        return prefs().contains(scoped) ? scoped : ACTIVE;
    }
    private String pendingPreference(String database) {
        return PENDING;
    }
    private String pendingIdPreference(String database) {
        return PENDING_ID;
    }
    private String businessPreference(String field, String database) {
        validateBusinessDatabase(database);
        return "business_" + field + "_" + database;
    }

    private byte[] businessPasswordVerifier(char[] password, byte[] salt) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(password, salt, BUSINESS_PASSWORD_ITERATIONS, 256);
        byte[] derived;
        try { derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        finally { spec.clearPassword(); }
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            java.security.Key pepper = store.getKey(BUSINESS_PEPPER_ALIAS, null);
            if (pepper == null) {
                javax.crypto.KeyGenerator generator = javax.crypto.KeyGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore");
                generator.init(new KeyGenParameterSpec.Builder(BUSINESS_PEPPER_ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setDigests(KeyProperties.DIGEST_SHA256).build());
                pepper = generator.generateKey();
            }
            javax.crypto.Mac mac = javax.crypto.Mac.getInstance("HmacSHA256");
            mac.init(pepper);
            return mac.doFinal(derived);
        } finally { java.util.Arrays.fill(derived, (byte) 0); }
    }

    private void requireBusinessPassword(String database) {
        validateBusinessDatabase(database);
        String mode = prefs().getString(businessPreference("password_mode", database), null);
        if (!"personal".equals(mode) && !"business".equals(mode))
            throw new SecurityException("Business vault password mode is not configured.");
        if ("business".equals(mode) && !UNLOCKED_BUSINESS_DATABASES.contains(database))
            throw new SecurityException("Unlock this business vault with its business password first.");
    }

    @PluginMethod
    public synchronized void configureBusinessPassword(PluginCall call) {
        char[] password = null;
        byte[] salt = null, verifier = null;
        try {
            requireOwnerUnlocked();
            String database = call.getString("database", "");
            validateBusinessDatabase(database);
            String mode = call.getString("mode", "");
            if (!"personal".equals(mode) && !"business".equals(mode))
                throw new IllegalArgumentException("Choose personal-password or business-specific-password access.");
            String modePreference = businessPreference("password_mode", database);
            if (prefs().contains(modePreference) || databaseFile(database).exists())
                throw new IllegalStateException("An existing business vault cannot have its password mode replaced without a verified migration.");
            if (prefs().getString(PENDING, null) != null)
                throw new IllegalStateException("Finish the pending owner database-key rotation before registering a business.");
            SharedPreferences.Editor editor = prefs().edit()
                .putString(businessPreference("password_mode", database), mode);
            if ("business".equals(mode)) {
                String value = call.getString("password", "");
                if (value.length() < 10 || value.length() > 128)
                    throw new IllegalArgumentException("Use a business password between 10 and 128 characters.");
                password = value.toCharArray();
                salt = new byte[16];
                new SecureRandom().nextBytes(salt);
                verifier = businessPasswordVerifier(password, salt);
                editor.putString(businessPreference("password_salt", database), Base64.encodeToString(salt, Base64.NO_WRAP))
                    .putString(businessPreference("password_verifier", database), Base64.encodeToString(verifier, Base64.NO_WRAP));
            } else {
                editor.remove(businessPreference("password_salt", database))
                    .remove(businessPreference("password_verifier", database));
            }
            if (!editor.commit()) throw new IllegalStateException("Unable to persist business vault password policy.");
            UNLOCKED_BUSINESS_DATABASES.add(database);
            call.resolve();
        } catch (Exception e) { call.reject("Unable to configure business vault password policy.", e); }
        finally {
            if (password != null) java.util.Arrays.fill(password, '\0');
            if (salt != null) java.util.Arrays.fill(salt, (byte) 0);
            if (verifier != null) java.util.Arrays.fill(verifier, (byte) 0);
        }
    }

    @PluginMethod
    public synchronized void configureMigratedBusinessPassword(PluginCall call) {
        char[] password = null;
        byte[] salt = null, verifier = null;
        try {
            requireOwnerUnlocked();
            String database = call.getString("database", "");
            validateBusinessDatabase(database);
            if (!databaseFile(database).isFile()) throw new IllegalStateException("The restored business database is missing.");
            java.io.File journalFile = new java.io.File(new java.io.File(getContext().getFilesDir(), "niway-migration"), "journal.json");
            if (!journalFile.isFile() || journalFile.length() > 1024 * 1024) throw new SecurityException("No promoted NIWAY migration authorizes business password enrollment.");
            byte[] journalBytes = new byte[(int) journalFile.length()];
            try (java.io.FileInputStream input = new java.io.FileInputStream(journalFile)) {
                int offset = 0, count;
                while (offset < journalBytes.length && (count = input.read(journalBytes, offset, journalBytes.length - offset)) > 0) offset += count;
                if (offset != journalBytes.length) throw new java.io.IOException("Migration journal is truncated.");
            }
            org.json.JSONObject journal = new org.json.JSONObject(new String(journalBytes, java.nio.charset.StandardCharsets.UTF_8));
            org.json.JSONArray databases = journal.optJSONArray("databases");
            if (!"PROMOTED".equals(journal.optString("status")) || databases == null || !migrationJsonArrayContains(databases, database))
                throw new SecurityException("The promoted NIWAY migration does not authorize this business database.");
            String mode = call.getString("mode", "");
            if (!"personal".equals(mode) && !"business".equals(mode)) throw new IllegalArgumentException("Invalid migrated business password mode.");
            String modePreference = businessPreference("password_mode", database);
            if (prefs().contains(modePreference)) throw new IllegalStateException("Business unlock has already been reconfigured; refusing to replace it.");
            SharedPreferences.Editor editor = prefs().edit().putString(modePreference, mode);
            if ("business".equals(mode)) {
                String value = call.getString("password", "");
                if (value.length() < 10 || value.length() > 128) throw new IllegalArgumentException("Use a business password between 10 and 128 characters.");
                password = value.toCharArray(); salt = new byte[16]; new SecureRandom().nextBytes(salt);
                verifier = businessPasswordVerifier(password, salt);
                editor.putString(businessPreference("password_salt", database), Base64.encodeToString(salt, Base64.NO_WRAP))
                    .putString(businessPreference("password_verifier", database), Base64.encodeToString(verifier, Base64.NO_WRAP));
            }
            if (!editor.commit()) throw new IllegalStateException("Unable to persist migrated business unlock settings.");
            UNLOCKED_BUSINESS_DATABASES.add(database);
            call.resolve();
        } catch (Exception error) { call.reject("Unable to reconfigure the restored business vault.", error); }
        finally {
            if (password != null) java.util.Arrays.fill(password, '\0');
            if (salt != null) java.util.Arrays.fill(salt, (byte) 0);
            if (verifier != null) java.util.Arrays.fill(verifier, (byte) 0);
        }
    }

    @PluginMethod
    public synchronized void unlockBusinessDatabase(PluginCall call) {
        char[] password = null;
        byte[] derived = null, expected = null, actual = null;
        try {
            requireOwnerUnlocked();
            String database = call.getString("database", "");
            validateBusinessDatabase(database);
            if (!"business".equals(prefs().getString(businessPreference("password_mode", database), null)))
                throw new IllegalStateException("This business uses the personal MYFIN password.");
            long now = System.currentTimeMillis();
            String lockedKey = businessPreference("locked_until", database);
            long lockedUntil = prefs().getLong(lockedKey, 0L);
            if (now < lockedUntil) throw new SecurityException("Business unlock is temporarily unavailable. Wait and try again.");
            String value = call.getString("password", "");
            if (value.length() < 10 || value.length() > 128) throw new IllegalArgumentException("Enter the business password.");
            password = value.toCharArray();
            byte[] salt = Base64.decode(prefs().getString(businessPreference("password_salt", database), ""), Base64.NO_WRAP);
            expected = Base64.decode(prefs().getString(businessPreference("password_verifier", database), ""), Base64.NO_WRAP);
            actual = businessPasswordVerifier(password, salt);
            boolean valid = java.security.MessageDigest.isEqual(expected, actual);
            if (!valid) {
                String failuresKey = businessPreference("failures", database);
                int failures = prefs().getInt(failuresKey, 0) + 1;
                long delay = failures < BUSINESS_MAX_FAILURES ? 0L :
                    Math.min(15 * 60 * 1000L, BUSINESS_BASE_LOCK_MS * (1L << Math.min(8, failures - BUSINESS_MAX_FAILURES)));
                if (!prefs().edit().putInt(failuresKey, failures).putLong(lockedKey, delay == 0L ? 0L : now + delay).commit())
                    throw new IllegalStateException("Unable to persist business unlock throttle state.");
                throw new SecurityException("Incorrect business password.");
            }
            if (!prefs().edit().remove(businessPreference("failures", database)).remove(lockedKey).commit())
                throw new IllegalStateException("Unable to reset business unlock throttle state.");
            UNLOCKED_BUSINESS_DATABASES.add(database);
            JSObject result = new JSObject(); result.put("unlocked", true); call.resolve(result);
        } catch (Exception e) { call.reject(e.getMessage() == null ? "Unable to unlock business vault." : e.getMessage(), e); }
        finally {
            if (password != null) java.util.Arrays.fill(password, '\0');
            if (derived != null) java.util.Arrays.fill(derived, (byte) 0);
            if (expected != null) java.util.Arrays.fill(expected, (byte) 0);
            if (actual != null) java.util.Arrays.fill(actual, (byte) 0);
        }
    }

    public static void lockAllBusinessDatabases() { UNLOCKED_BUSINESS_DATABASES.clear(); }

    @PluginMethod
    public synchronized void businessVaultStatus(PluginCall call) {
        try {
            String database = call.getString("database", "");
            validateBusinessDatabase(database);
            String mode = prefs().getString(businessPreference("password_mode", database), null);
            JSObject result = new JSObject();
            result.put("mode", mode == null ? "unconfigured" : mode);
            result.put("unlocked", UNLOCKED_BUSINESS_DATABASES.contains(database));
            call.resolve(result);
        } catch (Exception e) { call.reject("Unable to inspect business vault status.", e); }
    }

    @PluginMethod
    public synchronized void lockBusinessDatabase(PluginCall call) {
        try {
            String database = call.getString("database", "");
            validateBusinessDatabase(database);
            UNLOCKED_BUSINESS_DATABASES.remove(database);
            JSObject result = new JSObject(); result.put("locked", true); call.resolve(result);
        } catch (Exception e) { call.reject("Unable to lock business vault.", e); }
    }

    private byte[] activeKey(String database) throws Exception {
        boolean acceptanceFixtureMode =
            (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
            prefs().getBoolean("niway_acceptance_fixture_mode", false);
        if (acceptanceFixtureMode) {
            if (!isAcceptanceFixtureDatabase(database))
                throw new SecurityException("Acceptance fixture mode is restricted to explicitly allowlisted synthetic test databases.");
        } else {
            requireOwnerUnlocked();
            if (database != null && database.startsWith("myfin_business_")) requireBusinessPassword(database);
        }
        String activePref = activePreference(database);
        trace("ACTIVE_KEY_PREF_READ_BEGIN");
        String stored = prefs().getString(activePref, null);
        if (stored == null && hasDatabaseArtifacts(database)) {
            // Backward compatibility applies only to an existing legacy file.
            // A newly created database must receive a fresh database-scoped key
            // even when an upgraded installation still has the legacy key.
            stored = prefs().getString(ACTIVE, null);
            if (stored != null) trace("ACTIVE_KEY_LEGACY_SHARED_KEY_FALLBACK");
        }
        trace("ACTIVE_KEY_PREF_READ_COMPLETE stored=" + (stored != null));
        if (stored == null) {
            refuseProvisioningIfDatabaseArtifactsExist(database);
            byte[] key = new byte[KEY_BYTES];
            new SecureRandom().nextBytes(key);
            trace("ACTIVE_KEY_NEW_WRAP_BEGIN");
            String wrapped = Base64.encodeToString(wrap(key), Base64.NO_WRAP);
            trace("ACTIVE_KEY_NEW_WRAP_COMPLETE");
            if (!prefs().edit().putString(activePref, wrapped).commit())
                throw new IllegalStateException("Unable to persist wrapped MYFIN database key.");
            trace("ACTIVE_KEY_NEW_PREF_COMMIT_COMPLETE");
            return key;
        }
        trace("ACTIVE_KEY_UNWRAP_BEGIN");
        byte[] unwrapped = unwrap(Base64.decode(stored, Base64.NO_WRAP));
        trace("ACTIVE_KEY_UNWRAP_COMPLETE");
        return unwrapped;
    }

    
    private static boolean migrationJsonArrayContains(org.json.JSONArray array, String value) {
        if (array == null) return false;
        for (int i = 0; i < array.length(); i++) if (value.equals(array.optString(i))) return true;
        return false;
    }

    private static boolean isNiwayMigrationDatabase(String database) {
        return "myfin_finance_v2".equals(database) ||
            (database != null && database.matches("myfin_business_[a-f0-9]{32}"));
    }

    private org.json.JSONObject requireMigrationJournal(String database, boolean allowPromoted) throws Exception {
        if (!isNiwayMigrationDatabase(database))
            throw new IllegalArgumentException("Invalid NIWAY migration database name.");
        java.io.File journalFile = new java.io.File(
            new java.io.File(getContext().getFilesDir(), "niway-migration"), "journal.json");
        if (!journalFile.isFile() || journalFile.length() < 2 || journalFile.length() > 1024 * 1024)
            throw new SecurityException("No NIWAY migration journal authorizes database-key access.");
        byte[] journalBytes = new byte[(int) journalFile.length()];
        try (java.io.FileInputStream input = new java.io.FileInputStream(journalFile)) {
            int offset = 0, count;
            while (offset < journalBytes.length &&
                (count = input.read(journalBytes, offset, journalBytes.length - offset)) > 0) offset += count;
            if (offset != journalBytes.length) throw new java.io.IOException("Migration journal is truncated.");
        }
        org.json.JSONObject journal = new org.json.JSONObject(
            new String(journalBytes, java.nio.charset.StandardCharsets.UTF_8));
        org.json.JSONArray databases = journal.optJSONArray("databases");
        String status = journal.optString("status");
        boolean authorizedStatus = "IMPORTING".equals(status) ||
            (allowPromoted && "PROMOTED".equals(status));
        if (!authorizedStatus || databases == null || !migrationJsonArrayContains(databases, database))
            throw new SecurityException("The migration journal does not authorize this database in its current state.");
        return journal;
    }

    private org.json.JSONObject requireImportingMigrationJournal(String database) throws Exception {
        boolean debugFixtureMode =
            (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
            prefs().getBoolean("niway_acceptance_fixture_mode", false);
        if (debugFixtureMode && "myfin_android_smoke".equals(database)) {
            trace("RECOVERY_FIXTURE_AUTHORIZED database=myfin_android_smoke");
            return null;
        }
        return requireMigrationJournal(database, false);
    }

    @PluginMethod
    public synchronized void getMigrationDatabaseKey(PluginCall call) {
        try {
            String database = call.getString("database", "");
            // Read-only verification remains authorized after promotion so an
            // already-promoted bundle can be checked idempotently. Key restore
            // and rollback cleanup remain restricted to IMPORTING.
            requireMigrationJournal(database, true);
            String wrapped = prefs().getString(activePreference(database), null);
            if (wrapped == null) throw new IllegalStateException("The recovered NIWAY database key has not been staged.");
            byte[] secret = unwrap(Base64.decode(wrapped, Base64.NO_WRAP));
            JSObject result = new JSObject(); result.put("secret", Base64.encodeToString(secret, Base64.NO_WRAP));
            call.resolve(result); java.util.Arrays.fill(secret, (byte) 0);
        } catch (Exception error) { call.reject("Unable to access the recovered NIWAY migration key.", error); }
    }

    @PluginMethod
    public synchronized void discardMigrationDatabaseKey(PluginCall call) {
        try {
            java.io.File journalFile = new java.io.File(
                new java.io.File(getContext().getFilesDir(), "niway-migration"), "journal.json");
            if (!journalFile.isFile() || journalFile.length() < 2 || journalFile.length() > 1024 * 1024)
                throw new SecurityException("No active NIWAY migration journal authorizes key cleanup.");
            byte[] journalBytes = new byte[(int) journalFile.length()];
            try (java.io.FileInputStream input = new java.io.FileInputStream(journalFile)) {
                int offset = 0, count;
                while (offset < journalBytes.length &&
                    (count = input.read(journalBytes, offset, journalBytes.length - offset)) > 0) offset += count;
                if (offset != journalBytes.length) throw new java.io.IOException("Migration journal is truncated.");
            }
            org.json.JSONObject journal = new org.json.JSONObject(
                new String(journalBytes, java.nio.charset.StandardCharsets.UTF_8));
            org.json.JSONArray databases = journal.optJSONArray("databases");
            if (!"IMPORTING".equals(journal.optString("status")) || databases == null || databases.length() < 1)
                throw new SecurityException("Only an active incomplete migration can discard staged database keys.");
            SharedPreferences.Editor editor = prefs().edit();
            for (int i = 0; i < databases.length(); i++) {
                String database = databases.optString(i, "");
                if (!isNiwayMigrationDatabase(database))
                    throw new SecurityException("Migration journal contains an invalid database identifier.");
                if (hasDatabaseArtifacts(database))
                    throw new IllegalStateException("Cannot discard the staged key while database artifacts remain: " + database);
                editor.remove(activePreference(database));
            }
            // Never delete the legacy shared key; it may still protect unrelated
            // MYFIN databases on an upgraded installation.
            if (!editor.commit()) throw new IllegalStateException("Unable to discard the staged NIWAY database keys.");
            call.resolve();
        } catch (Exception error) { call.reject("Unable to discard the staged NIWAY migration keys.", error); }
    }

/** Enables a tightly scoped synthetic-database fixture path in debuggable NIWAY builds only. */
    @PluginMethod
    public void enableAcceptanceFixtureMode(PluginCall call) {
        try {
            if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0)
                throw new SecurityException("Acceptance fixture mode is debug-build only.");
            if (!prefs().edit().putBoolean("niway_acceptance_fixture_mode", true).commit())
                throw new IllegalStateException("Unable to enable isolated acceptance fixture mode.");
            call.resolve();
        } catch (Exception error) { call.reject("Unable to enable debug acceptance fixture mode.", error); }
    }

    /**
     * Exact source-database allowlist for debug-only migration fixtures.
     * Do not add production database identifiers or broaden this to a prefix/pattern.
     */
    static boolean isAcceptanceFixtureDatabase(String database) {
        return "niway_acceptance_personal_source".equals(database) ||
            "niway_acceptance_business_source".equals(database) ||
            "myfin_android_smoke".equals(database) ||
            "myfin_journal_smoke".equals(database);
    }

    @PluginMethod
    public void getOrCreateDatabaseKey(PluginCall call) {
        trace("GET_OR_CREATE_CALL_BEGIN");
        try {
            String database = call.getString("database", "");
            JSObject ret = new JSObject();
            ret.put("secret", Base64.encodeToString(activeKey(database), Base64.NO_WRAP));
            trace("GET_OR_CREATE_ACTIVE_KEY_COMPLETE");
            call.resolve(ret);
            trace("GET_OR_CREATE_CALL_RESOLVED");
        } catch (Exception e) { trace("GET_OR_CREATE_ERROR type=" + e.getClass().getName() + " message=" + safeDiagnosticMessage(e)); call.reject("MYFIN Keystore key unavailable.", e); }
    }

    @PluginMethod
    public void verifyMissingKeyFailsClosed(PluginCall call) {
        String original = null;
        try {
            if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0)
                throw new SecurityException("The missing-key destructive probe is debug-build only.");
            String database = call.getString("database", "");
            java.io.File file = databaseFile(database);
            if (!file.isFile()) throw new IllegalStateException("The fail-closed probe requires an existing database file.");
            String activePref = storedActivePreference(database);
            original = prefs().getString(activePref, null);
            if (original == null) throw new IllegalStateException("The fail-closed probe requires an active wrapped key.");
            if (!prefs().edit().remove(activePref).commit()) throw new IllegalStateException("Unable to stage missing-key probe.");
            boolean refused = false;
            try {
                activeKey(database);
            } catch (IllegalStateException expected) {
                refused = expected.getMessage() != null && expected.getMessage().contains("artifacts exist");
            }
            if (!refused) throw new IllegalStateException("MYFIN silently provisioned a replacement key when an existing database had no active key.");
            if (prefs().contains(activePref)) throw new IllegalStateException("MYFIN persisted a replacement key during the missing-key probe.");
            JSObject ret = new JSObject();
            ret.put("protected", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("MYFIN missing-key fail-closed probe failed.", e);
        } finally {
            if (original != null && !prefs().edit().putString(storedActivePreference(call.getString("database", "")), original).commit()) {
                android.util.Log.e("MyfinKeyVault", "CRITICAL: unable to restore original wrapped key after debug probe.");
            }
        }
    }

    @PluginMethod
    public void verifyKeystoreAliasLossFailsClosed(PluginCall call) {
        try {
            if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0)
                throw new SecurityException("The Keystore-alias-loss destructive probe is debug-build only.");
            String database = call.getString("database", "");
            java.io.File file = databaseFile(database);
            if (!file.isFile()) throw new IllegalStateException("The alias-loss probe requires an existing encrypted database file.");
            String activePref = storedActivePreference(database);
            String wrapped = prefs().getString(activePref, null);
            if (wrapped == null) throw new IllegalStateException("The alias-loss probe requires an active wrapped database key.");
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias(ALIAS)) throw new IllegalStateException("The alias-loss probe requires the original Android Keystore alias.");
            ks.deleteEntry(ALIAS);
            if (ks.containsAlias(ALIAS)) throw new IllegalStateException("Android Keystore alias deletion did not take effect.");
            boolean refused = false;
            try {
                unwrap(Base64.decode(wrapped, Base64.NO_WRAP));
            } catch (Exception expected) {
                refused = expected.getMessage() != null &&
                    expected.getMessage().contains("wrapping key is missing");
            }
            if (!refused) throw new IllegalStateException("MYFIN did not fail closed after actual Android Keystore alias loss.");
            if (!wrapped.equals(prefs().getString(activePref, null)))
                throw new IllegalStateException("MYFIN modified the existing wrapped database key after alias loss.");
            ks.load(null);
            if (ks.containsAlias(ALIAS))
                throw new IllegalStateException("MYFIN silently provisioned a replacement Android Keystore alias after alias loss.");
            JSObject ret = new JSObject();
            ret.put("protected", true);
            ret.put("aliasAbsent", true);
            ret.put("wrappedKeyPreserved", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("MYFIN actual Keystore-alias-loss fail-closed probe failed.", e);
        }
    }

    @PluginMethod
    public void getKeystoreDiagnostics(PluginCall call) {
        trace("KEYSTORE_DIAGNOSTICS_CALL_BEGIN");
        try {
            SecretKey key = wrappingKey(false);
            trace("KEYSTORE_DIAGNOSTICS_KEY_FETCH_COMPLETE algorithm=" + key.getAlgorithm());
            // AndroidKeyStore is the provider; the secret-key algorithm is AES.
            javax.crypto.SecretKeyFactory factory =
                javax.crypto.SecretKeyFactory.getInstance(key.getAlgorithm(), "AndroidKeyStore");
            trace("KEYSTORE_DIAGNOSTICS_FACTORY_READY");
            android.security.keystore.KeyInfo info =
                (android.security.keystore.KeyInfo) factory.getKeySpec(key, android.security.keystore.KeyInfo.class);
            trace("KEYSTORE_DIAGNOSTICS_KEY_INFO_COMPLETE");
            boolean insideSecureHardware = info.isInsideSecureHardware();
            trace("KEYSTORE_DIAGNOSTICS_HARDWARE_RESULT insideSecureHardware=" + insideSecureHardware);
            JSObject ret = new JSObject();
            ret.put("insideSecureHardware", insideSecureHardware);
            String level = "UNKNOWN";
            boolean strongBox = false;
            if (android.os.Build.VERSION.SDK_INT >= 31) {
                int securityLevel = info.getSecurityLevel();
                trace("KEYSTORE_DIAGNOSTICS_SECURITY_LEVEL_RESULT value=" + securityLevel);
                if (securityLevel == android.security.keystore.KeyProperties.SECURITY_LEVEL_SOFTWARE) level = "SOFTWARE";
                else if (securityLevel == android.security.keystore.KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT) level = "TRUSTED_ENVIRONMENT";
                else if (securityLevel == android.security.keystore.KeyProperties.SECURITY_LEVEL_STRONGBOX) { level = "STRONGBOX"; strongBox = true; }
            } else if (insideSecureHardware) {
                level = "HARDWARE_UNSPECIFIED";
            } else {
                level = "SOFTWARE";
            }
            ret.put("securityLevel", level);
            ret.put("strongBoxBacked", strongBox);
            ret.put("androidApi", android.os.Build.VERSION.SDK_INT);
            ret.put("deviceModel", android.os.Build.MANUFACTURER + " " + android.os.Build.MODEL);
            call.resolve(ret);
            trace("KEYSTORE_DIAGNOSTICS_CALL_RESOLVED level=" + level);
        } catch (Exception e) {
            trace("KEYSTORE_DIAGNOSTICS_ERROR type=" + e.getClass().getSimpleName());
            call.reject("Unable to inspect MYFIN Android Keystore security level.", e);
        }
    }

    @PluginMethod
    public void verifyDatabaseKey(PluginCall call) {
        SQLiteDatabase database = null;
        trace("VERIFY_DATABASE_KEY_CALL_BEGIN");
        try {
            String name = call.getString("database", "");
            boolean acceptanceFixtureMode =
                (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
                prefs().getBoolean("niway_acceptance_fixture_mode", false) &&
                isAcceptanceFixtureDatabase(name);
            // CI-only synthetic databases use the same Android Keystore and SQLCipher
            // integrity checks, but do not require an enrolled owner session. This
            // exception is limited to the two fixed fixture names in debuggable builds.
            if (!acceptanceFixtureMode) requireOwnerUnlocked();
            String secret = call.getString("secret", "");
            if (!name.matches("[a-zA-Z0-9_-]{1,64}") || secret.isEmpty())
                throw new IllegalArgumentException("Invalid MYFIN database verification request.");
            java.io.File file = getContext().getDatabasePath(name + "SQLite.db");
            trace("VERIFY_DATABASE_KEY_FILE_CHECK exists=" + file.isFile());
            if (!file.isFile()) throw new java.io.FileNotFoundException("MYFIN database file does not exist.");
            System.loadLibrary("sqlcipher");
            trace("VERIFY_DATABASE_KEY_OPEN_BEGIN");
            database = SQLiteDatabase.openDatabase(
                file.getAbsolutePath(), secret, null, SQLiteDatabase.OPEN_READONLY, null
            );
            if (!database.isOpen()) throw new IllegalStateException("SQLCipher did not open the database.");
            trace("VERIFY_DATABASE_KEY_OPEN_COMPLETE");
            database.getVersion();
            trace("VERIFY_DATABASE_KEY_INTEGRITY_BEGIN");
            // SQLCipher's cipher_integrity_check is an error-reporting PRAGMA:
            // zero rows means every page HMAC verified; each returned row is an error.
            try (android.database.Cursor cursor = database.rawQuery("PRAGMA cipher_integrity_check", null)) {
                int rowCount = cursor.getCount();
                trace("VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_RESULT errorRows=" + rowCount);
                if (rowCount > 0) {
                    StringBuilder errors = new StringBuilder();
                    int columnCount = cursor.getColumnCount();
                    while (cursor.moveToNext()) {
                        if (errors.length() > 0) errors.append("; ");
                        errors.append(columnCount > 0 ? cursor.getString(0) : "unspecified SQLCipher page-integrity error");
                    }
                    throw new IllegalStateException("SQLCipher cipher_integrity_check reported page errors: " + errors);
                }
            }
            trace("VERIFY_DATABASE_KEY_CIPHER_INTEGRITY_COMPLETE");

            // Also run SQLite's logical b-tree check; unlike cipher_integrity_check,
            // integrity_check(1) returns the literal value "ok" for a healthy database.
            try (android.database.Cursor cursor = database.rawQuery("PRAGMA integrity_check(1)", null)) {
                if (!cursor.moveToFirst()) {
                    throw new IllegalStateException("SQLite integrity_check returned no result.");
                }
                String integrityResult = cursor.getString(0);
                trace("VERIFY_DATABASE_KEY_SQLITE_INTEGRITY_RESULT " + integrityResult);
                if (!"ok".equalsIgnoreCase(integrityResult)) {
                    throw new IllegalStateException("SQLite integrity_check reported: " + integrityResult);
                }
                if (cursor.moveToNext()) {
                    throw new IllegalStateException("SQLite integrity_check returned additional error rows.");
                }
            }
            trace("VERIFY_DATABASE_KEY_INTEGRITY_COMPLETE");
            JSObject ret = new JSObject();
            ret.put("valid", true);
            ret.put("cipherIntegrityErrorRows", 0);
            ret.put("sqliteIntegrityResult", "ok");
            call.resolve(ret);
            trace("VERIFY_DATABASE_KEY_RESOLVED");
        } catch (Exception e) {
            trace("VERIFY_DATABASE_KEY_ERROR type=" + e.getClass().getSimpleName());
            call.reject("SQLCipher database-key verification failed.", e);
        } finally {
            if (database != null) database.close();
        }
    }

    /**
     * Verify one named SQLCipher file with the supplied key. This deliberately
     * opens only databaseFile(database); it never enumerates plugin databases.
     */
    private boolean verifyDatabaseFileWithSecret(String databaseName, String secret) throws Exception {
        SQLiteDatabase opened = null;
        Exception verificationFailure = null;
        try {
            java.io.File file = databaseFile(databaseName);
            if (!file.isFile()) {
                throw new java.io.FileNotFoundException("The named SQLCipher database does not exist.");
            }
            System.loadLibrary("sqlcipher");
            try {
                opened = SQLiteDatabase.openDatabase(
                    file.getAbsolutePath(), secret, null, SQLiteDatabase.OPEN_READONLY, null
                );
            } catch (SQLiteNotADatabaseException rejectedKey) {
                // SQLITE_NOTADB is the explicit SQLCipher signal for a rejected key.
                // All other open and verification failures must reach the caller.
                return false;
            }
            if (!opened.isOpen()) {
                throw new IllegalStateException("SQLCipher returned a database that is not open.");
            }
            opened.getVersion();
            try (android.database.Cursor cursor = opened.rawQuery("PRAGMA cipher_integrity_check", null)) {
                if (cursor.getCount() != 0) {
                    throw new IllegalStateException("SQLCipher cipher_integrity_check reported errors.");
                }
            }
            try (android.database.Cursor cursor = opened.rawQuery("PRAGMA integrity_check(1)", null)) {
                if (!cursor.moveToFirst() || !"ok".equalsIgnoreCase(cursor.getString(0)) || cursor.moveToNext()) {
                    throw new IllegalStateException("SQLite integrity_check did not return exactly one ok row.");
                }
            }
            return true;
        } catch (Exception error) {
            verificationFailure = error;
            throw error;
        } finally {
            if (opened != null) {
                try {
                    opened.close();
                } catch (RuntimeException closeError) {
                    if (verificationFailure != null) {
                        verificationFailure.addSuppressed(closeError);
                    } else {
                        throw closeError;
                    }
                }
            }
        }
    }

    /**
     * Rekey exactly one SQLCipher file under its staged Keystore rotation.
     * The pending wrapped key is intentionally not promoted or removed here.
     */
    @PluginMethod
    public synchronized void rekeyDatabaseKey(PluginCall call) {
        trace("DATABASE_SCOPED_REKEY_CALL_BEGIN");
        SQLiteDatabase opened = null;
        byte[] requestedOld = null, requestedNew = null, active = null, pending = null;
        try {
            String name = call.getString("database", "");
            String rotationId = call.getString("rotationId", "");
            String oldSecret = call.getString("oldSecret", "");
            String newSecret = call.getString("newSecret", "");
            if (name == null || !name.matches("[a-zA-Z0-9_-]{1,64}") ||
                rotationId == null || rotationId.isEmpty() || oldSecret == null || newSecret == null)
                throw new IllegalArgumentException("Invalid database-scoped rekey request.");
            boolean acceptanceFixtureMode =
                (getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0 &&
                prefs().getBoolean("niway_acceptance_fixture_mode", false) &&
                isAcceptanceFixtureDatabase(name);
            if (!acceptanceFixtureMode) {
                requireOwnerUnlocked();
                if (name.startsWith("myfin_business_")) requireBusinessPassword(name);
            }

            requestedOld = Base64.decode(oldSecret, Base64.NO_WRAP);
            requestedNew = Base64.decode(newSecret, Base64.NO_WRAP);
            if (requestedOld.length != KEY_BYTES || requestedNew.length != KEY_BYTES ||
                java.security.MessageDigest.isEqual(requestedOld, requestedNew))
                throw new IllegalArgumentException("Database-scoped rekey keys are invalid.");

            String pendingDatabase = prefs().getString("pending_rotation_database", null);
            String storedRotationId = prefs().getString(pendingIdPreference(name), null);
            String wrappedPending = prefs().getString(pendingPreference(name), null);
            String wrappedActive = prefs().getString(storedActivePreference(name), null);
            if (!name.equals(pendingDatabase) || !rotationId.equals(storedRotationId) ||
                wrappedPending == null || wrappedActive == null)
                throw new SecurityException("The named database has no matching pending Keystore rotation.");

            active = unwrap(Base64.decode(wrappedActive, Base64.NO_WRAP));
            pending = unwrap(Base64.decode(wrappedPending, Base64.NO_WRAP));
            if (!java.security.MessageDigest.isEqual(requestedOld, active) ||
                !java.security.MessageDigest.isEqual(requestedNew, pending))
                throw new SecurityException("The requested rekey does not match the active and pending Keystore keys.");

            java.io.File file = databaseFile(name);
            if (!file.isFile()) throw new java.io.FileNotFoundException("The named SQLCipher database does not exist.");
            System.loadLibrary("sqlcipher");
            trace("DATABASE_SCOPED_REKEY_OPEN_BEGIN database=" + name);
            opened = SQLiteDatabase.openDatabase(
                file.getAbsolutePath(), oldSecret, null, SQLiteDatabase.OPEN_READWRITE, null
            );
            if (!opened.isOpen()) throw new IllegalStateException("SQLCipher did not open the named database with its old key.");
            opened.getVersion();
            trace("DATABASE_SCOPED_REKEY_OLD_KEY_ACCEPTED database=" + name);
            // PRAGMA rekey returns a single "ok" row. Use rawQuery rather than
            // execSQL, whose update/execute path rejects row-returning statements.
            try (android.database.Cursor cursor = opened.rawQuery(
                "PRAGMA rekey = '" + newSecret.replace("'", "''") + "'", null
            )) {
                if (!cursor.moveToFirst() || !"ok".equalsIgnoreCase(cursor.getString(0)) || cursor.moveToNext()) {
                    throw new IllegalStateException("SQLCipher PRAGMA rekey did not return exactly one ok row.");
                }
            }
            trace("DATABASE_SCOPED_REKEY_PRAGMA_COMPLETE database=" + name);
            opened.close();
            opened = null;

            if (!verifyDatabaseFileWithSecret(name, newSecret))
                throw new IllegalStateException("The named SQLCipher file failed cipher and SQLite integrity checks with the new key.");
            if (verifyDatabaseFileWithSecret(name, oldSecret))
                throw new IllegalStateException("The old key still opens the named SQLCipher file after rekey.");
            trace("DATABASE_SCOPED_REKEY_VERIFIED database=" + name);
            JSObject result = new JSObject();
            result.put("valid", true);
            result.put("cipherIntegrityErrorRows", 0);
            result.put("sqliteIntegrityResult", "ok");
            result.put("pendingPreserved", true);
            call.resolve(result);
        } catch (Exception error) {
            trace("DATABASE_SCOPED_REKEY_ERROR type=" + error.getClass().getSimpleName() + " message=" + safeDiagnosticMessage(error));
            call.reject("Unable to rekey the named MYFIN SQLCipher database.", error);
        } finally {
            if (opened != null) opened.close();
            if (requestedOld != null) java.util.Arrays.fill(requestedOld, (byte) 0);
            if (requestedNew != null) java.util.Arrays.fill(requestedNew, (byte) 0);
            if (active != null) java.util.Arrays.fill(active, (byte) 0);
            if (pending != null) java.util.Arrays.fill(pending, (byte) 0);
        }
    }

    @PluginMethod
    public void prepareDatabaseKeyRotation(PluginCall call) {
        try {
            String database = call.getString("database", "");
            if (database.startsWith("myfin_business_") || hasBusinessDatabaseArtifacts())
                throw new IllegalStateException("Owner database-key rotation is paused while business vault databases exist. A coordinated all-database rotation is required.");
            String pendingPref = pendingPreference(database);
            String pendingIdPref = pendingIdPreference(database);
            if (prefs().getString(pendingPref, null) != null || (!database.startsWith("myfin_business_") && prefs().getString(PENDING, null) != null)) throw new IllegalStateException("A database-key rotation is already pending.");
            byte[] oldKey = activeKey(database);
            byte[] newKey = new byte[KEY_BYTES];
            new SecureRandom().nextBytes(newKey);
            String rotationId = java.util.UUID.randomUUID().toString();
            boolean saved = prefs().edit()
                .putString(pendingPref, Base64.encodeToString(wrap(newKey), Base64.NO_WRAP))
                .putString(pendingIdPref, rotationId)
                .putString("pending_rotation_database", database).commit();
            if (!saved) throw new IllegalStateException("Unable to persist staged database-key rotation.");
            JSObject ret = new JSObject();
            ret.put("rotationId", rotationId);
            ret.put("oldSecret", Base64.encodeToString(oldKey, Base64.NO_WRAP));
            ret.put("newSecret", Base64.encodeToString(newKey, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) { call.reject("Unable to stage MYFIN database-key rotation.", e); }
    }

    @PluginMethod
    public void getPendingDatabaseKeyRotation(PluginCall call) {
        try {
            String database = call.getString("database", "");
            String pendingDatabase = prefs().getString("pending_rotation_database", null);
            if (pendingDatabase == null && !database.startsWith("myfin_business_") && prefs().getString(PENDING, null) != null) {
                pendingDatabase = database;
                prefs().edit().putString("pending_rotation_database", database).commit();
            }
            String pending = database.equals(pendingDatabase) ? prefs().getString(pendingPreference(database), null) : null;
            JSObject ret = new JSObject();
            ret.put("pending", pending != null);
            if (pending != null) {
                ret.put("rotationId", prefs().getString(pendingIdPreference(database), ""));
                ret.put("oldSecret", Base64.encodeToString(activeKey(database), Base64.NO_WRAP));
                ret.put("newSecret", Base64.encodeToString(unwrap(Base64.decode(pending, Base64.NO_WRAP)), Base64.NO_WRAP));
            }
            call.resolve(ret);
        } catch (Exception e) { call.reject("Unable to inspect pending MYFIN key rotation.", e); }
    }

    @PluginMethod
    public void commitDatabaseKeyRotation(PluginCall call) {
        try {
            requireOwnerUnlocked();
            String rotationId = call.getString("rotationId", "");
            String pendingDatabase = prefs().getString("pending_rotation_database", null);
            if (pendingDatabase == null) throw new IllegalStateException("No pending database was recorded.");
            String pendingId = prefs().getString(pendingIdPreference(pendingDatabase), null);
            String pending = prefs().getString(pendingPreference(pendingDatabase), null);
            if (pending == null || pendingId == null || !pendingId.equals(rotationId))
                throw new IllegalStateException("MYFIN key-rotation receipt does not match the pending operation.");
            if (!prefs().edit().putString(activePreference(pendingDatabase), pending)
                .remove(pendingPreference(pendingDatabase)).remove(pendingIdPreference(pendingDatabase))
                .remove("pending_rotation_database").commit())
                throw new IllegalStateException("Unable to commit MYFIN database-key rotation.");
            call.resolve();
        } catch (Exception e) { call.reject("Unable to commit MYFIN database-key rotation.", e); }
    }

    @PluginMethod
    public void abortDatabaseKeyRotation(PluginCall call) {
        try {
            requireOwnerUnlocked();
            String rotationId = call.getString("rotationId", "");
            String pendingDatabase = prefs().getString("pending_rotation_database", null);
            if (pendingDatabase == null) throw new IllegalStateException("No pending database was recorded.");
            String pendingId = prefs().getString(pendingIdPreference(pendingDatabase), null);
            if (pendingId == null || !pendingId.equals(rotationId))
                throw new IllegalStateException("MYFIN key-rotation receipt does not match the pending operation.");
            if (!prefs().edit().remove(pendingPreference(pendingDatabase)).remove(pendingIdPreference(pendingDatabase))
                .remove("pending_rotation_database").commit())
                throw new IllegalStateException("Unable to clear staged MYFIN key rotation.");
            call.resolve();
        } catch (Exception e) { call.reject("Unable to abort MYFIN database-key rotation.", e); }
    }

    @PluginMethod
    public void writeSmokeBackupFile(PluginCall call) {
        try {
            String content = call.getString("content", "");
            if (content.length() < 64 || content.length() > 100000000)
                throw new IllegalArgumentException("Invalid MYFIN smoke backup size.");
            java.io.File file = new java.io.File(getContext().getFilesDir(), "myfin-smoke-backup.json");
            try (java.io.FileOutputStream output = new java.io.FileOutputStream(file, false)) {
                output.write(content.getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
            }
            JSObject ret = new JSObject();
            ret.put("saved", true);
            call.resolve(ret);
        } catch (Exception e) { call.reject("Unable to stage encrypted MYFIN smoke backup.", e); }
    }

    @PluginMethod
    public void readSmokeBackupFile(PluginCall call) {
        trace("READ_SMOKE_BACKUP_CALL_BEGIN");
        try {
            java.io.File file = new java.io.File(getContext().getFilesDir(), "myfin-smoke-backup.json");
            trace("READ_SMOKE_BACKUP_FILE_CHECK exists=" + file.isFile());
            JSObject ret = new JSObject();
            if (!file.isFile()) {
                ret.put("content", (String) null);
                trace("READ_SMOKE_BACKUP_NO_FILE");
            } else {
                long length = file.length();
                trace("READ_SMOKE_BACKUP_FILE_SIZE bytes=" + length);
                if (length < 64 || length > 100000000) throw new IllegalStateException("Staged MYFIN smoke backup has an invalid size.");
                byte[] bytes = new byte[(int) length];
                try (java.io.FileInputStream input = new java.io.FileInputStream(file)) {
                    int offset = 0;
                    trace("READ_SMOKE_BACKUP_STREAM_BEGIN");
                    while (offset < bytes.length) {
                        int read = input.read(bytes, offset, bytes.length - offset);
                        if (read < 0) throw new java.io.EOFException("Unexpected end of staged backup file.");
                        offset += read;
                    }
                    trace("READ_SMOKE_BACKUP_STREAM_COMPLETE bytes=" + offset);
                }
                ret.put("content", new String(bytes, StandardCharsets.UTF_8));
            }
            trace("READ_SMOKE_BACKUP_RESOLVE_BEGIN");
            call.resolve(ret);
            trace("READ_SMOKE_BACKUP_RESOLVED");
        } catch (Exception e) {
            trace("READ_SMOKE_BACKUP_ERROR " + e.getClass().getSimpleName());
            call.reject("Unable to read staged encrypted MYFIN smoke backup.", e);
        }
    }

    @PluginMethod
    public void writeEncryptedBackupFile(PluginCall call) {
        try {
            requireOwnerUnlocked();
            String content = call.getString("content", "");
            if (content.length() < 64 || content.length() > 100000000)
                throw new IllegalArgumentException("Invalid encrypted MYFIN backup size.");
            java.io.File file = new java.io.File(getContext().getCacheDir(), "myfin-encrypted-backup.json");
            try (java.io.FileOutputStream output = new java.io.FileOutputStream(file, false)) {
                output.write(content.getBytes(StandardCharsets.UTF_8));
                output.getFD().sync();
            }
            if (!file.isFile() || file.length() < 64 || file.length() > 100000000)
                throw new IllegalStateException("Staged encrypted MYFIN backup failed size verification.");
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("bytes", file.length());
            call.resolve(ret);
        } catch (Exception e) { call.reject("Unable to stage encrypted MYFIN backup for export.", e); }
    }

    @PluginMethod
    public void exportEncryptedBackupFile(PluginCall call) {
        try {
            requireOwnerUnlocked();
            java.io.File file = new java.io.File(getContext().getCacheDir(), "myfin-encrypted-backup.json");
            if (!file.isFile() || file.length() < 64 || file.length() > 100000000)
                throw new IllegalStateException("No complete encrypted MYFIN backup is staged for export.");
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE, "MYFIN-encrypted-backup.json");
            startActivityForResult(call, intent, "handleUserEncryptedBackupExport");
        } catch (Exception e) { call.reject("Unable to open Android encrypted-backup destination picker.", e); }
    }

    @ActivityCallback
    private void handleUserEncryptedBackupExport(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null || result.getData().getData() == null) {
            call.reject("Encrypted MYFIN backup export was cancelled; the staged copy remains available for retry.");
            return;
        }
        Uri destination = result.getData().getData();
        java.io.File source = new java.io.File(getContext().getCacheDir(), "myfin-encrypted-backup.json");
        long copied = 0;
        try {
            requireOwnerUnlocked();
            if (!source.isFile() || source.length() < 64 || source.length() > 100000000)
                throw new IllegalStateException("The staged encrypted MYFIN backup is missing or invalid.");
            long expected = source.length();
            try (java.io.FileInputStream input = new java.io.FileInputStream(source);
                 java.io.OutputStream output = getContext().getContentResolver().openOutputStream(destination, "w")) {
                if (output == null) throw new IllegalStateException("Android did not provide a writable backup destination.");
                byte[] buffer = new byte[16384];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    copied += count;
                }
                output.flush();
            }
            if (copied != expected || copied < 64)
                throw new IllegalStateException("Encrypted MYFIN backup export size verification failed.");
            if (!source.delete()) throw new IllegalStateException("Backup was exported but the temporary staging file could not be removed.");
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("bytes", copied);
            ret.put("uri", destination.toString());
            call.resolve(ret);
        } catch (Exception e) { call.reject("Encrypted MYFIN backup export failed; the staged copy was preserved when possible.", e); }
    }

    @PluginMethod
    public void exportRecoveryEnvelope(PluginCall call) {
        trace("RECOVERY_EXPORT_CALL_BEGIN");
        char[] passphrase = call.getString("passphrase", "").toCharArray();
        if (passphrase.length < 12) { call.reject("Recovery passphrase must contain at least 12 characters."); return; }
        PBEKeySpec spec = null;
        try {
            byte[] salt = new byte[16]; new SecureRandom().nextBytes(salt);
            SecretKeyFactory factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            spec = new PBEKeySpec(passphrase, salt, PBKDF2_ITERATIONS, 256);
            trace("RECOVERY_PBKDF2_BEGIN iterations=" + PBKDF2_ITERATIONS);
            byte[] derived = factory.generateSecret(spec).getEncoded();
            trace("RECOVERY_PBKDF2_COMPLETE");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(derived, "AES"));
            String database = call.getString("database", "");
            trace("RECOVERY_ACTIVE_KEY_BEGIN");
            byte[] databaseKey = activeKey(database);
            trace("RECOVERY_ACTIVE_KEY_COMPLETE");
            byte[] ciphertext = cipher.doFinal(databaseKey);
            trace("RECOVERY_ENCRYPTION_COMPLETE");
            JSObject ret = new JSObject();
            ret.put("version", 1); ret.put("kdf", "PBKDF2-HMAC-SHA256");
            ret.put("iterations", PBKDF2_ITERATIONS);
            ret.put("salt", Base64.encodeToString(salt, Base64.NO_WRAP));
            ret.put("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            ret.put("ciphertext", Base64.encodeToString(ciphertext, Base64.NO_WRAP));
            call.resolve(ret);
            trace("RECOVERY_EXPORT_CALL_RESOLVED");
        } catch (Exception e) { trace("RECOVERY_EXPORT_ERROR " + e.getClass().getSimpleName()); call.reject("Unable to create encrypted recovery envelope.", e); }
        finally { if (spec != null) spec.clearPassword(); java.util.Arrays.fill(passphrase, '\0'); }
    }

    @PluginMethod
    public void restoreRecoveryEnvelope(PluginCall call) {
        char[] passphrase = call.getString("passphrase", "").toCharArray();
        PBEKeySpec spec = null;
        try {
            String database = call.getString("database", "");
            requireImportingMigrationJournal(database);
            if (call.getInt("version", 0) != 1 || !"PBKDF2-HMAC-SHA256".equals(call.getString("kdf")) ||
                call.getInt("iterations", 0) != PBKDF2_ITERATIONS) throw new IllegalArgumentException("Unsupported recovery envelope.");
            if (passphrase.length < 12) throw new IllegalArgumentException("Recovery passphrase must contain at least 12 characters.");
            byte[] salt = Base64.decode(call.getString("salt"), Base64.NO_WRAP);
            byte[] iv = Base64.decode(call.getString("iv"), Base64.NO_WRAP);
            byte[] ciphertext = Base64.decode(call.getString("ciphertext"), Base64.NO_WRAP);
            if (salt.length != 16 || iv.length != 12 || ciphertext.length != KEY_BYTES + 16)
                throw new IllegalArgumentException("Invalid recovery envelope cryptographic field lengths.");
            spec = new PBEKeySpec(passphrase, salt, PBKDF2_ITERATIONS, 256);
            byte[] derived = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(derived, "AES"), new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] key = cipher.doFinal(ciphertext);
            if (key.length != KEY_BYTES) throw new IllegalArgumentException("Invalid recovered database key.");
            String activePref = activePreference(database);
            String current = prefs().getString(activePref, null);
            if (current == null) refuseProvisioningIfDatabaseArtifactsExist(database);
            if (current != null) {
                byte[] currentKey = unwrap(Base64.decode(current, Base64.NO_WRAP));
                if (!java.security.MessageDigest.isEqual(currentKey, key))
                    throw new IllegalStateException("A different local database key already exists. Restore the encrypted database and key together through the staged restore workflow.");
                call.resolve();
                return;
            }
            String wrapped = Base64.encodeToString(wrap(key), Base64.NO_WRAP);
            if (!prefs().edit().putString(activePref, wrapped).commit()) throw new IllegalStateException("Unable to persist recovered key.");
            call.resolve();
        } catch (Exception e) { call.reject("Recovery failed; existing local key was not intentionally changed.", e); }
        finally { if (spec != null) spec.clearPassword(); java.util.Arrays.fill(passphrase, '\0'); }
    }

    @PluginMethod
    public void exportSmokeBackupFile(PluginCall call) {
        try {
            java.io.File file = new java.io.File(getContext().getFilesDir(), "myfin-smoke-backup.json");
            if (!file.isFile() || file.length() < 64 || file.length() > 100000000) {
                throw new IllegalStateException("No complete encrypted MYFIN backup is staged for export.");
            }
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE, "MYFIN-encrypted-backup.json");
            startActivityForResult(call, intent, "handleEncryptedBackupExport");
        } catch (Exception e) {
            call.reject("Unable to open Android backup destination picker.", e);
        }
    }

    @ActivityCallback
    private void handleEncryptedBackupExport(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null || result.getData().getData() == null) {
            call.reject("Encrypted backup export was cancelled; the staged backup remains in app storage.");
            return;
        }
        Uri destination = result.getData().getData();
        java.io.File source = new java.io.File(getContext().getFilesDir(), "myfin-smoke-backup.json");
        long copied = 0;
        try {
            if (!source.isFile() || source.length() < 64 || source.length() > 100000000) {
                throw new IllegalStateException("The staged encrypted backup is missing or invalid.");
            }
            try (java.io.FileInputStream input = new java.io.FileInputStream(source);
                 java.io.OutputStream output = getContext().getContentResolver().openOutputStream(destination, "w")) {
                if (output == null) throw new IllegalStateException("Android did not provide a writable backup destination.");
                byte[] buffer = new byte[16384];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    copied += count;
                }
                output.flush();
            }
            if (copied != source.length() || copied < 64) {
                throw new IllegalStateException("Encrypted backup export size verification failed.");
            }
            JSObject ret = new JSObject();
            ret.put("saved", true);
            ret.put("bytes", copied);
            ret.put("uri", destination.toString());
            call.resolve(ret);
            trace("BACKUP_EXPORT_COMPLETE bytes=" + copied);
        } catch (Exception e) {
            call.reject("Encrypted MYFIN backup export failed; the staged copy was preserved.", e);
        }
    }

}
