import { useSyncExternalStore } from "react";
import {
  DEFAULT_CHANNELS,
  calendarChoicesOf,
  type CalendarNoticeChoices,
  noticeChoicesOf,
  type NoticeChoices,
  type NoticePermission,
  type NotificationChannels,
} from "@ohmail/client-engine";
import { scopeMayMount } from "../storage/scope.js";
import { isDemoOwned } from "../storage/storage-owner.js";
import type { LocalSweep } from "../session/boot-cache.js";
import { localStorageDoor, type DurableWrite } from "../storage/durable.js";
import { watchStored } from "../storage/persisted-ui.js";

export { channelsAreLive, DEFAULT_CHANNELS } from "@ohmail/client-engine";

/** One key, one JSON object — so a partial write cannot leave two switches disagreeing. */
export const NOTIFICATION_CHANNELS_KEY = "ohmail.notifications.channels";
const preferences = localStorageDoor("notifications.channels");

/** Legacy install-wide records did not identify who wrote them. They stay at their original keys. */
function preferenceKey(base: string, scope: string | null): string | null {
  return scopeMayMount(scope) && !isDemoOwned(scope) ? `${base}.${scope}` : null;
}

/**
 * Read this account's switches on this install, falling back to {@link DEFAULT_CHANNELS}.
 * A failed read reads as the DEFAULTS — not off, not on: the defaults are
 * what a fresh install believes, so a browser with storage blocked behaves
 * like a fresh install rather than like an account that turned everything
 * off (which silently disables a feature the user enabled, with nothing on
 * screen to explain it). Unknown keys are dropped and missing ones
 * defaulted field by field: a newer build's catalogue must not make an
 * older one throw, and a boolean that is not a boolean is not a preference.
 */
export function readChannels(scope: string | null, phone = false): NotificationChannels {
  const key = preferenceKey(NOTIFICATION_CHANNELS_KEY, scope);
  const scoped = key === null ? null : preferences.get(key);
  // The phone still uses its install-wide switches until the first scoped write.
  const raw = scoped ?? (phone && key !== null ? preferences.get(NOTIFICATION_CHANNELS_KEY) : null);
  if (raw === null) return { ...DEFAULT_CHANNELS };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_CHANNELS };
  }
  if (typeof parsed !== "object" || parsed === null) return { ...DEFAULT_CHANNELS };
  const src = parsed as Record<string, unknown>;
  const out = { ...DEFAULT_CHANNELS };
  for (const k of Object.keys(DEFAULT_CHANNELS) as (keyof NotificationChannels)[]) {
    if (typeof src[k] === "boolean") out[k] = src[k] as boolean;
  }
  if (scoped !== null && src.showMailDetails === true) out.showMailDetails = true;
  return out;
}

/**
 * Write them. Best-effort by construction: a blocked store is not a reason to refuse the press,
 * because the switch still governs this session and the pane still reads back what it holds.
 */
export function writeChannels(next: NotificationChannels, scope: string | null): DurableWrite {
  const key = preferenceKey(NOTIFICATION_CHANNELS_KEY, scope);
  if (key === null) return "lost";
  const record = storedBeside(key);
  for (const k of Object.keys(DEFAULT_CHANNELS) as (keyof NotificationChannels)[]) record[k] = next[k];
  if (next.showMailDetails !== undefined) record.showMailDetails = next.showMailDetails;
  // The in-memory value still drives this session; the refusal is no longer silent.
  const written = preferences.set(key, JSON.stringify(record));
  choicesWritten();
  return written;
}

/**
 * The calendar's record of this device's notice choices: its kinds, whether a notice or a widget shows an event's
 * title, when the day's summary rings. Read whole and handed to `noticeChoicesOf`, which reads it member by member.
 */
export const CALENDAR_NOTICES_KEY = "ohmail.notices.calendar";

