import type { EngineMessage, Folder } from "@ohmail/wire";
import { GATE_FOLDER as gate, isConsentingDestination } from "./destinations.js";
import { effectForDestination } from "./rule-order.js";
import { authScreens, isRelayShare } from "./sender-headers.js";

/** Resolved once per mailbox with the caller's clock. */
export interface ScreeningWindow {
  cutoff: number;
  baselined: boolean;
  allTime: boolean;
}

type ImportTimes = Readonly<Record<string, string | null | undefined>> | undefined;

export function isUnconfirmedHold(m: EngineMessage): boolean {
  return m.unconfirmedHold === true || m.senderCheck?.held === true;
}

function storeInstantOf(m: EngineMessage): number {
  const instant = m.sortAt ?? m.date;
  const time = instant ? Date.parse(instant) : 0;
  return Number.isFinite(time) ? time : 0;
}

export function isResurfaced(m: EngineMessage): boolean {
  return (m.triage?.state as string | undefined) === "resurfaced";
}

/**
 * A HELD CLAIM: a company claim, or a letter the gate holds for want of confirmation
 * (`held`) — the server's `heldForIdentitySql`, read off the wire's mark, never derived.
 */
export function isHeldClaim(m: EngineMessage): boolean {
  return m.senderCheck?.reason === "impersonation" || isUnconfirmedHold(m);
}

/**
 * IS THIS HELD CLAIM INSIDE THE CUTLINE — the server's `heldClaimInsideSql` over the wire: a fact the
 * store wrote at ingest by its record time (`arrivedAt`, `messages.created_at`) once the mailbox's first
 * import had finished, a backfilled fact never, a fact from an older build by its arrival key. A hold
 * for want of confirmation (`held`) is dated by its record time alone, a first import's included.
 */
export function claimInside(m: EngineMessage, cutoff: number, imports: ImportTimes): boolean {
  const recorded = m.arrivedAt == null ? Number.NaN : Date.parse(m.arrivedAt);
  if (isUnconfirmedHold(m)) return Number.isFinite(recorded) && recorded >= cutoff;
  const by = m.senderCheck?.by;
  if (by === "backfill") return false;
  if (by !== "ingest") return storeInstantOf(m) >= cutoff;
  if (!Number.isFinite(recorded) || recorded < cutoff) return false;
  return recordedAfterFirstImport(m, imports);
}

/** Recorded (`arrivedAt`, `messages.created_at`) after its mailbox's first import finished. */
function recordedAfterFirstImport(m: EngineMessage, imports: ImportTimes, requireKnown = false): boolean {
  // An own key only: the record is the shell's, and an inherited name is no mailbox.
  const done = imports !== undefined && Object.prototype.hasOwnProperty.call(imports, m.mailboxId)
    ? imports[m.mailboxId] : undefined;
  if (done === undefined) return !requireKnown;
  const recorded = m.arrivedAt == null ? Number.NaN : Date.parse(m.arrivedAt);
  const doneMs = done === null ? Number.NaN : Date.parse(done);
  return Number.isFinite(recorded) && Number.isFinite(doneMs) && recorded > doneMs;
}

// Without a provider arrival, the store clock dates only an unchecked share.
// A missing import boundary is insufficient evidence of a new letter.
function undatedShareInside(m: EngineMessage, cutoff: number, imports: ImportTimes, share?: boolean): boolean {
  if (m.sortAt != null || m.placeDecided || m.arrivedAt == null || share === false) return false;
  if (m.senderCheck === null || m.senderCheck?.by ||
      (m.senderCheck?.reason === "unverified" && !m.senderCheck.unchecked)) return false;
  return Date.parse(m.arrivedAt) >= cutoff && recordedAfterFirstImport(m, imports, true)
    && (share ?? isRelayShare(m.from.address, m.from.name, m.subject, m.snippet));
}

/** The queue orders by header date, falling back to the time the store recorded the letter. */
export function messageMs(m: EngineMessage): number | null {
  const header = m.date === null ? Number.NaN : new Date(m.date).getTime();
  if (Number.isFinite(header)) return header;
  const arrived = m.arrivedAt == null ? Number.NaN : new Date(m.arrivedAt).getTime();
  return Number.isFinite(arrived) ? arrived : null;
}

/** The same test for a sender's activity and for a notice that must qualify on its own. */
export function letterIsActive(
  m: EngineMessage, { cutoff, baselined, allTime }: ScreeningWindow, imports: ImportTimes,
  personSkip: boolean, hasDecision: (m: EngineMessage) => boolean,
): boolean {
  if (allTime) return true;
  // A held claim uses the gate's clock. A held arrival also counts after the first import.
  if (m.folder === gate) {
    if (undatedShareInside(m, cutoff, imports)) return true;
    if (isHeldClaim(m) && claimInside(m, cutoff, imports) && !personSkip) return true;
    if (m.sortAt != null && Date.parse(m.sortAt) >= cutoff
        && recordedAfterFirstImport(m, imports) && !hasDecision(m)) return true;
  }
  const ms = messageMs(m);
  const recent = ms !== null && ms >= cutoff;
  return recent || (m.unread && !baselined);
}

