package com.myfin.app;

import android.app.Activity;
import android.content.Intent;
import android.content.ContentValues;
import android.content.pm.ApplicationInfo;
import android.provider.MediaStore;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import androidx.activity.result.ActivityResult;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** SAF transfer and crash-safe journal for the NIWAY multi-database import. */
@CapacitorPlugin(name = "NiwayMigration")
public final class MyfinMigrationPlugin extends Plugin {
    private static final long MAX_BUNDLE_BYTES = 250_000_000L;
    private static final int MAX_CHUNK_BYTES = 256 * 1024;
    // SAF streams can be arbitrarily slow (cloud/document providers); never copy
    // or fsync a user-selected bundle on Capacitor's Activity/UI thread.
    private static final ExecutorService MIGRATION_IO_EXECUTOR =
        Executors.newSingleThreadExecutor(runnable -> {
            Thread thread = new Thread(runnable, "niway-migration-io");
            thread.setDaemon(true);
            return thread;
        });

    private File root() throws Exception {
        File dir = new File(getContext().getFilesDir(), "niway-migration");
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IllegalStateException("Unable to create private migration directory.");
        return dir;
    }
    private File journalFile() throws Exception { return new File(root(), "journal.json"); }
    private File importFile(String id) throws Exception {
        if (id == null || !id.matches("[A-Za-z0-9_-]{12,64}")) throw new IllegalArgumentException("Invalid migration transfer identifier.");
        return new File(root(), "import-" + id + ".json");
    }
    private File exportFile(String id) throws Exception {
        if (id == null || !id.matches("[A-Za-z0-9_-]{12,64}")) throw new IllegalArgumentException("Invalid migration transfer identifier.");
        return new File(root(), "export-" + id + ".json");
    }
    private JSONObject readJournal() throws Exception {
        File file = journalFile();
        if (!file.isFile()) return null;
        if (file.length() > 1024 * 1024) throw new IllegalStateException("Migration journal exceeds its safety limit.");
        byte[] bytes = new byte[(int) file.length()];
        try (FileInputStream in = new FileInputStream(file)) {
            int offset = 0, count;
            while (offset < bytes.length && (count = in.read(bytes, offset, bytes.length - offset)) > 0) offset += count;
            if (offset != bytes.length) throw new IllegalStateException("Migration journal is truncated.");
        }
        return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
    }
    private void writeJournal(JSONObject journal) throws Exception {
        File destination = journalFile();
        File temporary = new File(root(), "journal.json.tmp");
        byte[] bytes = journal.toString().getBytes(StandardCharsets.UTF_8);
        try (FileOutputStream out = new FileOutputStream(temporary, false)) {
            out.write(bytes); out.flush(); out.getFD().sync();
        }
        android.system.Os.rename(temporary.getAbsolutePath(), destination.getAbsolutePath());
        try (java.io.FileInputStream ignored = new java.io.FileInputStream(destination)) { /* verify durable destination exists */ }
    }
    private static boolean containsString(JSONArray array, String value) throws Exception {
        for (int i = 0; i < array.length(); i++) if (value.equals(array.optString(i))) return true;
        return false;
    }

    private static boolean validDatabase(String name) {
        return "myfin_finance_v2".equals(name) || (name != null && name.matches("myfin_business_[a-f0-9]{32}"));
    }
    private JSONArray requiredDatabases(PluginCall call) throws Exception {
        JSArray input = call.getArray("databases");
        if (input == null || input.length() < 1 || input.length() > 101) throw new IllegalArgumentException("Migration database inventory is invalid.");
        JSONArray result = new JSONArray();
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        boolean personal = false;
        for (int i = 0; i < input.length(); i++) {
            String name = input.getString(i);
            if (!validDatabase(name) || !seen.add(name)) throw new IllegalArgumentException("Migration database inventory contains an invalid or duplicate name.");
            if ("myfin_finance_v2".equals(name)) personal = true;
            result.put(name);
        }
        if (!personal) throw new IllegalArgumentException("Migration inventory must include the personal database.");
        return result;
    }
    private JSONObject requireActiveJournal(String bundleId) throws Exception {
        JSONObject journal = readJournal();
        if (journal == null || !bundleId.equals(journal.optString("bundleId")) ||
            !"IMPORTING".equals(journal.optString("status"))) throw new IllegalStateException("No matching active NIWAY migration journal exists.");
        return journal;
    }

    @PluginMethod
    public void getMigrationJournal(PluginCall call) {
        try {
            JSONObject journal = readJournal();
            JSObject result = new JSObject();
            result.put("journal", journal == null ? JSONObject.NULL : new JSObject(journal.toString()));
            call.resolve(result);
        } catch (Exception error) { call.reject("Unable to read the private NIWAY migration journal.", error); }
    }

