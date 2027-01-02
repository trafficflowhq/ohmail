/**
 * WHEN THE PHONE ASKS THE SENT-MAIL SEED — "you've written to these people; shall they get
 * through?" — the decisions, and the small per-account store they keep. No React Native.
 *
 * The web's `seed-offer.ts` on the phone's facts: owed while the account's consent answer says the
 * seed was never confirmed, on a mailbox this door organizes whose first import has finished, with
 * no profile-import question open. "Not now" is kept per account on this device; an answer, a
 * review with nobody to decide and a failed read settle it for this launch only. The review is
 * read once per launch, never per drain.
 *
 * AND AGAIN AFTER ITS ANSWER, for sent mail that arrived since: a mailbox connected later, a Sent
 * folder that finished importing after the person answered ({@link seedHistoryThrough} later than
 * the answer). Then the review is about the people that mail revealed and nobody else. What the
 * keystore keeps is kept WITH the import it was said about: "Not now", and a second review with
 * nobody new, hold until a later import finishes.
 */
import { secureOwnerSuffix, type SecureKV } from "./servers";
import { importFloorInWindow } from "./surface";

/** One person the account has written to — `GET /consent/seed`'s candidate. */
export interface SeedCandidate {
  address: string;
  name: string | null;
  messages: number;
  lastWrittenAt: string | null;
  alreadyDecided: boolean;
  /** Not asked about yet: only sent mail that arrived after the review's last answer names them. Absent: not said. */
  fresh?: boolean;
}

export type SeedExclusion = "robot-recipient" | "machine-sent" | "own-address";

/** The review list: shown before anything acts. */
export interface SeedReview {
  candidates: SeedCandidate[];
  excluded: Array<{ address: string; reason: SeedExclusion }>;
  scannedMessages: number;
  truncated: boolean;
  /** When the door read the list; the confirm hands it back. Absent from a door that does not say. */
  readAt?: string;
}

/** What the account's consent answer said about the seed. */
export type WorldSeed =
  | { known: false }
  /** The door carries no seed (an older server): nothing to offer, nothing waits on it. */
  | { known: true; carried: false }
  | { known: true; carried: true; confirmedAt: string | null };

/** The consent read's seed field as the world holds it. */
export function worldSeedOf(seed: { confirmedAt: string | null } | null): WorldSeed {
  return seed === null ? { known: true, carried: false } : { known: true, carried: true, confirmedAt: seed.confirmedAt };
}

/** The mailbox facts the decision reads (`PhoneMailbox`'s fields). */
export interface SeedMailbox {
  status: string | null;
  organizerRole: "organizer" | "reader" | null;
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  /** When the mailbox was connected: the first-import floor's clock. */
  createdAt?: string;
  /** `null`: nobody agreed to organize it; absent where the read carried no answer. */
  organizeConsentedAt?: string | null;
}

export interface SeedFacts {
  seed: WorldSeed;
  mailboxes: { known: boolean; rows: readonly SeedMailbox[] };
  /** A found-settings question is on screen: one card at a time. */
  profileQuestionOpen: boolean;
}

/** The mailboxes this door organizes — `organizerRole`, never `organizedByThisInstall`. */
export function organizedHere<R extends SeedMailbox>(rows: readonly R[]): R[] {
  return rows.filter((r) => r.status !== "disabled" && r.organizerRole === "organizer");
}

/**
 * An EMPTY waiting shelf while an organized mailbox's first import runs, by the web's bounded floor
 * (`importFloorInWindow`): the gate has judged nobody yet. A shelf with rows counts them, as the
 * badges do; an unwritten stamp a day old withholds nothing. On the standalone door the engine's
 * own word (`standaloneHere`) says it too: the mailbox read may predate this phone's start, and its
 * claim comes after the first pass. A mailbox nobody agreed to organize keeps its own empty state.
 */
export function firstPassWithholds(
  waiting: number, mailboxes: { known: boolean; rows: readonly SeedMailbox[] }, now: number,
  door: { organizing: boolean | null; firstSync: string | null } | null = null,
): boolean {
  if (waiting !== 0) return false;
  if (door !== null && door.firstSync === "pending") {
    // A fresh mailbox's claim is written after its first pass: not organizing yet is no reason to say nobody waits.
    if (door.organizing === true) return true;
    if (door.organizing === false && !neverAgreed(mailboxes)) return true;
  }
  return mailboxes.known && organizedHere(mailboxes.rows).some((r) => importFloorInWindow(r, now));
}

/** Every live mailbox read says nobody agreed to organize it. */
function neverAgreed(mailboxes: { known: boolean; rows: readonly SeedMailbox[] }): boolean {
  const live = mailboxes.rows.filter((r) => r.status !== "disabled");
  return mailboxes.known && live.length > 0 && live.every((r) => r.organizeConsentedAt === null);
}