interface ScreenerFacts {
  letter: EngineMessage;
  window: ScreeningWindow;
  imports?: ImportTimes;
  rulesOnly?: boolean;
  own?: boolean;
  gone?: boolean;
  /** Activity and claims are account-wide. Held letters must also qualify individually. */
  active: boolean;
  relay?: boolean;
  share?: boolean;
  heldClaim?: boolean;
  standing?: Folder | null;
  placed?: Folder | null;
  personSkip?: boolean;
  review?: boolean;
  /** A covering store page can answer for contacts absent from the mirror. */
  notWaiting?: boolean;
  heldAhead?: boolean;
  /** The sender's own rule keeps this held letter at the gate: a page's silence about them does not let it in. */
  asked?: boolean;
  /**
   * A letter the mailbox keeps in the INBOX belongs to a conversation the person took part in: a letter
   * they wrote on it (Sent) names its sender and no rule decides the sender. It is never pulled to the
   * gate (owner, 21 Dec 2026). A held letter is the server's to release, never this copy's.
   */
  conversation?: boolean;
}

interface ScreenerDecision {
  place: Folder | null;
  reason: "own" | "resurfaced" | "filed" | "decided" | "removed" | "decided-relay" | "review" |
    "individual" | "retired-relay" | "rule" | "store" | "pending" | "active" | "dormant" | "conversation";
  /** Consent counts track sender standing, even when a store page settles presentation. */
  count?: "active" | "dormant" | undefined;
  retired?: boolean;
}

/**
 * Decide one organized letter. A null place means History. No folder is changed. An INBOX letter of a
 * conversation the person took part in that would be pulled to the gate stays in the Ohbox, uncounted;
 * one under review, a dormant one and anything a rule decides keep their answer.
 */
export function decideScreener(f: ScreenerFacts): ScreenerDecision {
  const decided = decideOne(f);
  return f.conversation === true && decided.place === gate && (decided.reason === "active" || decided.reason === "store")
    ? { place: "INBOX", reason: "conversation" } : decided;
}

function decideOne(f: ScreenerFacts): ScreenerDecision {
  const { letter: m, standing = null, placed = null, rulesOnly = false } = f;
  const held = m.folder === gate;
  if (f.own) return { place: held && !authScreens(m.authVerdict) ? "INBOX" : m.folder, reason: "own" };
  if (isResurfaced(m)) return { place: held ? "INBOX" : m.folder, reason: "resurfaced" };
  if (!held && m.folder !== "INBOX") return { place: m.folder, reason: "filed" };
  if (!held && m.placeDecided) return { place: m.folder, reason: "decided" };

  const denial = placed !== null && effectForDestination(placed) === "deny" ? placed : null;
  if (f.gone) {
    const admitted = !held && standing !== null && isConsentingDestination(standing);
    return { place: denial ?? (admitted ? "INBOX" : null), reason: "removed" };
  }
  // Reader sync, restore and Undo also stamp moves into the Screener.
  // Only a relay uses that stamp to retire a letter still at the gate.
  if (f.relay && m.placeDecided) return { place: null, reason: "decided-relay" };

  const count = rulesOnly ? undefined : "active";
  if (held && f.review) return { place: gate, reason: "review", count };
  if (held && ((isUnconfirmedHold(m) && claimInside(m, f.window.cutoff, f.imports) && (f.share || !f.personSkip))
      || undatedShareInside(m, f.window.cutoff, f.imports, f.share))) {
    return { place: gate, reason: "individual", count };
  }
  const ruled = placed !== null || standing !== null;
  // Every physical hold needs its own activity. A known sender's dormant
  // backlog stays filed and retired while its rule awaits application.
  if (!rulesOnly && (held || (f.relay && !ruled)) &&
      !letterIsActive(m, f.window, f.imports, !!f.personSkip, () => standing !== null)) {
    if (f.relay) return { place: null, reason: "retired-relay" };
    if (!ruled || (f.active && !denial)) {
      return { place: null, reason: "dormant", count: f.active ? undefined : "dormant" };
    }
  }

  // Admission changes standing, but only a denial projects a different folder.
  const active = rulesOnly || f.active;
  if (ruled) return {
    place: denial ?? m.folder, reason: "rule", retired: held && !active, count: f.heldClaim ? count : undefined,
  };
  if (active && f.notWaiting) {
    const keep = f.heldAhead || (held && (f.asked === true || authScreens(m.authVerdict)));
    return { place: keep ? gate : "INBOX", reason: "store", count };
  }
  if (rulesOnly) return { place: m.folder, reason: "pending" };
  return active ? { place: gate, reason: "active", count } : { place: null, reason: "dormant", count: "dormant" };
}

/**
 * A sender needs a live reason to wait and no standing answer, unless an individual
 * review or claim overrides that answer. The mirror already filtered for activity.
 * The store composes the same conditions before its cursor and limit.
 */
export function senderWaits<T>(
  facts: { other: T; undecided: T; review: T; activity?: { arrival: T; claim: T; active: T } },
  any: (...terms: T[]) => T, all: (...terms: T[]) => T,
): T {
  const { other, undecided, review, activity } = facts;
  if (!activity) return all(any(undecided, review), other);
  const { arrival, claim, active } = activity;
  return all(any(arrival, claim, active, review), any(undecided, review, claim), other);
}