    @PluginMethod
    public synchronized void beginMigration(PluginCall call) {
        try {
            String bundleId = call.getString("bundleId", "");
            if (!bundleId.matches("[A-Za-z0-9+/=_-]{16,64}")) throw new IllegalArgumentException("Invalid migration bundle identifier.");
            JSONArray databases = requiredDatabases(call);
            JSONObject current = readJournal();
            if (current != null && "IMPORTING".equals(current.optString("status"))) {
                if (!bundleId.equals(current.optString("bundleId")) || !current.optJSONArray("databases").toString().equals(databases.toString()))
                    throw new IllegalStateException("Another NIWAY migration is already staged. Resume or explicitly abort it first.");
                JSObject result = new JSObject(); result.put("created", false); result.put("journal", new JSObject(current.toString())); call.resolve(result); return;
            }
            JSONObject journal = new JSONObject();
            journal.put("journalVersion", 1); journal.put("bundleId", bundleId);
            journal.put("status", "IMPORTING"); journal.put("databases", databases);
            journal.put("verified", new JSONArray()); journal.put("createdAt", new java.util.Date().toInstant().toString());
            writeJournal(journal);
            JSObject result = new JSObject(); result.put("created", true); result.put("journal", new JSObject(journal.toString())); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to begin durable NIWAY migration staging.", error); }
    }

    @PluginMethod
    public synchronized void markMigrationDatabaseVerified(PluginCall call) {
        try {
            String bundleId = call.getString("bundleId", ""), database = call.getString("database", "");
            JSONObject journal = requireActiveJournal(bundleId);
            if (!validDatabase(database) || !containsString(journal.getJSONArray("databases"), database))
                throw new IllegalArgumentException("Database is not part of the active migration.");
            JSONArray verified = journal.optJSONArray("verified");
            if (verified == null) verified = new JSONArray();
            if (!containsString(verified, database)) verified.put(database);
            journal.put("verified", verified);
            writeJournal(journal);
            call.resolve();
        } catch (Exception error) { call.reject("Unable to checkpoint the verified NIWAY database.", error); }
    }

    @PluginMethod
    public synchronized void promoteMigration(PluginCall call) {
        try {
            String bundleId = call.getString("bundleId", "");
            JSONObject journal = requireActiveJournal(bundleId);
            JSONArray databases = journal.getJSONArray("databases"), verified = journal.getJSONArray("verified");
            if (databases.length() != verified.length()) throw new IllegalStateException("Not every migration database has passed verification.");
            for (int i = 0; i < databases.length(); i++) if (!containsString(verified, databases.getString(i)))
                throw new IllegalStateException("Migration promotion is blocked by an unverified database.");
            JSONObject metadata = call.getObject("ownerMetadata");
            if (metadata == null) metadata = new JSONObject();
            journal.put("ownerMetadata", metadata);
            journal.put("status", "PROMOTED");
            journal.put("promotedAt", new java.util.Date().toInstant().toString());
            writeJournal(journal);
            JSObject result = new JSObject(); result.put("promoted", true); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to promote the complete NIWAY migration.", error); }
    }

    @PluginMethod
    public synchronized void rollbackMigration(PluginCall call) {
        try {
            String bundleId = call.getString("bundleId", "");
            JSONObject journal = readJournal();
            if (journal == null || !bundleId.equals(journal.optString("bundleId"))) throw new IllegalStateException("No matching migration journal exists.");
            if ("PROMOTED".equals(journal.optString("status"))) throw new IllegalStateException("A promoted migration cannot be rolled back by the staging API.");
            journal.put("status", "ROLLED_BACK"); journal.put("rolledBackAt", new java.util.Date().toInstant().toString());
            writeJournal(journal);
            call.resolve();
        } catch (Exception error) { call.reject("Unable to close the NIWAY migration staging journal.", error); }
    }

    @PluginMethod
    public synchronized void markMigrationSkipped(PluginCall call) {
        try {
            JSONObject current = readJournal();
            if (current != null && "IMPORTING".equals(current.optString("status")))
                throw new IllegalStateException("An active migration must be resumed or explicitly rolled back before starting fresh.");
            JSONObject journal = new JSONObject();
            journal.put("journalVersion", 1); journal.put("status", "SKIPPED");
            journal.put("decidedAt", new java.util.Date().toInstant().toString());
            writeJournal(journal); call.resolve();
        } catch (Exception error) { call.reject("Unable to record the fresh-install choice.", error); }
    }

    /** Debug-only deterministic acceptance fixture writer; never enabled in release builds. */
    @PluginMethod
    public void writeAcceptanceFixtureToDownloads(PluginCall call) {
        Uri destination = null;
        try {
            if ((getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0)
                throw new SecurityException("Acceptance fixtures are available only in debuggable builds.");
            String name = call.getString("fileName", "");
            String content = call.getString("content", "");
            if (!("niway-acceptance-v1.json".equals(name) || "niway-acceptance-v2.json".equals(name)))
                throw new IllegalArgumentException("Invalid NIWAY acceptance fixture name.");
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            if (bytes.length < 64 || bytes.length > MAX_BUNDLE_BYTES)
                throw new IllegalArgumentException("Acceptance fixture size is outside the supported range.");
            android.content.ContentResolver resolver = getContext().getContentResolver();
            final String fixtureDirectory = "Download/NIWAY-Acceptance/";
            // V1 and V2 run under separate installs, but public Downloads survives
            // package removal. Remove exact and provider-suffixed copies from this
            // dedicated CI fixture folder before writing the current install's keys.
            String selection = MediaStore.MediaColumns.RELATIVE_PATH + "=?";
            try (android.database.Cursor cursor = resolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME},
                selection, new String[]{fixtureDirectory}, null)) {
                if (cursor == null) throw new IllegalStateException("Unable to inspect the NIWAY acceptance fixture folder.");
                int idColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID);
                int nameColumn = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME);
                while (cursor.moveToNext()) {
                    String existingName = cursor.getString(nameColumn);
                    String normalizedName = existingName.replaceFirst(" \\(\\d+\\)(?=\\.json$)", "");
                    if (!name.equals(normalizedName)) continue;
                    Uri previous = android.content.ContentUris.withAppendedId(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(idColumn));
                    if (resolver.delete(previous, null, null) != 1)
                        throw new IllegalStateException("Unable to replace a prior NIWAY acceptance fixture.");
                }
            }
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Download/NIWAY-Acceptance");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            destination = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (destination == null) throw new IllegalStateException("Android did not allocate a Downloads fixture.");
            try (OutputStream output = resolver.openOutputStream(destination, "w")) {
                if (output == null) throw new IllegalStateException("Android did not open the acceptance fixture output.");
                output.write(bytes); output.flush();
            }
            ContentValues publish = new ContentValues(); publish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(destination, publish, null, null);
            JSObject response = new JSObject(); response.put("saved", true); response.put("bytes", bytes.length);
            call.resolve(response);
        } catch (Exception error) {
            if (destination != null) getContext().getContentResolver().delete(destination, null, null);
            call.reject("Unable to create a synthetic NIWAY acceptance fixture.", error);
        }
    }

    @PluginMethod
    public void pickMigrationBundle(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "handleMigrationBundlePick");
        } catch (Exception error) { call.reject("Unable to open the Android migration-file picker.", error); }
    }

    @ActivityCallback
    private void handleMigrationBundlePick(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("Migration file selection was cancelled."); return;
        }
        final Uri uri = result.getData().getData();
        final String id = UUID.randomUUID().toString().replace("-", "");
        try {
            MIGRATION_IO_EXECUTOR.execute(() -> {
                File destination = null;
                try {
                    Log.i("NIWAY_MIGRATION_TRANSFER", "PICK_FILE_COPY_BEGIN");
                    destination = importFile(id);
                    long copied = 0;
                    android.content.ContentResolver resolver = getContext().getContentResolver();
                    try (InputStream input = resolver.openInputStream(uri);
                         FileOutputStream output = new FileOutputStream(destination, false)) {
                        if (input == null) throw new IllegalStateException("Android could not read the selected migration file.");
                        byte[] buffer = new byte[32768]; int count;
                        while ((count = input.read(buffer)) != -1) {
                            copied += count;
                            if (copied > MAX_BUNDLE_BYTES) throw new IllegalArgumentException("Migration file exceeds the 250 MB limit.");
                            output.write(buffer, 0, count);
                        }
                        output.flush();
                        output.getFD().sync();
                    }
                    if (copied < 64) throw new IllegalArgumentException("Selected migration file is empty or incomplete.");
                    if (!destination.isFile() || destination.length() != copied)
                        throw new IllegalStateException("Selected migration file was not durably staged.");
                    JSObject response = new JSObject();
                    response.put("importId", id);
                    response.put("bytes", copied);
                    response.put("displayName", resolver.getType(uri));
                    Log.i("NIWAY_MIGRATION_TRANSFER", "PICK_FILE_COPY_COMPLETE bytes=" + copied);
                    Log.i("NIWAY_MIGRATION_ACCEPTANCE", "NIWAY_MIGRATION_SAF_SELECTION_ACCEPTANCE:PASS bytes=" + copied);
                    call.resolve(response);
                } catch (Exception error) {
                    if (destination != null && destination.exists() && !destination.delete())
                        Log.e("NIWAY_MIGRATION_TRANSFER", "Unable to delete an incomplete private migration staging file.");
                    Log.e("NIWAY_MIGRATION_TRANSFER", "PICK_FILE_COPY_FAILED type=" + error.getClass().getSimpleName());
                    call.reject("Unable to copy the selected migration file into private staging.", error);
                }
            });
        } catch (RuntimeException error) {
            call.reject("Unable to schedule migration-file staging.", error);
        }
    }

    @PluginMethod
    public void readMigrationBundleChunk(PluginCall call) {
        try {
            String id = call.getString("importId", "");
            long offset = call.getInt("offset", -1);
            int length = call.getInt("length", 0);
            File file = importFile(id);
            boolean exists = file.isFile();
            long fileLength = exists ? file.length() : -1L;
            if (!exists || fileLength > MAX_BUNDLE_BYTES || offset < 0 || length < 1 ||
                length > MAX_CHUNK_BYTES || offset > fileLength || length > fileLength - offset) {
                throw new IllegalArgumentException("Invalid migration-file chunk request (exists=" + exists +
                    ", fileLength=" + fileLength + ", offset=" + offset + ", requestedLength=" + length +
                    ", maxChunk=" + MAX_CHUNK_BYTES + ").");
            }
            int wanted = length;
            byte[] bytes = new byte[wanted];
            try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
                input.seek(offset); input.readFully(bytes);
            }
            JSObject result = new JSObject(); result.put("offset", offset); result.put("eof", offset + wanted >= file.length());
            result.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to read the staged migration-file chunk.", error); }
    }

    @PluginMethod
    public void deleteMigrationBundleFile(PluginCall call) {
        try {
            File file = importFile(call.getString("importId", ""));
            if (file.exists() && !file.delete()) throw new IllegalStateException("Unable to remove the staged migration bundle.");
            call.resolve();
        } catch (Exception error) { call.reject("Unable to clean up the staged migration bundle.", error); }
    }

    @PluginMethod
    public void beginMigrationExport(PluginCall call) {
        try {
            String id = UUID.randomUUID().toString().replace("-", "");
            File file = exportFile(id);
            try (FileOutputStream output = new FileOutputStream(file, false)) { output.getFD().sync(); }
            JSObject result = new JSObject(); result.put("exportId", id); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to create a private migration export staging file.", error); }
    }

    @PluginMethod
    public void appendMigrationExportChunk(PluginCall call) {
        try {
            String id = call.getString("exportId", "");
            long expectedOffset = call.getInt("offset", -1);
            String encoded = call.getString("data", "");
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            File file = exportFile(id);
            if (bytes.length < 1 || bytes.length > MAX_CHUNK_BYTES || expectedOffset != file.length() || file.length() + bytes.length > MAX_BUNDLE_BYTES)
                throw new IllegalArgumentException("Invalid migration export chunk or sequence.");
            try (FileOutputStream output = new FileOutputStream(file, true)) { output.write(bytes); output.flush(); output.getFD().sync(); }
            JSObject result = new JSObject(); result.put("bytes", file.length()); call.resolve(result);
        } catch (Exception error) { call.reject("Unable to append a migration export chunk.", error); }
    }

    @PluginMethod
    public void exportMigrationBundle(PluginCall call) {
        try {
            File file = exportFile(call.getString("exportId", ""));
            if (!file.isFile() || file.length() < 64 || file.length() > MAX_BUNDLE_BYTES) throw new IllegalStateException("Migration export is missing or incomplete.");
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE); intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE, "NIWAY-migration-bundle-v2.json");
            startActivityForResult(call, intent, "handleMigrationBundleExport");
        } catch (Exception error) { call.reject("Unable to open the Android migration export destination picker.", error); }
    }

    @ActivityCallback
    private void handleMigrationBundleExport(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("Migration export was cancelled; its private staging file remains available."); return;
        }
        Uri uri = result.getData().getData();
        try {
            String id = call.getString("exportId", "");
            File source = exportFile(id);
            if (!source.isFile() || source.length() < 64 || source.length() > MAX_BUNDLE_BYTES) throw new IllegalStateException("Migration export staging file is invalid.");
            long copied = 0, expected = source.length();
            try (FileInputStream input = new FileInputStream(source);
                 OutputStream output = getContext().getContentResolver().openOutputStream(uri, "w")) {
                if (output == null) throw new IllegalStateException("Android did not provide a writable destination.");
                byte[] buffer = new byte[32768]; int count;
                while ((count = input.read(buffer)) != -1) { output.write(buffer, 0, count); copied += count; }
                output.flush();
            }
            if (copied != expected) throw new IllegalStateException("Migration export byte count did not match.");
            if (!source.delete()) throw new IllegalStateException("Export succeeded but private staging cleanup failed.");
            JSObject response = new JSObject(); response.put("saved", true); response.put("bytes", copied); response.put("uri", uri.toString()); call.resolve(response);
        } catch (Exception error) { call.reject("Migration export failed; the private staging file was retained where possible.", error); }
    }
}