/** Whether Settings offers the review again: the door carries the seed and organizes a mailbox. */
export function seedReopenable(facts: Pick<SeedFacts, "seed" | "mailboxes">): boolean {
  return facts.seed.known && facts.seed.carried && facts.mailboxes.known && organizedHere(facts.mailboxes.rows).length > 0;
}

/** `a` is an instant after `b`; nothing is after an instant that cannot be read, and anything read is after none. */
function isLater(a: string | null, b: string | null): boolean {
  const at = a === null ? Number.NaN : Date.parse(a);
  if (Number.isNaN(at)) return false;
  const than = b === null ? Number.NaN : Date.parse(b);
  return Number.isNaN(than) || at > than;
}

/**
 * WHEN THIS DOOR'S SENT MAIL WAS LAST COMPLETE: the latest finished first import of a mailbox it
 * organizes (the connect where the read does not say when), `null` while none has finished.
 */
export function seedHistoryThrough(rows: readonly SeedMailbox[]): string | null {
  let latest: string | null = null;
  for (const r of organizedHere(rows)) {
    const at = r.initialImportCompletedAt === undefined ? r.createdAt : r.initialImportCompletedAt;
    if (typeof at === "string" && isLater(at, latest)) latest = at;
  }
  return latest;
}

/** The review was answered, and sent mail arrived since: it is asked again, about the new people only. */
function seedAgain(facts: Pick<SeedFacts, "seed" | "mailboxes">): boolean {
  const { seed, mailboxes } = facts;
  return seed.known && seed.carried && seed.confirmedAt !== null && mailboxes.known
    && isLater(seedHistoryThrough(mailboxes.rows), seed.confirmedAt);
}

/** What the facts alone say: `owed` asks, `waiting` cannot tell yet, `none` has nothing to ask. */
export function seedStage(facts: SeedFacts): "owed" | "waiting" | "none" {
  const { seed, mailboxes } = facts;
  if (!seed.known) return "waiting";
  if (!seed.carried) return "none";
  if (seed.confirmedAt !== null && !seedAgain(facts)) return "none";
  if (!mailboxes.known) return "waiting";
  const here = organizedHere(mailboxes.rows);
  if (here.length === 0) return "none";
  if (here.some((r) => r.initialImportCompletedAt === null)) return "waiting";
  return facts.profileQuestionOpen ? "waiting" : "owed";
}

export type SeedOffer =
  | { kind: "waiting" }
  /** `fresh`: asked again after its answer, so `review` holds only the people not asked about yet. */
  | { kind: "offer"; review: SeedReview; undecided: number; fresh: boolean }
  | { kind: "settled" };

interface OwnerState {
  /** `null` until the keystore answered. */
  notNow: boolean | null;
  /** The import the kept answer was said about; `null` for one kept without it, which holds whatever arrives. */
  keptThrough: string | null;
  /** {@link seedHistoryThrough} of the facts this owner was last advanced on. */
  through: string | null;
  /** The held review is the one asked again: the new people only. */
  fresh: boolean;
  /** This launch's own answer — kept in memory only. */
  launch: "answered" | "handedBack" | "unreadable" | null;
  review: SeedReview | null;
  work: Promise<void> | null;
}

const owners = new Map<string, OwnerState>();
const listeners = new Set<() => void>();
let kv: SecureKV | null = null;
let version = 0;

const notify = (): void => {
  version += 1;
  for (const l of [...listeners]) l();
};

function stateOf(owner: string): OwnerState {
  let st = owners.get(owner);
  if (st === undefined) {
    st = { notNow: null, keptThrough: null, through: null, fresh: false, launch: null, review: null, work: null };
    owners.set(owner, st);
  }
  return st;
}

/** The keystore "Not now" is kept in. Unbound, it holds for this launch only. */
export function bindSeedOfferKV(store: SecureKV): void {
  kv = store;
}

/** `boot.ts#dbFileName`'s injective `_hex_` encoding, so two owners never share a key. */
export function seedNotNowKey(owner: string): string {
  return `ohmail.seed.notNow.${secureOwnerSuffix(owner)}`;
}