/** The calendar's stored record as it stands, or `null` where none is stored or it cannot be read: the start values hold. */
export function readCalendarNotices(scope: string | null): unknown {
  const key = preferenceKey(CALENDAR_NOTICES_KEY, scope);
  if (key === null) return null;
  try {
    const raw = preferences.get(key);
    return raw === null ? null : (JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export type CalendarChoiceSetter = <K extends keyof CalendarNoticeChoices>(
  key: K,
  value: CalendarNoticeChoices[K],
) => void;

export function storedCalendarChoices(scope: string | null, ohcalPhone = false): CalendarNoticeChoices {
  return calendarChoicesOf(readCalendarNotices(scope), { ohcalPhone });
}

/** One record write for a set of changed members, so a viewer never sees half the choices moved. */
function patchCalendarNotices(patch: Record<string, unknown>, scope: string | null): DurableWrite {
  const storageKey = preferenceKey(CALENDAR_NOTICES_KEY, scope);
  if (storageKey === null) return "lost";
  const held = readCalendarNotices(scope);
  const record = typeof held === "object" && held !== null && !Array.isArray(held) ? held : {};
  const written = preferences.set(storageKey, JSON.stringify({ ...record, ...patch }));
  choicesWritten();
  return written;
}

export function writeCalendarNotice<K extends keyof CalendarNoticeChoices>(
  key: K,
  value: CalendarNoticeChoices[K],
  scope: string | null,
): DurableWrite {
  return patchCalendarNotices({ [key]: value }, scope);
}

/** Forget the signed-out account's private choices while retaining its older device switches. */
export function forgetNewNoticeChoices(scope: string | null | undefined): LocalSweep {
  const survivors: string[] = [];
  let enumerated = true;
  if (scope === undefined) return { survivors, enumerated };
  for (const base of [NOTIFICATION_CHANNELS_KEY, CALENDAR_NOTICES_KEY]) {
    const key = preferenceKey(base, scope);
    if (key === null) continue;
    try {
      const raw = preferences.get(key);
      if (raw === null) continue;
      let holding: unknown;
      try {
        holding = JSON.parse(raw);
      } catch {
        continue;
      }
      if (typeof holding !== "object" || holding === null || Array.isArray(holding)) continue;
      const next = holding as Record<string, unknown>;
      const fields =
        base === NOTIFICATION_CHANNELS_KEY
          ? ["showMailDetails"]
          : [
              "widgetTitles",
              "summaryDay",
              ...(Object.hasOwn(next, "cal_summary") ? ["cal_summary", "summaryAt"] : []),
            ];
      if (!fields.some((field) => Object.hasOwn(next, field))) continue;
      for (const field of fields) delete next[field];
      const clean = JSON.stringify(next);
      if (preferences.set(key, clean) === "lost" || preferences.get(key) !== clean) survivors.push(key);
    } catch {
      enumerated = false;
      survivors.push(key);
    }
  }
  return { survivors, enumerated };
}

/** Only an accepted draw advances the date. The same account's tabs share the lock and record. */
export async function postCalendarSummaryOnce(
  scope: string,
  day: string,
  /** The account is still the one here: the day is written for nobody else, whatever its agenda became meanwhile. */
  here: () => boolean,
  post: () => boolean | Promise<boolean> | void,
  lock?: (key: string, run: () => Promise<void>) => Promise<void>,
) {
  const key = preferenceKey(CALENDAR_NOTICES_KEY, scope);
  if (key === null) return;
  const held = () => {
    const raw = readCalendarNotices(scope);
    return typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  };
  const run = async () => {
    const { summaryDay } = held();
    if (typeof summaryDay === "string" && summaryDay >= day) return;
    if ((await post()) === true && here()) {
      // The post may have suspended past a later day's write; the record read again has the last say.
      const latest = held();
      if (typeof latest.summaryDay === "string" && latest.summaryDay >= day) return;
      preferences.set(key, JSON.stringify({ ...latest, summaryDay: day }));
    }
  };
  if (lock) await lock(key, run);
  else await run();
}

/*
 * WHEN THIS DEVICE'S CHOICES ARE WRITTEN. The notices' caller reads the choices at each settle of the copy; a switch
 * pressed with no mail moving must reach it at once too, or an alert a surface already holds would ring until the next
 * settle. Moved by a press here, by another tab's write of either record, and by a page restored
 * from the browser's cache.
 */
let choicesStamp = 0;
const choicesHeard = new Set<() => void>();
function choicesWritten(): void {
  choicesStamp += 1;
  for (const heard of [...choicesHeard]) heard();
}
function isChoicesKey(name: string): boolean {
  return name.startsWith(`${NOTIFICATION_CHANNELS_KEY}.`) || name.startsWith(`${CALENDAR_NOTICES_KEY}.`);
}
let stopChoices: (() => void) | null = null;
function hearChoices(heard: () => void): () => void {
  if (stopChoices === null) stopChoices = watchStored(isChoicesKey, choicesWritten);
  choicesHeard.add(heard);
  return () => {
    choicesHeard.delete(heard);
    if (choicesHeard.size === 0 && stopChoices !== null) {
      stopChoices();
      stopChoices = null;
    }
  };
}
const choicesNow = (): number => choicesStamp;
const choicesBeforeHydration = (): number => 0;
export const noticeChoicesVersion = { read: choicesNow, subscribe: hearChoices };

/** The version the notices' caller is handed: the copy's, moved again whenever this device's choices are written. */
export function useNoticesVersion(copy: number): number {
  return copy + useSyncExternalStore(hearChoices, choicesNow, choicesBeforeHydration);
}

/** Permission can change in the OS while the app is in the background. */
export function onNoticeReturn(surface: Window, refresh: () => void): () => void {
  const onVisible = () => {
    if (surface.document.visibilityState === "visible") refresh();
  };
  surface.addEventListener("focus", refresh);
  surface.document.addEventListener("visibilitychange", onVisible);
  return () => {
    surface.removeEventListener("focus", refresh);
    surface.document.removeEventListener("visibilitychange", onVisible);
  };
}

/**
 * The members the stored record holds beside this build's own: an older install's switch, or a
 * newer build's. Kept as they are and read by nothing, so a write here never changes a record
 * another build of this device still reads.
 */
function storedBeside(key: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(preferences.get(key) ?? "null");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const beside: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed))
      if (!(k in DEFAULT_CHANNELS) && k !== "__proto__") beside[k] = v;
    return beside;
  } catch {
    return {};
  }
}

