import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve("node_modules/@capacitor-community/sqlite/android/src/main/java/com/getcapacitor/community/database/sqlite");
const marker = "NIWAY_SQLCIPHER_DATABASE_SCOPED_KEYS_V1";

function once(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) throw new Error(label + ": expected one exact source anchor, found " + count + ".");
  return source.replace(before, after);
}

export function patchDatabaseSource(source) {
  if (source.includes(marker)) return source;
  let out = once(source,
    "    private final UtilsSecret _uSecret;\n",
    "    private final UtilsSecret _uSecret;\n    private String _databasePassphrase = null; // " + marker + "\n",
    "Database key field");
  out = once(out,
    "    public void open() throws Exception {",
    "    /** Set only for this Database instance; never persisted in plugin-wide preferences. */\n    public void setDatabasePassphrase(String passphrase) throws Exception {\n        if (passphrase == null || passphrase.length() < 32) throw new Exception(\"Database-scoped SQLCipher passphrase is invalid\");\n        if (_isOpen) throw new Exception(\"Cannot change a database key after opening\");\n        _databasePassphrase = passphrase;\n    }\n\n    public void open() throws Exception {",
    "Database scoped setter");
  const oldPassword = `        if (_encrypted && (_mode.equals("secret") || _mode.equals("encryption") || _mode.equals("decryption"))) {
            if (!_uSecret.isPassphrase()) {
                throw new Exception("No Passphrase stored");
            }
            password = _uSecret.getPassphrase();
        }`;
  const newPassword = `        if (_encrypted && (_mode.equals("secret") || _mode.equals("encryption") || _mode.equals("decryption"))) {
            if (_databasePassphrase != null) {
                password = _databasePassphrase;
            } else {
                if (!_uSecret.isPassphrase()) throw new Exception("No Passphrase stored");
                password = _uSecret.getPassphrase();
            }
        }`;
  out = once(out, oldPassword, newPassword, "Database open key selection");
  out = once(out,
    "UtilsEncryption.encryptJSONObject(this._context, retObj)",
    "UtilsEncryption.encryptJSONObject(this._context, retObj, _databasePassphrase != null ? _databasePassphrase : UtilsSecret.getPassphrase())",
    "Database export encryption key");
  return out;
}

export function patchUtilsEncryptionSource(source) {
  if (source.includes(marker)) return source;
  let out = once(source,
    "    public static String encryptJSONObject(Context context, JSONObject jsonObject) throws Exception {",
    `    public static String encryptJSONObject(Context context, JSONObject jsonObject) throws Exception {
        if (!UtilsSecret.isPassphrase()) throw new Exception("encryptJSONObject: No Passphrase stored");
        return encryptJSONObject(context, jsonObject, UtilsSecret.getPassphrase());
    }

    public static String encryptJSONObject(Context context, JSONObject jsonObject, String passphrase) throws Exception {
        // ${marker}: explicit database key; no plugin-global secret lookup.`,
    "UtilsEncryption encrypt overload");
  out = once(out,
    `        if (!UtilsSecret.isPassphrase()) {
            throw new Exception("encryptJSONObject: No Passphrase stored");
        }
        String passphrase = UtilsSecret.getPassphrase();

        try {`,
    "        try {",
    "UtilsEncryption encrypt global lookup");
  out = once(out,
    "    public static JSObject decryptJSONObject(Context context, String encryptedBase64) throws Exception {",
    `    public static JSObject decryptJSONObject(Context context, String encryptedBase64) throws Exception {
        if (!UtilsSecret.isPassphrase()) throw new Exception("decryptJSONObject: No Passphrase stored");
        return decryptJSONObject(context, encryptedBase64, UtilsSecret.getPassphrase());
    }

    public static JSObject decryptJSONObject(Context context, String encryptedBase64, String passphrase) throws Exception {
        // ${marker}: explicit database key; no plugin-global secret lookup.`,
    "UtilsEncryption decrypt overload");
  out = once(out,
    `        if (!UtilsSecret.isPassphrase()) {
            throw new Exception("decryptJSONObject: No Passphrase stored");
        }
        String passphrase = UtilsSecret.getPassphrase();

        try {`,
    "        try {",
    "UtilsEncryption decrypt global lookup");
  return out;
}

