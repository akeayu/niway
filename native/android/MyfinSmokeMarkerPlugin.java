package com.myfin.app;

import android.util.Log;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "MyfinSmokeMarker")
public class MyfinSmokeMarkerPlugin extends Plugin {
    private static final String TAG = "MYFIN_ANDROID_SMOKE";

    @PluginMethod
    public void emit(PluginCall call) {
        String message = call.getString("message", "").trim();
        // Emit only fixed, non-sensitive marker tokens. Never forward exception
        // text, diagnostics, credentials, SQL, or arbitrary WebView payloads.
        String safeMarker = null;
        String safeTag = TAG;
        if (message.matches("NIWAY_MIGRATION_(JOURNAL|GATE|RESTART)_ACCEPTANCE:(PASS|FAIL)|NIWAY_MIGRATION_OWNER_REUNLOCK_ACCEPTANCE:PASS|NIWAY_MIGRATION_(SAF_SELECTION|V1_IMPORT|V2_IMPORT)_ACCEPTANCE:PASS|NIWAY_MIGRATION_FIXTURES_READY:PASS|NIWAY_MIGRATION_DATABASE_KEYS_DISTINCT:PASS|NIWAY_MIGRATION_PROMOTED_IDEMPOTENCE_ACCEPTANCE:PASS|NIWAY_MIGRATION_INTERRUPTED_AFTER_DATABASE:PASS")) {
            safeMarker = message;
            safeTag = "NIWAY_MIGRATION_ACCEPTANCE";
        } else if ("NATIVE_PLUGIN_BRIDGE_READY".equals(message)) {
            safeMarker = message;
        } else if (message.matches("MYFIN_ANDROID_SMOKE:[A-Z0-9_]+(?: .*)?")) {
            String[] parts = message.split(" ", 3);
            safeMarker = parts.length > 1 && parts[0].endsWith(":CHECKPOINT")
                ? parts[0] + " " + parts[1]
                : parts[0];
        } else if (message.matches("MYFIN_FULL_APP_ACCEPTANCE:(FIRST_INSTALL_PASS|PROCESS_RESTART_PASS|FAIL)")) {
            safeMarker = message;
        } else if (message.matches("MYFIN_FINANCE_PERSISTENCE:(BOOT|FIRST_INSTALL_PASS|PROCESS_RESTART_PASS|FAIL)(?: .*)?")) {
            safeMarker = message.split(" ", 2)[0];
        } else if (message.matches("MYFIN_SQLCIPHER_VERIFY database=myfin_(android|journal)_smoke cipherIntegrityErrorRows=0 sqliteIntegrityResult=ok valid=true")) {
            safeMarker = message;
            safeTag = "MYFIN_SQLCIPHER_VERIFY";
        }
        if (safeMarker == null) {
            call.reject("Invalid MYFIN smoke marker.");
            return;
        }
        Log.i(safeTag, safeMarker);
        call.resolve();
    }
}
