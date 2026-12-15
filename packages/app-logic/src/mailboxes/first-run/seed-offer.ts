/**
 * WHEN THE SENT-MAIL REVIEW TAKES THE STAGE, moved out of the web shell (`apps/webapp/app/shell/seed-offer.ts`) with
 * the scope a required argument: the "Not now" is kept for the account the mount's scope names, on this device. One
 * instance a frame: whoever computes it provides it ({@link SeedOfferContext}) and the stage reads that one.
 */
import { ConsentContext } from "../../consent/consent-row.js";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { localStorageDoor } from "../../storage/durable.js";
import { scopeSuffix, type StorageScope } from "../../storage/scope.js";

/**
 * `ohmail.ui.seed.notNow.<owner>` — "Not now" on the sent-mail review, for one account on this
 * device. A dismissal and no mail, so it survives sign-out (`sign-out-clears-durable-stores`).
 * The scope is the one the shell hands in; a scope nobody handed in is refused.
 */
export function seedNotNowKey(owner: StorageScope): string {
  return `ohmail.ui.seed.notNow.${scopeSuffix(owner)}`;
}

/** Whether the mailbox facts hold a live mailbox, or `null` while the facts are unavailable. */
export function hasLiveMailbox(facts: readonly { status: string }[] | null | undefined): boolean | null {
  return facts?.some((m) => m.status !== "disabled") ?? null;
}

/**
 * WHEN THE ACCOUNT'S SENT MAIL WAS LAST COMPLETE: the latest instant a live mailbox's first import finished, `null`
 * while none has (or the mailboxes are unread). A host that cannot say when an import finished (the field absent, an
 * older server) answers with the connect. The review is answered once and sent mail keeps arriving after the answer,
 * a mailbox connected later most of all: an instant later than the answer is what brings the review back.
 */
export function historyThroughOf(
  facts: readonly { status: string; createdAt?: string; initialImportCompletedAt?: string | null }[] | null,
): string | null {
  let latest: string | null = null;
  for (const m of facts ?? []) {
    if (m.status === "disabled") continue;
    const at = m.initialImportCompletedAt === undefined ? m.createdAt : m.initialImportCompletedAt;
    if (typeof at === "string" && isLater(at, latest)) latest = at;
  }
  return latest;
}

/** `a` is an instant after `b`; nothing is after an instant that cannot be read, and anything read is after none. */
function isLater(a: string | null, b: string | null): boolean {
  const at = a === null ? Number.NaN : Date.parse(a);
  if (Number.isNaN(at)) return false;
  const than = b === null ? Number.NaN : Date.parse(b);
  return Number.isNaN(than) || at > than;
}

export interface SeedOffer {
  /** The review takes the stage now. */
  owed: boolean;
  /** Opened from Settings rather than offered — the review then says when nobody is waiting. */
  reopened: boolean;
  /**
   * Offered again after its answer, for sent mail that arrived since: the review shows only the people that mail
   * revealed. Never when opened from Settings, which shows everybody. Absent where an offer is made by hand: the
   * review is then about everybody.
   */
  fresh?: boolean;
  reopen: () => void;
  /** "Not now": kept for this account on this device; Settings still opens it. */
  later: () => void;
  /** The review found nobody to decide about: this tab only, the sent mail may still arrive. */
  nothingToDecide: () => void;
  /** Confirmed; the server's `seedConfirmedAt` carries it from the next read. */
  done: () => void;
}

/* The one door the "Not now" is read and written through: a read that storage refuses is "nothing kept". */
const kept = localStorageDoor("ui.flag");

/** What an earlier version kept for "Not now": no instant with it. */
const KEPT_BARE = "1";

/**
 * WHEN THE SENT-MAIL REVIEW TAKES THE STAGE. Offered once the server says it is owed
 * (`seedConfirmedAt` null, read — `known`), on an account with a mailbox to review (`hasMailbox`;
 * `null` is not known yet and is not owed), where the browser client that runs it exists, until it
 * is answered, put off, or found to have nobody in it. The stored "Not now" is read after mount
 * (hydration) and held as the KEY it was read under, so another account's answer never applies.
 * The key is the scope's the shell hands in (`scope`); with none, "Not now" holds for the mount and
 * nothing is stored.
 *
 * AND AGAIN AFTER ITS ANSWER, for sent mail that arrived since (`historyThrough` later than
 * `seedConfirmedAt`): a mailbox connected later, a Sent folder that finished importing after the person answered.
 * Then it asks only about the people that mail revealed (`fresh`). What is kept on the device is kept WITH the
 * instant it was said about: "Not now", and a second review that found nobody new, hold until a later import
 * finishes, so a mailbox added afterwards asks again and a reload does not read the sent mail again. A "Not now"
 * without an instant (an earlier version's, or one pressed before any import finished) takes the instant of the
 * imports this device sees finished.
 */
