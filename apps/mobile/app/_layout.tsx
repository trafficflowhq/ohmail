/**
 * The shell: providers, then a stack of screens on the Blanc canvas. Theme
 * preference lives in the prefs store, read inside that provider — hence the
 * `Shell` split. The language sits outermost: the copy deck is a module
 * import, so the provider resolves the deck before any screen renders
 * (`useLocale()` subscribes). The face resolves there too via `resolveFace`
 * (`src/theme/face.ts`), device pin + synced consent read — why `Shell` sits
 * inside `WorldProvider`. The engine registers at module scope: the chooser
 * reads the registry at render time, so a later registration shows three doors.
 */
// FIRST, before anything can hold a Blob: RN's Blob lacks `arrayBuffer()` (see the module).
import "../src/polyfills/blob-arraybuffer";
import { useMemo } from "react";
import { Platform } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { PostureCanvas, PostureProvider, WindowControlsInsets } from "../src/ui/posture";
import { NavRail } from "../src/ui/nav-rail";
import { AppLockGate } from "../src/ui/AppLock";
import { recoverWidgetLaunch } from "../src/calendar/calendar-native";
import { ThemeProvider, resolveFace, useTheme } from "../src/theme";
import { NativeMailWidgets } from "../src/calendar/NativeMailWidgets";
import { ConnectionProvider, useConnection } from "../src/net/connection";
import { noteActivity } from "../src/net/activity";
import { gateFor } from "../src/state/gate";
import { NavDrawnContext } from "../src/ui/nav-drawn";
import { PrefsProvider, usePrefs } from "../src/state/store";
import { WorldProvider, useWorld } from "../src/state/world";
import { WakeProvider } from "../src/state/wake";
import { Toast } from "../src/ui/chrome";
import { BottomChromeProvider } from "../src/ui/bottom-chrome";
import { SurfaceBoundary } from "../src/ui/ErrorBoundary";
import { LocaleProvider, useLocale } from "../src/i18n/LocaleProvider";
import { secureKV } from "../src/state/servers-native";
import { registerBundledPhoneEngine } from "../src/engine/engine-bundle-native";
import Constants from "expo-constants";
import { assertEmbeddedApp } from "../src/variant";
import { APP } from "../src/variant-native";
import { installNativeEngineLogWriter } from "../src/engine/engine-log-native";
import { setPadDevice } from "../src/i18n/device";

/* ONE APP PER BUILD: the identifier the system installed this app under must be the one its embedded configuration
   was resolved for, or the native project and the JavaScript were made for different apps. Before anything else. */
assertEmbeddedApp(APP, Platform.OS === "ios" ? Constants.expoConfig?.ios?.bundleIdentifier : Constants.expoConfig?.android?.package);
recoverWidgetLaunch();

/* Before the first render, for the reason in the header. The answer is the registry's — `false`
   would mean a second engine, which one artifact cannot produce — and it is read by nothing, so
   the call stands alone rather than pretending to a decision. Only an app that organizes a
   mailbox on its own registers it: the calendar's app has no engine to choose. */
if (APP.carries.organizes) registerBundledPhoneEngine();

/* THE ENGINE'S LOG GETS ITS PLATFORM SINK before anything can write a line. Module scope, not an
   effect: a Release iOS build drops `console` entirely, so a line written before this install is a
   line nobody can read off a shipped phone. `engine-log-native.ts` for what is behind it. */
installNativeEngineLogWriter();

/* An iPad's sentences name an iPad, not a phone (`src/i18n/device.ts`); set before any copy is read. */
setPadDevice(Platform.OS === "ios" && Platform.isPad === true);