export function patchCapacitorSQLiteSource(source) {
  if (source.includes(marker)) return source;
  let out = once(source,
    "    private final Dictionary<String, Database> dbDict = new Hashtable<>();",
    "    private final Dictionary<String, Database> dbDict = new Hashtable<>();\n    private final Map<String, String> databaseSecrets = Collections.synchronizedMap(new HashMap<>()); // " + marker,
    "CapacitorSQLite scoped key registry");
  out = once(out,
    "    public void createConnection(\n",
    `    /** Registers an ephemeral key for the named database in this process only. */
    public void setDatabaseEncryptionSecret(String dbName, String passphrase) throws Exception {
        dbName = getDatabaseName(dbName);
        if (dbName == null || !dbName.matches("[A-Za-z0-9_-]{1,64}") || passphrase == null || passphrase.length() < 32) {
            throw new Exception("Invalid database-scoped SQLCipher key registration");
        }
        databaseSecrets.put(dbName, passphrase);
    }

    public void createConnection(
`,
    "CapacitorSQLite key registration method");
  out = once(out,
    '                readonly\n            );\n            dbDict.put(connName, db);',
    '                readonly\n            );\n            if (encrypted && databaseSecrets.containsKey(dbName)) db.setDatabasePassphrase(databaseSecrets.get(dbName));\n            dbDict.put(connName, db);',
    "CapacitorSQLite connection key binding");
  out = once(out,
    "    public JSObject importFromJson(String parsingData) throws Exception {",
    `    public JSObject importFromJson(String parsingData) throws Exception {
        return importFromJson(parsingData, null);
    }

    public JSObject importFromJson(String parsingData, String databasePassphrase) throws Exception {
        if (databasePassphrase != null && databasePassphrase.length() < 32) throw new Exception("Invalid database-scoped import key");
        // ${marker}: both export-envelope decryption and SQLCipher open use the same database key.`,
    "CapacitorSQLite import overload");
  out = once(out,
    "UtilsEncryption.decryptJSONObject(this.context, jsonObject.getString(" + '"expData"' + "))",
    "databasePassphrase == null ? UtilsEncryption.decryptJSONObject(this.context, jsonObject.getString(" + '"expData"' + ")) : UtilsEncryption.decryptJSONObject(this.context, jsonObject.getString(" + '"expData"' + "), databasePassphrase)",
    "CapacitorSQLite import envelope key");
  out = once(out,
    "            if (overwrite && mode.equals(\"full\")) {",
    "            if (databasePassphrase != null) db.setDatabasePassphrase(databasePassphrase);\n            if (overwrite && mode.equals(\"full\")) {",
    "CapacitorSQLite import database key binding");
  return out;
}

export function patchCapacitorSQLitePluginSource(source) {
  if (source.includes(marker)) return source;
  const anchor = "    @PluginMethod\n    public void importFromJson(PluginCall call) {";
  const methods = `    // NIWAY_SQLCIPHER_DATABASE_SCOPED_KEYS_V1: never route these keys through UtilsSecret.
    @PluginMethod
    public void setDatabaseEncryptionSecret(PluginCall call) {
        String database = call.getString("database");
        String passphrase = call.getString("passphrase");
        if (implementation == null) { rHandler.retResult(call, null, loadMessage); return; }
        try {
            if (database == null || passphrase == null) throw new Exception("database and passphrase are required");
            implementation.setDatabaseEncryptionSecret(database, passphrase);
            rHandler.retResult(call, null, null);
        } catch (Exception e) { rHandler.retResult(call, null, "SetDatabaseEncryptionSecret: " + e.getMessage()); }
    }

    @PluginMethod
    public void importFromJsonWithSecret(PluginCall call) {
        JSObject retRes = new JSObject();
        retRes.put("changes", Integer.valueOf(-1));
        String parsingData = call.getString("jsonstring");
        String passphrase = call.getString("passphrase");
        if (implementation == null) { rHandler.retChanges(call, retRes, loadMessage); return; }
        try {
            if (parsingData == null || passphrase == null) throw new Exception("jsonstring and passphrase are required");
            JSObject res = implementation.importFromJson(parsingData, passphrase);
            rHandler.retChanges(call, res, null);
        } catch (Exception e) { rHandler.retChanges(call, retRes, "ImportFromJsonWithSecret: " + e.getMessage()); }
    }

`;
  return once(source, anchor, methods + anchor, "CapacitorSQLitePlugin scoped key methods");
}

async function main() {
  const files = [
    ["SQLite/Database.java", patchDatabaseSource],
    ["SQLite/ImportExportJson/UtilsEncryption.java", patchUtilsEncryptionSource],
    ["CapacitorSQLite.java", patchCapacitorSQLiteSource],
    ["CapacitorSQLitePlugin.java", patchCapacitorSQLitePluginSource]
  ];
  for (const [relative, patch] of files) {
    const path = resolve(root, relative);
    const original = await readFile(path, "utf8");
    const updated = patch(original);
    if (updated !== original) await writeFile(path, updated, "utf8");
  }
  process.stdout.write("CAPACITOR_SQLITE_DATABASE_SCOPED_KEY_PATCH=PASS\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
