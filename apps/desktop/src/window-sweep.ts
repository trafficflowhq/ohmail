/**
 * THE WINDOW'S OWN KEYS FOR A MAILBOX IT SERVED, removed when that account ends here: Sign out, the
 * account's erasure, a revoke. The window keys its storage by the mailbox the engine serves
 * (`setStorageOwner` in `DesktopGate.tsx`), and the web's `forgetThisBrowser` never runs in it, so the
 * compose scratch, the reply buffers and the intent journals outlived the account. This is that sweep,
 * scoped to the mailboxes named: another mailbox's keys and the preferences stay, and the reply buffers
 * that name no mailbox go whole. A lapse (an expired sign-in) keeps them, as it keeps the mail. Only an
 * erasure takes the send lanes, and the mailbox's preferences and tab notes, as well.
 */

import { forgetNewNoticeChoices } from "@ohmail/app-logic/notices/browser-channels";
import { ROUTING_INTENTS_PREFIX, TOLD_DEVICES_PREFIX } from "@ohmail/client-engine";
import { clearBootCaches, dropLocalStorageKeysWhere, type LocalSweep } from "@ohmail/app-logic/session/boot-cache";
import {
  COMPOSE_DRAFT_PREFIX, COMPOSE_ROW_PREFIX, COMPOSE_SESSION_PREFIX, LEGACY_COMPOSE_DRAFT_KEY,
} from "@ohmail/app-logic/writing/compose";
import { DELETE_INTENTS_PREFIX } from "@ohmail/app-logic/press/delete-intents";
import {
  OWNED_REPLY_DRAFT_PREFIX, OWNED_REPLY_META_PREFIX, REPLY_DRAFT_PREFIX, REPLY_META_PREFIX, queuedSendNoticePrefix, sentCopyNotesKey,
} from "@ohmail/app-logic/writing/mail-send";
import { isOwnerShaped } from "@ohmail/app-logic/storage/owner-cookie";
import {
  PREFERENCES_PREFIX,
  calendarEventDraftOwner,
  RETIRED_ID_SETS,
} from "@ohmail/app-logic/storage/persisted-ui";
import { READING_ALONG_PREFIX } from "@ohmail/app-logic/reading/reading-along";
import { unsubscribeSeenKey } from "@ohmail/app-logic/screener";
import { SCREENER_INTENTS_PREFIX } from "@ohmail/app-logic/screener/screener-intents";
import { SEND_LOCKS_PREFIX } from "@ohmail/app-logic/writing/send-lock";
import { namesOwner } from "@ohmail/app-logic/storage/storage-owner";
import { ACCESS_VERDICT_PREFIX } from "@ohmail/app-logic/doors/wall-lift";
import { forgetInvitationReceipts, isInvitationReceiptKey } from "./invitation-receipts.js";
import { windowSentFoldersKey } from "./window-outbox-store.js";

/**
 * The keys built as `<prefix><mailbox>`, the compose three also as `<prefix><mailbox>.<composer>`. Not the
 * send lanes: Sign out and a revoke keep them, as the engine keeps the queued sends for the account's next
 * sign-in, where the record still guards against a second send ({@link forgetErasedWindowScopes} takes them).
 * The last is the two numbers of the account's devices this window has told (`told-devices.ts`): kept past a
 * sign-out, the next sign-in here would be told of the device that sign-in itself made.
 */
export const WINDOW_SCOPED_PREFIXES: readonly string[] = [
  SCREENER_INTENTS_PREFIX, DELETE_INTENTS_PREFIX, ROUTING_INTENTS_PREFIX,
  COMPOSE_DRAFT_PREFIX, COMPOSE_SESSION_PREFIX, COMPOSE_ROW_PREFIX, READING_ALONG_PREFIX, ACCESS_VERDICT_PREFIX,
  TOLD_DEVICES_PREFIX,
];

/**
 * THE MAILBOX A CLOUD DOOR LAST SHOWED, kept across launches: a revoke or an erasure heard at a launch
 * shows its card before any mail, so that launch never shows the mailbox whose keys are owed.
 */
export const CLOUD_SCOPE_KEY = "ohmail.desktop.cloudScope";

const CLOUD_DISCLOSURE_OWNER_KEY = "ohmail.desktop.cloudDisclosureOwner";

export function rememberCloudScope(scope: string, owner?: string | null): void {
  try {
    window.localStorage.setItem(CLOUD_SCOPE_KEY, scope);
    if (owner && isOwnerShaped(owner)) {
      window.localStorage.setItem(CLOUD_DISCLOSURE_OWNER_KEY, JSON.stringify({ scope, owner }));
    } else {
      window.localStorage.removeItem(CLOUD_DISCLOSURE_OWNER_KEY);
    }
  } catch { /* a refused jar holds no keys to sweep either */ }
}

export function rememberedCloudScope(): string | null {
  try {
    return window.localStorage.getItem(CLOUD_SCOPE_KEY);
  } catch {
    return null;
  }
}

/** The remembered account is attached to the last mailbox this window actually served. */
export function rememberedCloudDisclosureOwner(): string | null {
  try {
    const raw = window.localStorage.getItem(CLOUD_DISCLOSURE_OWNER_KEY);
    if (raw === null) return null;
    const marker = JSON.parse(raw) as { scope?: unknown; owner?: unknown } | null;
    return typeof marker?.scope === "string" && marker.scope === rememberedCloudScope() &&
      typeof marker.owner === "string" && isOwnerShaped(marker.owner) ? marker.owner : null;
  } catch {
    return null;
  }
}