/**
 * THIS INSTALL'S SWITCHES AS THE NOTICES' GATE READS THEM: {@link readChannels} at every call, so a switch pressed a
 * moment ago counts at the next settle. The calendar's record belongs to this same device.
 */
export const storedNoticeChoices = (scope: string | null): NoticeChoices =>
  noticeChoicesOf(readChannels(scope), readCalendarNotices(scope), { ohcalPhone: false });

/**
 * Should this browser have a push subscription at all? Pure, and separated from every call it
 * drives, because it is the whole policy. A subscription exists only to wake a browser that is
 * CLOSED: while a window is open the app syncs on its own and applies every per-event switch with
 * the mirror in front of it. So the question is "is there something worth starting this browser
 * up for", and the only such event is new mail — turning NEW MAIL off drops the subscription
 * while the other switches keep working for an open window (stated in the pane). Happy
 * consequence: "fully off" needs no cooperation from the push service — no subscription, nothing
 * to dial, nothing delivered-then-discarded.
 */
export function subscriptionWanted(channels: NotificationChannels, permission: NoticePermission): boolean {
  return permission === "granted" && channels.master && channels.ohbox;
}

/** Adopt only delivery choices. Permission, wake registration and disclosure belong to the host. */
export function adoptNoticeChoices(
  scope: string | null,
  values: import("../consent/preferences.js").PreferenceView["values"],
  phone = false,
  mailOnly = false,
  reconcile?: () => void,
) {
  const channels = readChannels(scope, phone);
  const previous = channels.ohbox;
  let changed = false;
  for (const name of ["ohbox", "screener", "scheduled", "pairing"] as const) {
    const value = values[name];
    if (typeof value === "boolean" && channels[name] !== value) {
      channels[name] = value;
      changed = true;
    }
  }
  if (changed && writeChannels(channels, scope) !== "lost" && previous !== channels.ohbox) reconcile?.();
  if (mailOnly) return;
  const current = storedCalendarChoices(scope, phone);
  const patch: Record<string, unknown> = {};
  for (const name of [
    "cal_alert",
    "cal_invitation",
    "cal_change",
    "cal_answer",
    "cal_found",
    "cal_summary",
  ] as const) {
    const value = values[name];
    if (typeof value === "boolean" && current[name] !== value) patch[name] = value;
  }
  if (typeof values.summaryMinute === "number" && current.summaryAt !== values.summaryMinute)
    patch.summaryAt = values.summaryMinute;
  if (Object.keys(patch).length > 0) patchCalendarNotices(patch, scope);
}
