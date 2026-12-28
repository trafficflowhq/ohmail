/**
 * The calendar's one door to its native module, the `*-native.ts` twin the node suite never imports. Null where the
 * build carries no such module: nothing is kept and nothing rings outside the app.
 */
import { requireOptionalNativeModule } from "expo";
import { networkNow } from "../net/network-door";

import { CalendarAdmission } from "./live-port";
import type { CalendarNative } from "./calendar-port";
import { captureInitialWidgetLink } from "./opened";

export function calendarNative(): CalendarNative | null {
  return requireOptionalNativeModule<CalendarNative>("OhmailCalendar");
}

/** A restored Android task's current intent can be newer than Expo's saved launch URL. */
export function recoverWidgetLaunch(): void {
  let path: string | null | undefined;
  try {
    const linking = requireOptionalNativeModule<{ getLinkingURL(): string | null }>("ExpoLinking");
    path = calendarNative()?.widgetLaunchUrl?.() ?? linking?.getLinkingURL();
  } catch {
    return;
  }
  if (path) captureInitialWidgetLink(path);
}

const admission = new CalendarAdmission();
const listeners = new Set<() => void>();
let widgetVersion = 0;
let calendarPreviewVersion = 0;
export const widgetRevision = () => widgetVersion;
export const calendarPreviewRevision = () => calendarPreviewVersion;
export function watchWidgetAdmission(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function refreshWidgetViews(restoreCalendarPreview = false) {
  if (restoreCalendarPreview) calendarPreviewVersion++;
  widgetVersion++;
  for (const changed of listeners) changed();
}
export const calendarAdmits = (instance: string): boolean => admission.allows(instance);

export function calendarLifecycle() {
  const native = calendarNative();
  if (!native) return undefined;
  return {
    open: async (instance: string) => {
      if (admission.allows(instance)) return;
      recoverWidgetLaunch();
      await admission.open(native, instance);
      refreshWidgetViews();
    },
    revoke: (instance: string) => admission.revoke(native, instance),
    fenceWidgets: (instance: string) => admission.fenceWidgets(native, instance),
    close: () => admission.close(native),
  };
}

export function mailWidgetFreshness(asOf: string | null) {
  const checkedAt = asOf === null ? NaN : Date.parse(asOf);
  return Number.isFinite(checkedAt) && checkedAt >= 0 ? { checkedAt, offline: networkNow() === "offline" } : undefined;
}

export function publishMailWidget(instance: string, value: unknown, freshness?: ReturnType<typeof mailWidgetFreshness>): Promise<boolean> {
  const native = calendarNative();
  if (!native) return Promise.resolve(false);
  return admission.keepMail(native, instance, value, freshness);
}

export function setWidgetsLocked(locked: boolean): void {
  const native = calendarNative();
  if (native) void admission.setAccessLocked(native, locked).finally(refreshWidgetViews).catch(() => undefined);
}

export function setWidgetAccounts(instances: string[]): void {
  void calendarNative()?.setWidgetAccounts(instances).catch(() => false);
}