/**
 * `<p><scope>`, its hand-off slot, or `<p><scope>.<composer>` — never another mailbox's (mbx-10, mbx-1.x) —
 * a reply buffer the mailbox typed, `<p><scope>:<lane>`, and the mailbox's calendar drafts.
 */
function scopedTo(key: string, scope: string): boolean {
  const preference = PREFERENCES_PREFIX + scope;
  return (
    [preference, preference + ":calendar"].some(
      (prefix) =>
        key.startsWith(prefix + ":pending:") ||
        key === prefix + ":rejected" ||
        key.startsWith(prefix + ":rejected:"),
    ) ||
    calendarEventDraftOwner(key) === scope ||
    key.startsWith(`${COMPOSE_DRAFT_PREFIX}${scope}:handoff:`) ||
    isInvitationReceiptKey(key, scope) ||
    WINDOW_SCOPED_PREFIXES.some((p) => {
      const at = `${p}${scope}`;
      return key === at || (key.startsWith(`${at}.`) && !/[.:]/.test(key.slice(at.length + 1)));
    }) ||
    [OWNED_REPLY_DRAFT_PREFIX, OWNED_REPLY_META_PREFIX].some((p) => key.startsWith(`${p}${scope}:`))
  );
}

/**
 * Remove the window's keys for `scopes`, read back: Sign out's and a revoke's sweep, the send lanes kept.
 * A reply buffer that names no mailbox (written before they did) goes whole; one that names a mailbox goes
 * with it, along with its Sent copy notes and queued delivery confirmations. Without a scope, a card still
 * up at the next launch has nothing to sweep. The marker goes once a clean sweep covered it; a sweep that did not read back clean
 * keeps it, and the next end retries.
 */
export function forgetWindowScopes(scopes: readonly (string | null | undefined)[]): LocalSweep | null {
  return sweepScopes(scopes, (key, scope) => {
    const notes = sentCopyNotesKey(scope);
    return key === notes || key.startsWith(queuedSendNoticePrefix(notes));
  });
}

/**
 * AN ERASED ACCOUNT'S SWEEP: {@link forgetWindowScopes}, each mailbox's send lane (exactly
 * `<SEND_LOCKS_PREFIX><mailbox>`), and every other key and tab note naming the mailbox ({@link namesOwner}),
 * its preferences included, which Sign out and a revoke keep, and the id sets an earlier build kept for every
 * mailbox in one value. The engine discarded the window's outbox with the account, so no send is owed and
 * nothing else would ever prune them. The send-record door census admits this function, and no other, to name
 * the jar's prefix.
 */
export function forgetErasedWindowScopes(
  scopes: readonly (string | null | undefined)[], disclosureOwner?: string | null,
): LocalSweep | null {
  return sweepScopes(scopes, (key, scope) =>
    key === `${SEND_LOCKS_PREFIX}${scope}` || key === sentCopyNotesKey(scope) || namesOwner(key, scope)
    || RETIRED_ID_SETS.includes(key), true,
    disclosureOwner && isOwnerShaped(disclosureOwner) && disclosureOwner !== "local" && disclosureOwner !== "anon"
      ? unsubscribeSeenKey(disclosureOwner) : undefined);
}

function sweepScopes(
  scopes: readonly (string | null | undefined)[], alsoGone: (key: string, scope: string) => boolean, notes = false,
  exactKey?: string,
): LocalSweep | null {
  const owed = [...new Set(scopes.filter((s): s is string => typeof s === "string" && isOwnerShaped(s)))];
  if (owed.length === 0 && !exactKey) return null;
  const keys = dropLocalStorageKeysWhere((k) =>
    k === exactKey || (owed.length > 0 && (k === LEGACY_COMPOSE_DRAFT_KEY || k.startsWith(REPLY_DRAFT_PREFIX) || k.startsWith(REPLY_META_PREFIX)))
    || owed.some((s) => scopedTo(k, s) || k === windowSentFoldersKey(s) || alsoGone(k, s)));
  for (const scope of owed) {
    forgetInvitationReceipts(scope, !keys.enumerated || keys.survivors.some((key) => isInvitationReceiptKey(key, scope)));
  }
  const sweeps = [keys, ...owed.flatMap((s) => [clearBootCaches(s), forgetNewNoticeChoices(s)])];
  // The tab's notes naming the mailbox, an erasure's alone; one left over keeps the marker below for a retry.
  if (notes) sweeps.push(dropLocalStorageKeysWhere((k) => owed.some((s) => namesOwner(k, s, true)), "sessionStorage"));
  const swept: LocalSweep = {
    survivors: sweeps.flatMap((s) => s.survivors),
    enumerated: sweeps.every((s) => s.enumerated),
  };
  if (swept.enumerated && swept.survivors.length === 0) {
    const marker = rememberedCloudScope();
    if (marker !== null && owed.includes(marker)) {
      try {
        window.localStorage.removeItem(CLOUD_DISCLOSURE_OWNER_KEY);
        window.localStorage.removeItem(CLOUD_SCOPE_KEY);
      } catch { /* kept: the next end sweeps again */ }
    }
  } else {
    console.warn("ohmail desktop: the window's sweep did not complete", {
      enumerated: swept.enumerated,
      survivors: swept.survivors.length,
    });
  }
  return swept;
}
