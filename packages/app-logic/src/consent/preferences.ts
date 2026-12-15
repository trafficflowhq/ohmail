import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import {
  calendarDefaults,
  calendarDisplayDefaults,
  readCalendarPreferences,
  calendarMember,
  isPreferenceDocument,
  isPreferenceOperation,
  preferenceDefaults,
  preferenceMembers,
  preferenceValue,
  readUiPreferences,
  type PreferenceMember,
  type PreferenceOperation,
  type PreferenceValue,
  type UiPreferences,
} from "@trafficflow/core/ui-preferences";
import { afterVerbKeyFor } from "../press/after-verb.js";
import { seedNotNowKey } from "../mailboxes/first-run/seed-offer.js";
import { pileNoteNotNowKey } from "../lists/pile-note.js";
import { NOTIFICATION_CHANNELS_KEY, CALENDAR_NOTICES_KEY } from "../notices/browser-channels.js";
import { isDemoOwned } from "../storage/storage-owner.js";
import { localStorageDoor } from "../storage/durable.js";
import {
  imageQualityKeyFor,
  legacyImageShrinkKeyFor,
  LEGACY_LEVEL_MIGRATION,
} from "../write/image-quality.js";
import {
  PREFERENCES_PREFIX,
  subjectDisplayKey,
  mailboxChipKey,
  searchSortKey,
  organizingNoticeKey,
  tagsEnabledKey,
  threadOrderKey,
} from "../storage/persisted-ui.js";
import { readBootCache, writeBootCache } from "../session/boot-cache.js";
import { browserOnlineNow, subscribeBrowserNetwork } from "../session/browser-online.js";
import type { ConsentTransport } from "./consent-state.js";

const storage = localStorageDoor("preferences");
interface Pending {
  id: string;
  position: number;
  operation: PreferenceOperation;
  attempted?: number;
  prior?: number;
}
type Values = Partial<Record<PreferenceMember, PreferenceValue>>;
export interface PreferenceView {
  values: Values;
  change: (operation: PreferenceOperation) => void;
  rejected: boolean;
}
type Send = NonNullable<ConsentTransport["changePreference"]>;
const cache = "preferences";
const retryWindow = 23 * 60 * 60 * 1000;

function refused(error: unknown) {
  const reply = error as {
    status?: number;
    code?: string;
    retryable?: boolean;
    wire?: { retryable?: boolean };
  } | null;
  if (!reply || reply.retryable || reply.wire?.retryable || reply.code === "not_signed_in") return false;
  return (
    reply.status === 413 ||
    (reply.status === 400 && reply.code === "validation_failed") ||
    (reply.status === 409 && (reply.code === "conflict" || reply.code === "idempotency_replay"))
  );
}

function rejectionKey(key: string, operation: PreferenceOperation) {
  return key + ":rejected" + (operation.mode === "seed" ? ":" + operation.member : "");
}

function rejectedSeed(key: string, operation: PreferenceOperation) {
  if (operation.mode !== "seed") return false;
  try {
    const prior = JSON.parse(storage.get(rejectionKey(key, operation)) ?? "null")?.operation;
    return prior?.mode === "seed" && JSON.stringify(prior.value) === JSON.stringify(operation.value);
  } catch {
    return false;
  }
}

function restore(prefix: string): Pending[] {
  const pending: Pending[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith(prefix)) continue;
    try {
      const item = JSON.parse(storage.get(key) ?? "null");
      if (
        item &&
        typeof item.id === "string" &&
        prefix + item.id === key &&
        Number.isSafeInteger(item.position) &&
        isPreferenceOperation(item.operation)
      )
        pending.push(item);
    } catch {
      /* A damaged entry must not hide the remaining edits. */
    }
  }
  return pending.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