export function useSeedOffer(input: {
  demo: boolean;
  known: boolean;
  supported: boolean;
  /** The organizer accepts Sent correspondents as it imports their letters. */
  silentSent?: boolean;
  seedConfirmedAt: string | null;
  hasMailbox: boolean | null;
  /** {@link historyThroughOf} of the account's mailboxes; absent where the caller holds no mailbox facts. */
  historyThrough?: string | null;
  /** Whose "Not now" this is: the mount's storage scope, handed in and never looked up. */
  scope: StorageScope;
}): SeedOffer {
  const key = input.scope === null ? null : seedNotNowKey(input.scope);
  const through = input.historyThrough ?? null;
  const [held, setHeld] = useState<{ key: string; said: string } | null>(null);
  /* Put off in this mount: it does not come back while the mount lives, whatever arrives. */
  const preferences = useContext(ConsentContext)?.preferences;
  const shared = preferences?.values.seedReview;
  const [putOff, setPutOff] = useState<string | null>(null);
  /* Answered or found empty in this mount, with the sent mail as it stood: a later import asks again. */
  const [settled, setSettled] = useState<{ through: string | null } | null>(null);
  const [reopened, setReopened] = useState(false);
  useEffect(() => {
    if (key === null) return;
    /* A storage that refuses the read answers nothing kept: the offer stands, as it did before "Not now" was kept. */
    const said = kept.get(key);
    if (said === null || said === "") {
      setHeld(null);
      return;
    }
    if (said === KEPT_BARE && through !== null) kept.set(key, through);
    setHeld({ key, said: said === KEPT_BARE && through !== null ? through : said });
  }, [key, through]);
  /* One kept without an instant bars the offer whatever arrived; with one, until a later import finishes. */
  const notNow =
    putOff !== null ||
    (typeof shared === "string"
      ? !!shared && (shared === KEPT_BARE || !isLater(through, shared))
      : key !== null &&
        held !== null &&
        held.key === key &&
        (held.said === KEPT_BARE || !isLater(through, held.said)));
  const handedBack = settled !== null && !isLater(through, settled.through);
  const first = input.seedConfirmedAt === null;
  const again = !first && isLater(through, input.seedConfirmedAt);
  const owed =
    !input.demo &&
    input.known &&
    input.hasMailbox === true &&
    input.supported &&
    (reopened || (!input.silentSent && (first || again) && !handedBack && !notNow));

  const reopen = useCallback(() => setReopened(true), []);
  const keep = useCallback(() => {
    if (key === null) return;
    const said = through ?? KEPT_BARE;
    setHeld({ key, said });
    if (preferences) preferences.change({ member: "seedReview", mode: "edit", action: "set", value: said });
    else kept.set(key, said);
  }, [key, through, preferences]);
  const later = useCallback(() => {
    keep();
    setPutOff(through ?? KEPT_BARE);
    setReopened(false);
  }, [keep, through]);
  const settle = useCallback(() => {
    setSettled({ through });
    setReopened(false);
  }, [through]);
  /* Nobody new in sent mail that is all in: said once on this device. A first review with nobody in it keeps
     nothing, its sent mail may still be arriving. */
  const fresh = again && !reopened;
  const nothingToDecide = useCallback(() => {
    if (fresh) keep();
    settle();
  }, [fresh, keep, settle]);
  return { owed, reopened, fresh, reopen, later, nothingToDecide, done: settle };
}

/** The seed offer of this frame, provided once by whoever computes it. */
export const SeedOfferContext = createContext<SeedOffer | null>(null);

/** The frame's seed offer, or `null` where nobody provides one: the review is then not this stage's to draw. */
export function useSeedOfferHere(): SeedOffer | null {
  return useContext(SeedOfferContext);
}
