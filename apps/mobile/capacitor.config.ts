import type { CapacitorConfig } from "@capacitor/cli";

// Only local assets may run with the native bridge. A paired host supplies data over WSS.
const config: CapacitorConfig = {
  appId: "run.tuki.mobile",
  appName: "Tuki",
  webDir: "dist",
  loggingBehavior: "none",
  backgroundColor: "#080B16",
  includePlugins: [
    "@capacitor/app",
    "@capacitor/barcode-scanner",
    "@capacitor/keyboard",
    "@capacitor/share",
    "@capgo/capacitor-native-biometric",
    ...(process.env.TUKI_MOBILE_PUSH === "1" ? ["@capacitor/push-notifications"] : []),
  ],
  plugins: {
    // SystemBars owns Android keyboard insets, including older WebViews.
    SystemBars: { style: "DARK", initialViewportFitValueHint: "cover" },
    Keyboard: { autoBackdropColor: "dom" },
  },
};

export default config;