export function subscribeSeedOffer(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function seedOfferVersion(): number {
  return version;
}

const undecidedOf = (r: SeedReview): number => r.candidates.filter((c) => !c.alreadyDecided).length;

/** What an earlier version kept for "Not now": no import with it. */
const KEPT_BARE = "1";

/** The kept answer bars the offer: until a later import finishes, or whatever arrives where it names none. */
function barred(st: OwnerState, through: string | null): boolean {
  return st.notNow === true && (st.keptThrough === null || !isLater(through, st.keptThrough));
}

/** The review narrowed to the people not asked about yet; what the filter left out was said the first time. */
function freshOf(review: SeedReview): SeedReview {
  return { ...review, candidates: review.candidates.filter((c) => c.fresh === true && !c.alreadyDecided), excluded: [] };
}

/** Keep the answer for this account with the import it was said about. */
function keep(owner: string, st: OwnerState): Promise<void> {
  st.notNow = true;
  st.keptThrough = st.through;
  const store = kv;
  return store === null
    ? Promise.resolve()
    : store.set(seedNotNowKey(owner), st.through ?? KEPT_BARE).catch(() => undefined);
}

/** The offer for this owner on these facts — a read of the store, no work started. */
export function seedOfferOf(owner: string, facts: SeedFacts): SeedOffer {
  const stage = seedStage(facts);
  if (stage === "none") return { kind: "settled" };
  const st = owners.get(owner);
  if (st !== undefined && (st.launch !== null || barred(st, seedHistoryThrough(facts.mailboxes.rows)))) {
    return { kind: "settled" };
  }
  if (stage === "waiting" || st === undefined || st.notNow === null || st.review === null) return { kind: "waiting" };
  return { kind: "offer", review: st.review, undecided: undecidedOf(st.review), fresh: st.fresh };
}

/**
 * DO WHAT THE OFFER STILL NEEDS — read "Not now", then the review, once. Resolves when that work
 * is done (tests await it); a second call while it runs joins it.
 */
export function advanceSeedOffer(
  owner: string, facts: SeedFacts, read: () => Promise<SeedReview | null>,
): Promise<void> {
  if (seedStage(facts) !== "owed") return Promise.resolve();
  const st = stateOf(owner);
  const through = seedHistoryThrough(facts.mailboxes.rows);
  const again = seedAgain(facts);
  st.through = through;
  if (st.launch !== null || barred(st, through) || st.review !== null) return Promise.resolve();
  if (st.work !== null) return st.work;
  const work = (async () => {
    if (st.notNow === null) {
      const store = kv;
      const raw = store === null ? null : await store.get(seedNotNowKey(owner)).catch(() => null);
      /* A press made while the keystore was being read is newer than the row. */
      if (st.notNow === null) {
        st.notNow = raw !== null && raw !== "";
        st.keptThrough = raw === null || raw === "" || raw === KEPT_BARE ? null : raw;
        /* One kept without an import takes the imports this phone sees finished: a later mailbox asks again. */
        if (raw === KEPT_BARE && through !== null) void keep(owner, st);
      }
      notify();
      if (barred(st, through)) return;
    }
    const answer = await read().catch(() => null);
    if (st.launch !== null || barred(st, through)) return;
    const review = answer === null || !again ? answer : freshOf(answer);
    if (review === null) st.launch = "unreadable";
    else if (undecidedOf(review) === 0) {
      st.launch = "handedBack";
      /* Nobody new in sent mail that is all in: said once on this phone, not read again at every launch. */
      if (again) void keep(owner, st);
    } else {
      st.review = review;
      st.fresh = again;
    }
    notify();
  })();
  st.work = work;
  void work.finally(() => { if (st.work === work) st.work = null; });
  return work;
}

/** The review this launch read for the offer, if any — the route reuses it rather than re-reading. */
export function seedReviewHeld(owner: string): SeedReview | null {
  return owners.get(owner)?.review ?? null;
}

/** The held review is the one asked again after its answer: the people not asked about yet. */
export function seedReviewFresh(owner: string): boolean {
  const st = owners.get(owner);
  return st !== undefined && st.review !== null && st.fresh;
}

/**
 * "Not now": kept for this account on this device, with the import it was said about, so a mailbox
 * imported later asks again. Writes nothing to the account.
 */
export function seedLater(owner: string): Promise<void> {
  const st = stateOf(owner);
  const kept = keep(owner, st);
  notify();
  return kept;
}

/** The confirm landed: a stale consent read cannot bring the offer back this launch. */
export function seedAnswered(owner: string): void {
  stateOf(owner).launch = "answered";
  notify();
}

/** The review found nobody to decide about: this launch only, the sent mail may still arrive. */
export function seedHandBack(owner: string): void {
  const st = stateOf(owner);
  if (st.launch === null) st.launch = "handedBack";
  notify();
}

/**
 * THE OHBOX'S "SCREEN N" WAITS FOR THE SEED. Pressed first, it would hold the very people the
 * seed is about to let through, costing two server moves per letter.
 */
export function unscreenedOffered<U>(offer: SeedOffer, unscreened: U | null): U | null {
  return offer.kind === "settled" ? unscreened : null;
}

let profileOpen = false;

/** The found-settings card says whether its question is on screen; the offer waits behind it. */
export function publishProfileQuestion(open: boolean): void {
  if (profileOpen === open) return;
  profileOpen = open;
  notify();
}

export function profileQuestionOpenNow(): boolean {
  return profileOpen;
}

/** A relaunch, for the suite: this launch's answers go, the keystore stays where it is. */
export function relaunchSeedOfferForTests(): void {
  owners.clear();
  kv = null;
  profileOpen = false;
  notify();
}
