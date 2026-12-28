import { CALENDAR_EVENT_DRAFT_PREFIX } from "./calendar-draft-keys.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { durableSet, onLocalStorageChanged } from "./durable.js";
import { scopeSuffix, type StorageScope } from "./scope.js";

/** Another tab's change to a key, and a page restored from the browser's cache, both reread. */
export function watchStored(key: string | ((name: string) => boolean), refresh: () => void): () => void {
  const watches = typeof key === "function" ? key : (name: string) => name === key;
  const stopStorage = onLocalStorageChanged((changed) => {
    if (changed !== null && !watches(changed)) return;
    refresh();
  });
  // A restored page keeps its storage but hears no storage event, so a persisted pageshow too.
  const onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    refresh();
  };
  // globalThis, not window: the shell-global name is restricted here, the event target is not.
  globalThis.addEventListener?.("pageshow", onPageShow);
  return () => {
    stopStorage();
    globalThis.removeEventListener?.("pageshow", onPageShow);
  };
}

/** A primitive stored value read live: another window's write and a restored tab both reread it. */
export function useStoredSnapshot<T>(key: string, read: () => T, fallback: T): T {
  const subscribe = useCallback((refresh: () => void) => watchStored(key, refresh), [key]);
  return useSyncExternalStore(subscribe, read, () => fallback);
}

/**
 * UI state that must survive a reload — "saved if it's collapsed or not so ui stays as one left
 * it" (owner, on the Tags rail group). Local, not server: this is chrome, worth neither a column
 * nor a request per toggle, and legitimately per-machine — a 13" laptop and a 27" display want
 * different answers. Not simply `useState(localStorage.getItem(...))` for two real reasons:
 * hydration — the first render happens on the server, and a mismatch resolves by keeping the
 * SERVER's value, so the stored preference would be read and silently discarded; the read happens in
 * an effect, one frame of the default and then the truth. And storage can refuse — Safari private
 * mode throws on `setItem`, a site-data-blocked browser on read — so every access is wrapped.
 */
export function usePersistedFlag(key: string, fallback: boolean): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState(fallback);
  const writeLost = useRef(false);

  // Read AFTER mount — see the hydration note above. Runs once per key, then watches the jar.
  useEffect(() => {
    writeLost.current = false;
    const refresh = () => {
      if (writeLost.current) return;
      try {
        const raw = window.localStorage.getItem(key);
        setValue(raw === "1" || raw === "0" ? raw === "1" : fallback);
      } catch {
        /* storage blocked or unavailable — the value stands */
      }
    };
    refresh();
    return watchStored(key, refresh);
  }, [key, fallback]);

  const set = useCallback(
    (next: boolean) => {
      setValue(next);
      // The toggle still works for this session; a jar that refused it says so once.
      writeLost.current = durableSet(key, next ? "1" : "0", "ui.flag") === "lost";
    },
    [key],
  );

  return [value, set];
}

/**
 * A capped set of ids under one key — the store behind the dark viewer's per-message "show the
 * original (light) rendering" override. One key, capped: a key per message is unbounded the worse
 * way (ten thousand opened messages leave ten thousand keys nobody collects); one JSON array is
 * bounded to `cap` ids, evicted oldest-first, and the thing forgotten is the least surprising one.
 * An override is a viewing preference, not data — a dropped id just follows the theme next open.
 * Same two hazards as `usePersistedFlag`, handled the same way: the read is a post-mount effect
 * (hydration keeps the server's value otherwise) and every access is wrapped (Safari private mode
 * throws on write).
 */
const OVERRIDE_CAP = 300;

function readIds(key: string, cap: number): string[] | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(-cap) : [];
  } catch {
    return null;
  }
}

/**
 * A NULL KEY is a part drawn where no scope names an account: it reads nothing and writes nothing, and the set lives
 * for the mount alone. The same for {@link usePersistedChoice}.
 */
