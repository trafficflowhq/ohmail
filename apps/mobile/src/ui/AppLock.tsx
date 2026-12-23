import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, StyleSheet, useWindowDimensions, View } from "react-native";
import { calendarNative, refreshWidgetViews } from "../calendar/calendar-native";
import { Copy } from "../copy";
import { useLocale } from "../i18n/LocaleProvider";
import { useTheme } from "../theme";
import { Button, TapRow, Txt, ViewHead } from "./base";

type Lock = { enabled: boolean; busy: boolean; change(): void };
const AppLockContext = createContext<Lock | null>(null);

export function AppLockGate({ children }: { children: ReactNode }) {
  const native = useMemo(calendarNative, []);
  const theme = useTheme();
  useLocale();
  const [enabled, setEnabled] = useState(() => native?.widgetAppLockEnabled() ?? false);
  const [authenticated, setAuthenticated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") setAuthenticated(false);
    });
    return () => subscription.remove();
  }, []);

  async function authorize(change: boolean) {
    if (!native || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    try {
      if ((!change || !enabled) && !await native.authenticateWidgetAppLock(Copy.appLockUnlock)) {
        setError(true);
        return;
      }
      if (change) {
        const saved = await native.setWidgetAppLock(!enabled);
        setEnabled(native.widgetAppLockEnabled());
        refreshWidgetViews(saved && enabled);
        if (!saved) setError(true);
      }
      setAuthenticated(true);
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const locked = enabled && !authenticated;
  return (
    <AppLockContext.Provider value={native ? { enabled, busy, change: () => void authorize(true) } : null}>
      <View style={styles.fill}>
        <View style={styles.fill} pointerEvents={locked ? "none" : "auto"}
          accessibilityElementsHidden={locked} importantForAccessibility={locked ? "no-hide-descendants" : "auto"}>
          {!locked && children}
        </View>
        {locked && <View style={[styles.cover, { backgroundColor: theme.c.canvas }]} accessibilityViewIsModal>
          <ViewHead title={Copy.appLockLocked} />
          <Button label={Copy.appLockUnlock} disabled={busy} onPress={() => void authorize(false)} />
          {error && <Txt variant="hint">{Copy.appLockUnavailable}</Txt>}
        </View>}
        {error && !locked && <View style={[styles.notice, { backgroundColor: theme.c.canvas }]}>
          <Txt variant="hint" accessibilityRole="alert">{Copy.appLockUnavailable}</Txt>
        </View>}
      </View>
    </AppLockContext.Provider>
  );
}

/** The row stands under the page of servers, on that page's edge: a phone's, and from this width a tablet's. */
const TWO_COLUMNS = 700;

export function AppLockSetting() {
  const lock = useContext(AppLockContext);
  const { width } = useWindowDimensions();
  useLocale();
  if (!lock) return null;
  return <TapRow accessibilityRole="switch" accessibilityLabel={Copy.appLockSetting}
    accessibilityState={{ checked: lock.enabled, disabled: lock.busy }} disabled={lock.busy} onPress={lock.change}
    style={[styles.setting, { paddingHorizontal: width < TWO_COLUMNS ? 8 : 12 }]}>
    <View style={styles.fill}>
      <Txt variant="bodyMedium">{Copy.appLockSetting}</Txt>
      <Txt variant="hint" tone="ink2">{Copy.appLockNote}</Txt>
    </View>
    <Txt variant="bodyMedium">{lock.enabled ? Copy.appLockOn : Copy.appLockOff}</Txt>
  </TapRow>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, justifyContent: "center", padding: 24, gap: 16 },
  notice: { position: "absolute", bottom: 16, alignSelf: "center", padding: 12 },
  setting: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 12 },
});
