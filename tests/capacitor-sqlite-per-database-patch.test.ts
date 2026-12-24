import { describe, expect, it } from "vitest";
import {
  patchCapacitorSQLitePluginSource,
  patchCapacitorSQLiteSource,
  patchDatabaseSource,
  patchUtilsEncryptionSource
} from "../scripts/patch-capacitor-sqlite-per-database.mjs";

const marker = "NIWAY_SQLCIPHER_DATABASE_SCOPED_KEYS_V1";

describe("pinned Capacitor SQLite database-scoped SQLCipher patch", () => {
  it("binds a distinct key to each native Database instance, not the shared secret store", () => {
    const source = [
      "    private final UtilsSecret _uSecret;",
      "    public void open() throws Exception {",
      '        if (_encrypted && (_mode.equals("secret") || _mode.equals("encryption") || _mode.equals("decryption"))) {',
      '            if (!_uSecret.isPassphrase()) {',
      '                throw new Exception("No Passphrase stored");',
      "            }",
      "            password = _uSecret.getPassphrase();",
      "        }",
      "        if (_mode.equals(\"encryption\")) {}",
      "UtilsEncryption.encryptJSONObject(this._context, retObj)"
    ].join("\n");
    const patched = patchDatabaseSource(source);
    expect(patched).toContain(marker);
    expect(patched).toContain("password = _databasePassphrase");
    expect(patched).toContain("UtilsEncryption.encryptJSONObject(this._context, retObj, _databasePassphrase");
  });

  it("uses explicit keys for export-envelope encryption and decryption while retaining legacy overloads", () => {
    const source = [
      "    public static String encryptJSONObject(Context context, JSONObject jsonObject) throws Exception {",
      "        String jsonString = jsonObject.toString();",
      '        if (!UtilsSecret.isPassphrase()) {',
      '            throw new Exception("encryptJSONObject: No Passphrase stored");',
      "        }",
      "        String passphrase = UtilsSecret.getPassphrase();",
      "",
      "        try {",
      "            return jsonString;",
      "        } catch (Exception e) { throw e; }",
      "    }",
      "    public static JSObject decryptJSONObject(Context context, String encryptedBase64) throws Exception {",
      '        if (!UtilsSecret.isPassphrase()) {',
      '            throw new Exception("decryptJSONObject: No Passphrase stored");',
      "        }",
      "        String passphrase = UtilsSecret.getPassphrase();",
      "",
      "        try { return new JSObject(); } catch (Exception e) { throw e; }",
      "    }"
    ].join("\n");
    const patched = patchUtilsEncryptionSource(source);
    expect(patched).toContain("encryptJSONObject(Context context, JSONObject jsonObject, String passphrase)");
    expect(patched).toContain("decryptJSONObject(Context context, String encryptedBase64, String passphrase)");
    expect(patched).toContain(marker);
  });

  it("registers and consumes keys by normalized database name for create and import", () => {
    const source = [
      "    private final Dictionary<String, Database> dbDict = new Hashtable<>();",
      "    public void createConnection(",
      "                readonly",
      "            );",
      "            dbDict.put(connName, db);",
      "    public JSObject importFromJson(String parsingData) throws Exception {",
      '                UtilsEncryption.decryptJSONObject(this.context, jsonObject.getString("expData"));',
      '            if (overwrite && mode.equals("full")) {'
    ].join("\n");
    const patched = patchCapacitorSQLiteSource(source);
    expect(patched).toContain("databaseSecrets = Collections.synchronizedMap(new HashMap<>())");
    expect(patched).toContain("databaseSecrets.put(dbName, passphrase)");
    expect(patched).toContain("db.setDatabasePassphrase(databaseSecrets.get(dbName))");
    expect(patched).toContain("importFromJson(String parsingData, String databasePassphrase)");
    expect(patched).toContain("databasePassphrase == null ? UtilsEncryption.decryptJSONObject");
    expect(patched).toContain("if (databasePassphrase != null) db.setDatabasePassphrase(databasePassphrase)");
    expect(patched).toContain('jsonObject.getString("expData"), databasePassphrase');
  });

  it("exposes explicit native bridge methods and applies idempotently", () => {
    const source = "    @PluginMethod\n    public void importFromJson(PluginCall call) {";
    const patched = patchCapacitorSQLitePluginSource(source);
    expect(patched).toContain("setDatabaseEncryptionSecret");
    expect(patched).toContain("importFromJsonWithSecret");
    expect(patched).toContain(marker);
    expect(patchCapacitorSQLitePluginSource(patched)).toBe(patched);
  });
});
