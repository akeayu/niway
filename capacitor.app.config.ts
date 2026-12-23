import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.myfin.app",
  appName: "MYFIN",
  webDir: "www-app",
  plugins: {
    CapacitorSQLite: { androidIsEncryption: true, iosIsEncryption: true }
  }
};
export default config;
