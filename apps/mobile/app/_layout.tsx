/**
 * The app's root: the providers the native side still needs, then a stack of three routes. The mail itself is the
 * shared views in the shell's web view (`app/shell.tsx`); the ways in and the list of servers are the door's page
 * (`app/door.tsx`); the root (`app/index.tsx`) only decides which of the two stands. The language sits outermost so
 * the native sentences (the lock, the boundary) resolve before any route renders; the engine registers at module
 * scope, before the first render, so the door can offer this phone's own mailbox.
 */
// FIRST, before anything can hold a Blob: RN's Blob lacks `arrayBuffer()` (see the module).
import "../src/polyfills/blob-arraybuffer";
import { useMemo } from "react";
import { Platform } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import Constants from "expo-constants";
import { PostureProvider, WindowControlsInsets } from "../src/ui/posture";
import { BrowserCodeSheet } from "../src/ui/BrowserCodeSheet";
import { AppLockGate } from "../src/ui/AppLock";
import { recoverWidgetLaunch } from "../src/calendar/calendar-native";
import { ThemeProvider, useTheme } from "../src/theme";
import { ConnectionProvider } from "../src/net/connection";
import { noteActivity } from "../src/net/activity";
import { WakeProvider } from "../src/state/wake";
import { SurfaceBoundary } from "../src/ui/ErrorBoundary";
import { LocaleProvider } from "../src/i18n/LocaleProvider";
import { secureKV } from "../src/state/servers-native";
import { registerBundledPhoneEngine } from "../src/engine/engine-bundle-native";
import { assertEmbeddedApp } from "../src/variant";
import { APP } from "../src/variant-native";
import { installNativeEngineLogWriter } from "../src/engine/engine-log-native";
import { usePageGround } from "../src/shell/page-ground";
import { setPadDevice } from "../src/i18n/device";

/* ONE APP PER BUILD: the identifier the system installed this app under must be the one its embedded configuration
   was resolved for, or the native project and the JavaScript were made for different apps. Before anything else. */
assertEmbeddedApp(APP, Platform.OS === "ios" ? Constants.expoConfig?.ios?.bundleIdentifier : Constants.expoConfig?.android?.package);
recoverWidgetLaunch();

/* Before the first render: only an app that organizes a mailbox on its own registers the phone's engine. */
if (APP.carries.organizes) registerBundledPhoneEngine();

/* THE ENGINE'S LOG GETS ITS PLATFORM SINK before anything can write a line (a Release iOS build drops `console`). */
installNativeEngineLogWriter();

/* An iPad's sentences name an iPad, not a phone (`src/i18n/device.ts`); set before any copy is read. */
setPadDevice(Platform.OS === "ios" && Platform.isPad === true);

export default function RootLayout() {
  /* One keystore binding for the app's lifetime. */
  const kv = useMemo(secureKV, []);
  return (
    /* Every touch, seen as it bubbles and never claimed: it ends an idle drain spacing. */
    <SafeAreaProvider onTouchStart={noteActivity}>
      <WindowControlsInsets>
        {/* The posture: the window, the fold API and the override the shell hands its page as facts. */}
        <PostureProvider>
          <LocaleProvider kv={kv}>
            {/* The connection layer holds the session across the routes; the wake lifecycle owns the one
                subscription that turns a delivered wake into a sync, open or in the background. */}
            <ConnectionProvider>
              <WakeProvider>
                {/* The native surfaces (the lock, a boundary's sentence) follow the system's scheme. */}
                <ThemeProvider pref="system">
                  <AppLockGate><Routes /></AppLockGate>
                </ThemeProvider>
              </WakeProvider>
            </ConnectionProvider>
          </LocaleProvider>
        </PostureProvider>
      </WindowControlsInsets>
    </SafeAreaProvider>
  );
}

function Routes() {
  const t = useTheme();
  const ground = usePageGround();
  return (
    <>
      <BrowserCodeSheet />
      <StatusBar style={t.scheme === "dark" ? "light" : "dark"} />
      {/* THE NET UNDER EVERY ROUTE: a render throw ends here as a sentence with Retry, never as a process abort. */}
      <SurfaceBoundary surface="shell">
        <Stack screenOptions={{ headerShown: false, animation: "none", gestureEnabled: false, contentStyle: { backgroundColor: ground } }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="shell" />
          <Stack.Screen name="door" />
        </Stack>
      </SurfaceBoundary>
    </>
  );
}