export function usePersistedIdSet(
  key: string | null,
  cap = OVERRIDE_CAP,
): { has: (id: string) => boolean; set: (id: string, on: boolean) => void } {
  const [ids, setIds] = useState<string[]>([]);
  const writeLost = useRef(false);

  // Read AFTER mount — the hydration note above. Runs once per key.
  useEffect(() => {
    writeLost.current = false;
    if (key === null) {
      setIds((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    try {
      // Every account's ids in one value, which no erasure could find by its key: dropped, never adopted.
      for (const old of RETIRED_ID_SETS) window.localStorage.removeItem(old);
    } catch {
      /* storage blocked — nothing of it is read either */
    }
    const read = readIds(key, cap) ?? [];
    // Another account's key starts from its own set, never from the one this hook held before.
    setIds((prev) => (read.length === 0 && prev.length === 0 ? prev : read));
    // Another tab's dismissal must reach a mounted hook: reread the record (the event value can
    // be stale), and only for notice keys — every other id set stays untouched.
    if (!key.startsWith(ORGANIZING_NOTICE_PREFIX) && !key.startsWith(CALENDAR_NOTICE_PREFIX))
      return undefined;
    const refresh = () => {
      if (writeLost.current) return;
      const latest = readIds(key, cap);
      if (latest === null) return;
      setIds(latest);
    };
    return watchStored(key, refresh);
  }, [key, cap]);

  const set = useCallback(
    (id: string, on: boolean) => {
      setIds((prev) => {
        // Other notices or tabs may have changed this set since the hook last read it.
        const latest = key !== null && !writeLost.current ? readIds(key, cap) : null;
        const current = latest ?? prev;
        const without = current.filter((x) => x !== id);
        if (!on && without.length === current.length) return current;
        // Re-adding moves an id to the newest slot, so eviction stays oldest-first.
        const next = on ? [...without, id].slice(-cap) : without;
        if (key !== null) writeLost.current = durableSet(key, JSON.stringify(next), "ui.idset") === "lost";
        return next;
      });
    },
    [key, cap],
  );

  const has = useCallback((id: string) => ids.includes(id), [ids]);
  return { has, set };
}

/**
 * One value out of a closed set — the store behind Search's result ordering. A third hook because
 * the shape matters: `allowed` is a list or a validator, and a stored value outside it is DISCARDED, not
 * repaired. The preference is about to be sent to a server that refuses an unknown value with a 400
 * rather than substituting a default, so a stale key from a build that offered an option this one no
 * longer does must read as "no preference" — otherwise every search a returning user runs fails
 * until they clear site data, and nothing says why. Same two hazards as its siblings: post-mount
 * read (hydration) and wrapped access (Safari private mode); a refused store means the choice holds
 * for this session only, the right failure for a preference.
 */
export function usePersistedChoice<T extends string>(
  key: string | null,
  allowed: readonly T[] | ((raw: string) => raw is T),
  fallback: T,
): [T, (next: T) => void] {
  // Key and value stay together: a value read under one key must never answer for another.
  const [held, setHeld] = useState<{ key: string | null; value: T }>({ key, value: fallback });
  const writeLost = useRef(false);

  // Before the first paint: a saved choice never shows its default first.
  useLayoutEffect(() => {
    writeLost.current = false;
    // A new key starts at the fallback even when storage is null, invalid or blocked — the pair is
    // committed anyway, so the previous key's value cannot reappear.
    setHeld({ key, value: fallback });
    if (key === null) return;
    const refresh = () => {
      if (writeLost.current) return;
      try {
        const raw = window.localStorage.getItem(key);
        // The membership test IS the validator — see the note above on why a stale value is
        // dropped rather than repaired.
        if (
          raw !== null &&
          (typeof allowed === "function" ? allowed(raw) : (allowed as readonly string[]).includes(raw))
        ) {
          setHeld({ key, value: raw as T });
        } else {
          setHeld({ key, value: fallback });
        }
      } catch {
        /* storage blocked or unavailable — the value stands */
      }
    };
    refresh();
    return watchStored(key, refresh);
    // `allowed` is a module-level constant at every call site; listing it would re-run this
    // effect on every render for a caller that built the array inline, and re-reading storage
    // would stamp over a choice the user has since made in this session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const set = useCallback(
    (next: T) => {
      setHeld({ key, value: next });
      // The choice still holds for this session; a jar that refused it says so once.
      if (key !== null) writeLost.current = durableSet(key, next, "ui.choice") === "lost";
    },
    [key],
  );

  return [held.key === key ? held.value : fallback, set];
}

/**
 * Namespaced so a future preference cannot collide with an unrelated one, and so everything
 * this app stores is greppable from a single prefix.
 */
export const UI_KEYS = {
  dayAgendaClosed: "ohmail.ui.calendar.dayAgendaClosed",
  tagsOpen: "ohmail.ui.rail.tagsOpen",
  /** The browser remembers dismissing the desktop download offer across sign-ins. */
  desktopCtaDismissed: "ohmail.desktopCtaDismissed",
  /** The rail's Folders group — `tagsOpen`'s sibling, one flag for the whole group. */
  foldersOpen: "ohmail.ui.rail.foldersOpen",
  /**
   * The three columns' widths — `{"v":1,"rail":<px>,"list":<px>}`, a field absent meaning the
   * default and the key removed when both are. Named here so everything this app stores stays
   * greppable from one prefix, but read and written by `column-store.ts`: the two widths are ONE
   * record (a reset of one must not rewrite the other), they are stamped on `<html>` before first
   * paint by a script with no React, and a drag writes at 60 Hz and persists once — none of which
   * suits a post-mount hook. Per machine, and it survives sign-out with the rail's disclosures and
   * the face pin: there is no mail in a number of pixels
   * (`test/sign-out-clears-durable-stores.test.ts` records that decision).
   */
  columns: "ohmail.ui.columns",
} as const;

/** Dismissal is kept only when the frame names an account. */
export const ORGANIZING_NOTICE_PREFIX = "ohmail.ui.ohbox.organizingNotice.notNow.";

const CALENDAR_NOTICE_PREFIX = "ohmail:calendar-notices:";

export function calendarNoticesKey(scope: string): string {
  if (typeof scope !== "string" || scope === "") throw new Error("ohmail: a calendar notice has no owner");
  return CALENDAR_NOTICE_PREFIX + scope;
}

export function organizingNoticeKey(scope: string): string {
  if (typeof scope !== "string" || scope === "") throw new Error("ohmail: an organizing notice has no owner");
  return `${ORGANIZING_NOTICE_PREFIX}${scope}`;
}

/**
 * The Search result order, per account and per device. Per account because two people sharing a
 * browser must not inherit each other's preferences — the rule `boot-cache.ts` keys on, for a weaker
 * reason here but the same habit. Per device because it is chrome: a laptop and a phone may
 * disagree. `owner` is the scope the view's shell hands in, never looked up: the account on the
 * web, the mounted mailbox on the desktop, the pairing on the paired page. `null` keeps the `local`
 * key a surface with no account always had, and a scope nobody handed in is refused.
 */
export function searchSortKey(owner: StorageScope): string {
  return `ohmail.ui.search.sort.${scopeSuffix(owner)}`;
}

/**
 * The OPENED branches of the folder tree (FOLDERS-SPEC.md §15), as `mailboxId|path`, stored through
 * {@link usePersistedIdSet} so the default needs no seeding — a branch never touched has no entry
 * anywhere, and one the user opens stays open across sessions. Per account, `owner` as in
 * {@link searchSortKey}: the paths are the account's folder names, and its erasure finds them by the key.
 */
export function foldersOpenedKey(owner: StorageScope): string {
  return `ohmail.ui.rail.foldersOpened.${scopeSuffix(owner)}`;
}

export {
  CALENDAR_EVENT_DRAFT_PREFIX,
  calendarEventDraftKey,
  calendarEventDraftOwner,
  legacyLetterEventDraftKey,
} from "./calendar-draft-keys.js";

export function calendarEditDraftPrefix(scope: StorageScope): string {
  return `${CALENDAR_EVENT_DRAFT_PREFIX}${scopeSuffix(scope)}:edit:`;
}

/** Reader preferences under this prefix are stored per account on this device. */
export const PREFERENCES_PREFIX = "ohmail.boot.pendingPreferences.";

export function pendingPreferencesKey(owner: string, calendar = false): string {
  if (typeof owner !== "string" || owner === "") throw new Error("ohmail: pending preferences have no owner");
  return PREFERENCES_PREFIX + owner + (calendar ? ":calendar" : "");
}

export const SUBJECT_DISPLAY_PREFIX = "ohmail.ui.reader.subject:";

export function subjectDisplayKey(owner: StorageScope): string {
  return `${SUBJECT_DISPLAY_PREFIX}${scopeSuffix(owner)}`;
}

/** A separate value in the subject choice's account-scoped preference family. */
export function threadOrderKey(owner: StorageScope): string {
  return `${subjectDisplayKey(owner)}:thread-order`;
}

/** Whether list rows name the receiving mailbox: in the same family, and absent means no. */
export function mailboxChipKey(owner: StorageScope): string {
  return `${subjectDisplayKey(owner)}:mailbox-chip`;
}

/** Whether the account uses tags on this device. */
export function tagsEnabledKey(owner: StorageScope): string {
  return `${subjectDisplayKey(owner)}:tags-enabled`;
}

/** Whether Trash stands in the sidebar on a device that has no account to ask: absent means no. */
export function trashInSidebarKey(owner: StorageScope): string {
  return `${subjectDisplayKey(owner)}:trash-in-sidebar`;
}

/** Ids the reader chose to view in their ORIGINAL (light) rendering despite a dark theme; per account, as above. */
export function mailOriginalKey(owner: StorageScope): string {
  return `ohmail.ui.mail.original.${scopeSuffix(owner)}`;
}

/** The two sets as earlier builds kept them, every account's ids in one device-wide value: never read again. */
export const RETIRED_ID_SETS: readonly string[] = ["ohmail.ui.rail.foldersOpened", "ohmail.ui.mail.original"];

/*
 * `ohmail.ui.readingAlong.<owner>` — which mailboxes this install is reading along on purpose.
 *
 * Named here so everything this app stores stays greppable from one prefix, and DECLARED in
 * `reading-along.ts` (`READING_ALONG_PREFIX`, `readingAlongKey`) rather than here: that module
 * owns what the value means, sign-out sweeps the prefix, and a key spelled in two files is two
 * spellings waiting to disagree. Importing it back here would close a cycle for nothing.
 */
