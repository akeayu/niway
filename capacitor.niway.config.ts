import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.niway.app",
  appName: "NIWAY",
  webDir: "www-app",
  // Never mirror plugin arguments, recovery passphrases, or SQLCipher keys to Logcat.
  loggingBehavior: "none",
  plugins: { CapacitorSQLite: { androidIsEncryption: true, iosIsEncryption: true } }
};
export default config;