type CalendarImport = (scope: string) => Record<string, unknown>;
function seedChoices(
  scope: string,
  change: PreferenceView["change"],
  calendar: boolean,
  legacy?: CalendarImport,
) {
  function seed(member: PreferenceMember, value: unknown) {
    if (calendar !== Object.hasOwn(calendarDefaults, member)) return;
    const op = { member, mode: "seed", action: "set", value };
    if (isPreferenceOperation(op)) change(op);
  }
  const chip = storage.get(mailboxChipKey(scope));
  if (chip === "on" || chip === "off") seed("mailboxChip", chip === "on");
  seed("subjectHeading", storage.get(subjectDisplayKey(scope)));
  seed("searchSort", storage.get(searchSortKey(scope)));
  seed("afterVerb", storage.get(afterVerbKeyFor(scope)));
  seed(
    "imageQuality",
    storage.get(imageQualityKeyFor(scope)) ??
      LEGACY_LEVEL_MIGRATION[storage.get(legacyImageShrinkKeyFor(scope)) ?? ""],
  );
  seed("seedReview", storage.get(seedNotNowKey(scope)));
  for (const pile of ["news", "receipts"] as const) {
    const count = storage.get(pileNoteNotNowKey(pile, scope));
    if (count !== null && /^\d+$/.test(count))
      seed(pile === "news" ? "newsNote" : "receiptsNote", Number(count));
  }
  try {
    seed("organizingNotice", JSON.parse(storage.get(organizingNoticeKey(scope)) ?? "null"));
  } catch {
    /* Ignore an unreadable legacy record. */
  }
  for (const [prefix, names] of [
    [NOTIFICATION_CHANNELS_KEY, ["ohbox", "screener", "scheduled", "pairing"]],
    [
      CALENDAR_NOTICES_KEY,
      ["cal_alert", "cal_invitation", "cal_change", "cal_answer", "cal_found", "cal_summary", "summaryAt"],
    ],
    [null, Object.keys(calendarDisplayDefaults) as (keyof typeof calendarDisplayDefaults)[]],
  ] as const) {
    try {
      const raw =
        prefix === null ? (legacy?.(scope) ?? {}) : JSON.parse(storage.get(prefix + "." + scope) ?? "{}");
      for (const name of names) {
        const member = name === "summaryAt" ? "summaryMinute" : name;
        // Old channel and phone records included every default, even after an unrelated press.
        if (
          prefix !== CALENDAR_NOTICES_KEY &&
          JSON.stringify(raw[name]) === JSON.stringify(preferenceDefaults[member])
        )
          continue;
        seed(member, raw[name]);
      }
    } catch {
      /* Ignore an unreadable legacy record. */
    }
  }
  const tags = storage.get(tagsEnabledKey(scope));
  if (tags === "on" || tags === "off") seed("tagsEnabled", tags === "on");
  const order = storage.get(threadOrderKey(scope));
  if (order === "top" || order === "bottom") seed("threadOrder", order);
}

export function preferenceValues(raw: unknown) {
  return overlay(readUiPreferences(raw), []);
}
function overlay(confirmed: UiPreferences, queue: Pending[]) {
  const entries = { ...confirmed.entries };
  for (const { operation } of queue) {
    const { member, mode } = operation;
    if (mode === "seed" && entries[member]) continue;
    entries[member] = { value: preferenceValue(entries[member], operation), stamp: 0 };
  }
  const values: Values = {};
  for (const member of preferenceMembers) {
    const entry = entries[member];
    if (!entry) continue;
    // Older postponements carry no import date. The receipt bounds them for subsequent imports.
    if (member === "seedReview" && entry.value === "1" && entry.stamp > 0 && entry.stamp <= 8.64e15)
      values[member] = new Date(entry.stamp).toISOString();
    else values[member] = entry.value ?? preferenceDefaults[member];
  }
  return values;
}

function enqueue(operation: PreferenceOperation, confirmed: UiPreferences, queue: Pending[], prefix: string) {
  if (
    operation.mode === "seed" &&
    (confirmed.entries[operation.member] || queue.some((item) => item.operation.member === operation.member))
  )
    return;
  if (operation.mode === "edit" && (operation.action === "set" || operation.action === "reset")) {
    const kept = queue.filter((item) => {
      if (item.operation.member !== operation.member || item.attempted !== undefined) return true;
      storage.remove(prefix + item.id);
      return false;
    });
    queue.splice(0, queue.length, ...kept);
  }
  const item = {
    operation,
    id: crypto.randomUUID(),
    position: Math.max(Date.now(), (queue.at(-1)?.position ?? 0) + 1),
  };
  queue.push(item);
  return item;
}

function prepareAttempt(item: Pending, prior: number | undefined, save: (item: Pending) => void) {
  if (item.attempted === undefined) {
    item.attempted = Date.now();
    if (prior !== undefined) item.prior = prior;
    save(item);
  } else if (Date.now() - item.attempted >= retryWindow) {
    // A lost acknowledgement may have been followed by a newer choice.
    if (item.prior !== prior) return false;
    item.operation = { ...item.operation, ifUnchanged: item.prior ?? null };
    save(item);
  }
  return true;
}