export default function RootLayout() {
  /* One keystore binding for the app's lifetime, like the profile store's. The provider holds it
     in a ref, so a fresh object per render would be harmless — this is tidiness, not correctness. */
  const kv = useMemo(secureKV, []);
  return (
    /* Every touch, seen as it bubbles and never claimed: it ends an idle drain spacing. */
    <GestureHandlerRootView style={{ flex: 1 }}>
    <SafeAreaProvider onTouchStart={noteActivity}>
      <WindowControlsInsets>
      {/* The posture sits above every screen: one derivation (window + the fold API + the
          OHMAIL_POSTURE override) that the tab nav and every pane layout read. */}
      <PostureProvider>
      {/* `<pose>@canvas` renders the whole app at the pose's size; without the flag, a no-op. */}
      <PostureCanvas>
      <LocaleProvider kv={kv}>
      <PrefsProvider kv={kv}>
        {/* The connection layer sits at the root so a live session survives every screen.
            The world layer above the screens renders its mirror; with nothing connected
            the tabs gate hands the screen to the connect flow instead. */}
        <ConnectionProvider>
          <WorldProvider>
            {/* The wake lifecycle sits HERE, not in Settings. It owns the one subscription that
                turns a delivered wake into a sync, and the app's copy promises that works
                "while ohmail is running — open or in the background". Mounted on a screen, it
                existed only while that screen did: a launch that never opened Settings had no
                listener, and pressing Back tore down the one there was. */}
            <WakeProvider>
              <Shell />
            </WakeProvider>
          </WorldProvider>
        </ConnectionProvider>
      </PrefsProvider>
      </LocaleProvider>
      </PostureCanvas>
      </PostureProvider>
      </WindowControlsInsets>
    </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function Shell() {
  const prefs = usePrefs();
  const world = useWorld();
  return (
    <ThemeProvider pref={prefs.themePref} face={resolveFace(prefs.facePin, world.face.account)} palette={prefs.palette}>
      <AppLockGate><Screens /></AppLockGate>
    </ThemeProvider>
  );
}

function Screens() {
  const t = useTheme();
  /* Subscribed so the stack's own options — nothing worded today, but the screen titles a later
     header would read — rebuild on a language switch along with everything below. */
  useLocale();
  /* The dock and the rail stand only once a mailbox is open; the connect flow clears neither. */
  const conn = useConnection();
  const world = useWorld();
  const navDrawn = gateFor(conn.state, conn.profiles.length).to === "mail";
  return (
    /* The foot's chrome reports its height here and the toast reads it: the provider encloses
       the navigator (where the dock and the reader's bar live) AND the pill, or the pill reads 0. */
    <NavDrawnContext.Provider value={navDrawn}>
    <BottomChromeProvider>
      <StatusBar style={t.scheme === "dark" ? "light" : "dark"} />
      {/* THE NET UNDER EVERYTHING THE NAVIGATOR DRAWS: a render throw that escapes every screen's
          own boundary ends here as a sentence with Retry, never as a process abort
          (`src/ui/error-boundary.ts`). Inside the theme, the language and the chrome provider, so
          the fallback has its copy and its colours; the toast stays outside and keeps drawing. */}
      <SurfaceBoundary surface="shell">
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: t.c.canvas },
            // The stack slides; the tab switch does not. Reduced motion turns the
            // slide off entirely rather than slowing it down.
            animation: t.reduceMotion ? "none" : "slide_from_right",
          }}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="shell" options={{ animation: "none", gestureEnabled: false }} />
          {/* The door's page: the ways in and the list of servers under the shell. It leaves by its own acts. */}
          <Stack.Screen name="door" options={{ animation: "none", gestureEnabled: false }} />
          {/* New mail is a sheet over the screen it was opened from, never a page of its own. */}
          <Stack.Screen
            name="compose"
            options={{ presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }}
          />
        </Stack>
        {/* The vertical rail, once, over every screen of the postures that own it (the closed
            Duo, a split); the tab bar keeps the dock and yields the rail to this. */}
        {conn.state.k === "live" &&
          <NativeMailWidgets key={conn.state.session.profile.id} session={conn.state.session} settled={world.boot.settled} />}
        <NavRail />
      </SurfaceBoundary>
      {/* LAST, so it draws over every screen, the rail and the dock: absolute, outside the shell
          boundary that holds the navigator and the rail, outside every sheet's modal subtree.
          `toast-pill-placement.test.ts` holds it. */}
      <Toast mail={navDrawn} />
    </BottomChromeProvider>
    </NavDrawnContext.Provider>
  );
}