function merge(confirmed: UiPreferences, incoming: UiPreferences, bucket: string, scope: string) {
  for (const member of preferenceMembers) {
    const entry = incoming.entries[member];
    if (entry && entry.stamp > (confirmed.entries[member]?.stamp ?? -1)) confirmed.entries[member] = entry;
  }
  writeBootCache(bucket, scope, confirmed);
}
function pendingStore(prefix: string, paint: () => void, advance: () => void) {
  return {
    save(item: Pending) {
      storage.set(prefix + item.id, JSON.stringify(item));
      paint();
    },
    finish(item: Pending) {
      storage.remove(prefix + item.id);
      advance();
      paint();
    },
  };
}

/** The wire is enabled only by a successful consent read in this mount. A cache can paint, never send. */
export function preferenceSession(
  scope: string,
  send: Send,
  calendar = false,
  legacy?: CalendarImport,
  restricted = true,
) {
  const key = PREFERENCES_PREFIX + scope + (calendar ? ":calendar" : "");
  const bucket = calendar ? "calendarPreferences" : cache;
  const prefix = key + ":pending:";
  const read = (raw: unknown) =>
    calendar ? readCalendarPreferences(raw, restricted) : readUiPreferences(raw);
  const confirmed = readBootCache(bucket, scope, read) ?? read(null);
  const queue = restore(prefix).filter(
    (item) => !calendar || calendarMember(item.operation.member, restricted),
  );
  let view: PreferenceView | null = null;
  let active = false;
  let supported: boolean | undefined;
  let busy = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let rejected = false;
  const listeners = new Set<() => void>();
  function paint() {
    const values = overlay(confirmed, queue);
    view = supported === false ? null : { values, change, rejected };
    for (const notify of listeners) notify();
  }
  const { save, finish } = pendingStore(prefix, paint, () => queue.shift());
  function change(operation: PreferenceOperation) {
    if (!active || !isPreferenceOperation(operation)) return;
    if (calendar && !calendarMember(operation.member, restricted)) return;
    if (rejectedSeed(key, operation)) return;
    const item = enqueue(operation, confirmed, queue, prefix);
    if (!item) return;
    rejected = false;
    save(item);
    void drain();
  }
  async function drain() {
    if (busy || !active || !supported || retry !== undefined || !browserOnlineNow()) return;
    busy = true;
    try {
      while (active && supported && queue.length && browserOnlineNow()) {
        const item = queue[0]!;
        const member = item.operation.member;
        const prior = confirmed.entries[member]?.stamp;
        if (!prepareAttempt(item, prior, save)) {
          finish(item);
          continue;
        }
        try {
          const reply = await send(item.operation, item.id);
          if (!active) return;
          const doc = readUiPreferences({ version: 1, entries: { [member]: reply } });
          if (!doc.entries[member]) throw new Error("Invalid preference reply");
          merge(confirmed, doc, bucket, scope);
          delay = 1000;
        } catch (error) {
          if (!active) return;
          if (!refused(error)) {
            retry = setTimeout(() => {
              retry = undefined;
              void drain();
            }, delay);
            delay = Math.min(delay * 2, 60000);
            return;
          }
          storage.set(rejectionKey(key, item.operation), JSON.stringify(item));
          rejected = true;
        }
        finish(item);
      }
    } finally {
      busy = false;
    }
  }
  function accept(raw: unknown) {
    if (!active) return;
    supported = isPreferenceDocument(raw);
    if (!supported) return paint();
    merge(confirmed, read(raw), bucket, scope);
    clearTimeout(retry);
    retry = undefined;
    seedChoices(scope, change, calendar, legacy);
    paint();
    void drain();
  }
  paint();
  return {
    accept,
    mount() {
      active = true;
      const reconnect = () => {
        clearTimeout(retry);
        retry = undefined;
        void drain();
      };
      const unsubscribe = subscribeBrowserNetwork(reconnect, () => {});
      paint();
      return () => {
        unsubscribe();
        active = false;
        clearTimeout(retry);
        retry = undefined;
      };
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    snapshot: () => view,
  };
}

const empty = () => null;
const idle = () => () => {};
export function usePreferences(
  scope: string | null,
  send: Send | undefined,
  calendar = false,
  legacy?: CalendarImport,
  restricted = true,
) {
  const session = useMemo(
    () =>
      scope && !isDemoOwned(scope) && scope !== "local" && scope !== "anon" && send
        ? preferenceSession(scope, send, calendar, legacy, restricted)
        : null,
    [scope, send, calendar, legacy, restricted],
  );
  useLayoutEffect(() => session?.mount(), [session]);
  const view = useSyncExternalStore(session?.subscribe ?? idle, session?.snapshot ?? empty, empty);
  return { view, accept: session?.accept };
}
