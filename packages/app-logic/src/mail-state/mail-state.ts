/**
 * What is happening to my mail — one derivation for every surface (the old
 * "Waiting for first sync" stayed up half an hour while mail arrived).
 * `lastSyncAt` cannot be a progress signal: SHARED (one UPDATE stamps every
 * mailbox a cycle served) and EARLY (stamped per cycle whatever the
 * backlog) — the ladder reads it exactly once, as `=== null`. The Ohbox's
 * "Checked" line (`lastCheckedAt`) reads it as a time, which is safe: it
 * claims a check, never progress. The growing state keys on
 * the MIRROR GROWING; the one sound server stamp, `initial_import_completed_at`, is read as a bounded floor
 * ({@link importFloorSpeaks}). Pure, run once per shell: three surfaces
 * render its answer, none decides; the growth sampler is stateful.
 */

/* ══════════════════════════════════════════════════════════════════════════════════════════
   WHAT THE CLIENT CAN ACTUALLY OBSERVE
   ══════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * The ways our own infrastructure declines to serve a mailbox (mail 0029).
 * A closed set with a CHECK behind it, owned server-side as
 * `MAILBOX_SYNC_BLOCK_REASONS`; re-declared here because this module ships
 * in the Desktop app, which is built without the server packages.
 * `test/mail-state.test.ts` asserts, from `@trafficflow/db`, that the two
 * arrays are the same and that `en.json` carries a sentence for every
 * member — drift is a red test. At runtime an unrecognised reason still
 * produces `blocked` with generic copy: a server that grows a fourth reason must not be answered with silence.
 */
/* The ONE mailbox-address grouping rule, shared with the Mailboxes pane, and the ONE reading of
   why a reader's press has nowhere to go, shared with the server's refusal. Each import is the
   alternative to a second copy of a rule that must never diverge — see `address-key.ts`. */
import type { FilingRefusalReason } from "@ohmail/wire";
import { addressKey } from "./address-key.js";
import { isSignInError, MIRROR_STORE_REFUSED_DETAIL, mailboxErrorKey } from "./mailbox-error-key.js";
import {
  FILING_REFUSAL_REASONS, IMPORT_FLOOR_MAX_MS, filingRefusalReason, importFloorInWindow, mailboxCheckedAt, workerImportOpen,
} from "@ohmail/client-engine";
import { liftedAt, refusalIsStale } from "../session/access-window.js";
import type { StorageScope } from "../storage/scope.js";
import {
  holderIsLive, holderStopped, nothingOrganizesWhy, notOrganizingYet, organizerSituation, rosterRefusalReason,
  standingOf, type NothingOrganizesWhy, type RequestRefusalReason,
} from "@trafficflow/core/reader-refusal";

export const SYNC_BLOCK_REASONS = [
  "lease_unreadable",
  "awaiting_credentials",
  "at_capacity",
  "read_limited",
  "clock_off",
  "account_closed",
  "provider_unavailable",
  "meta_folder_full",
  "meta_undeletable",
  "organizer_folders_unavailable",
  "mailbox_full",
] as const;
export type SyncBlockReason = (typeof SYNC_BLOCK_REASONS)[number];

export function isSyncBlockReason(v: unknown): v is SyncBlockReason {
  return typeof v === "string" && (SYNC_BLOCK_REASONS as readonly string[]).includes(v);
}

/**
 * The organizer lease's verdict, as copy tokens. `mailboxes.disabled_reason`
 * (`MAILBOX_DISABLED_REASONS`, its own CHECK, server-owned) says why a mailbox is `disabled`
 * when the LEASE decided it. These values are NOT the wire's values, deliberately: the wire
 * tokens carry a colon (`organized_elsewhere:local`) and {@link MailState.reason} is copy —
 * `SyncBar` interpolates it into an i18n key — so mapping here keeps a server-owned string out
 * of the message namespace. {@link standDownToken} is the only place the vocabularies meet;
 * `test/mailbox-stand-down.test.tsx` reconciles the table with the source.
 */
export const STAND_DOWN_REASONS = [
  "organized_elsewhere_cloud",
  "organized_elsewhere_local",
  "organized_elsewhere_mobile",
  "organized_elsewhere_unknown",
] as const;
export type StandDownReason = (typeof STAND_DOWN_REASONS)[number];

/**
 * A `disabled_reason` off the wire, as the copy token for it. `null` in,
 * `null` out — the ordinary disconnect, which must stay distinguishable or
 * a mailbox the user removed on purpose is told another install claimed
 * it. Anything else in, `organized_elsewhere_unknown` out: the server
 * narrows unrecognised members to `:unknown` already, but during a deploy
 * this is the line that matters — answering an unknown member with `null`
 * would file a newer worker's stand-down as "the user disconnected this".
 * This function never returns `null` for a non-null input.
 */
export function standDownToken(wire: string | null): StandDownReason | null {
  if (wire === null) return null;
  if (wire === "organized_elsewhere:cloud") return "organized_elsewhere_cloud";
  if (wire === "organized_elsewhere:local") return "organized_elsewhere_local";
  if (wire === "organized_elsewhere:mobile") return "organized_elsewhere_mobile";
  return "organized_elsewhere_unknown";
}

/**
 * Is this install stood down from organizing this mailbox — and in whose favour? Not `status === 'disabled'`: since mail
 * 0083 a demoted install is `connected` with `organizer_role = 'reader'` and no reason, so that predicate matched
 * nothing this build writes. The rule mirrors the server's `standDownMemory`: a reader is also the pre-consent state, so
 * the test is a named holder OR a consent stamp — a reader with neither is a mailbox nobody has agreed to organize yet.
 * `status === 'disabled'` is asked first (a tombstone keeps its role). The sync rail must NOT call this (ruled
 * 2026-09-02): a reader's mirror is working, and `blocked` there would be false — the fact belongs to the mailbox pane's
 * row. `released` is a derived fourth answer, not a wire member: adding it to {@link STAND_DOWN_REASONS} would break the
 * reconciliation for a token the server cannot send.
 */
export type ReaderStandDown = StandDownReason | "released" | "parked";

/**
 * THE WALL PAUSED THIS MAILBOX (mail 0135): the closed account's park released it and the account
 * reading open resumes it, so no sentence may say a person stopped it or that its holder did.
 * Absent is a host too old to send the marker, which keeps the sentence it always said.
 */
export function parkedByWall(m: { organizerParkedAt?: string | null }): boolean {
  return m.organizerParkedAt !== null && m.organizerParkedAt !== undefined;
}

/**
 * A REMOVED MAILBOX — the tombstone a removal leaves, which `GET /mailboxes` still lists as a
 * `disabled` row (the hosted door keeps its copy; the desktop's local door wipes it). Nothing a
 * person can act on stays on screen for it: its settings card and its Settings block go. A
 * stand-down an OLDER engine reports the same way, with a reason ({@link MailboxFacts.legacyStandDown}),
 * is not a removal. The one spelling; `DesktopMailboxes.tsx` and `ProfileImportCard.tsx` read it.
 */
export function isRemovedMailbox(m: { status?: string; legacyStandDown?: boolean }): boolean {
  return m.status === "disabled" && m.legacyStandDown !== true;
}

type Removable = { status?: string; legacyStandDown?: boolean };
const liveSeen = new WeakMap<readonly Removable[], readonly Removable[]>();

/**
 * THE MAILBOXES A SURFACE MAY OFFER OR COUNT: the roster without its removed copies
 * ({@link isRemovedMailbox}). Every remove and reconnect of one address adds a tombstone, so a chooser
 * over the raw roster drew one button per removal. The same array for the same roster, so memos keep.
 */
export function liveMailboxes<T extends Removable>(rows: readonly T[] | null): readonly T[] | null {
  if (rows === null) return null;
  const seen = liveSeen.get(rows);
  if (seen !== undefined) return seen as readonly T[];
  const live = rows.some(isRemovedMailbox) ? rows.filter((m) => !isRemovedMailbox(m)) : rows;
  liveSeen.set(rows, live);
  return live;
}

export function readerStandDown(m: {
  status?: string;
  disabledReason?: string | null;
  organizerRole?: "organizer" | "reader";
  organizedBy?: { kind: string | null; name: string | null; since: string | null } | null;
  organizeConsentedAt?: string | null;
  /**
   * THE RELEASE MARKER — the only column that separates "this account let the mailbox go" from
   * "the install that held it vanished". Optional like every other member: a host that predates it
   * sends no marker, and absent reads as NOT RELEASED, which keeps the stand-down sentence.
   */
  organizerReleasedAt?: string | null;
  /** The wall's own release (mail 0135) — {@link parkedByWall}. */
  organizerParkedAt?: string | null;
}): ReaderStandDown | null {
  // THE LEGACY WIRE FIRST, unchanged: `disabled` with a reason is what an engine older than the
  // role column reports, and it is still the only thing those rows can say.
  if (m.status === "disabled") return standDownToken(m.disabledReason ?? null);
  /* THE ROW'S OWN MEMORY, from the one derivation (`organizerSituation`). Asked as a row the door
     has looked at: a stand-down is what the row records, not whether this door has peeked since. */
  const s = standingOf(organizerSituation({
    organizerRole: m.organizerRole, organizedBy: m.organizedBy, organizeConsentedAt: m.organizeConsentedAt,
    organizerReleasedAt: m.organizerReleasedAt, organizerParkedAt: m.organizerParkedAt, organizerChecked: true,
  }));
  if (s.kind === "parked") return "parked";
  const holder = s.kind === "organized_elsewhere" ? s.by : s.kind === "nothing_organizes" ? s.lapsed : null;
  if (holder !== null) {
    return standDownToken(holder.kind ? `organized_elsewhere:${holder.kind}` : "organized_elsewhere:unknown");
  }
  if (s.kind !== "nothing_organizes" || s.why === "never_agreed") return null;
  /* No holder, consented: the release marker names the person's own stop; without it a stand-down
     whose winner vanished decayed into this shape, and the stand-down sentence is the cheaper error. */
  return s.why === "handed_back" ? "released" : "organized_elsewhere_unknown";
}

/**
 * A READER ROW WHOSE HOLDER IS NOT LIVE — none named, or its lease lapsed — by the refusal's own
 * decider, so the Mailboxes row says nothing organizes the mailbox where a press would be told the
 * same. A legacy `disabled` row carries no holder facts and keeps its stored reason.
 */
export function readerHolderLapsed(m: {
  status?: string;
  organizerRole?: "organizer" | "reader";
  organizedBy?: { kind: string | null; name: string | null } | null;
  organizerState?: "held" | "stopped" | null;
}): boolean {
  return m.status !== "disabled" && m.organizerRole === "reader"
    && !holderIsLive({ by: m.organizedBy, state: m.organizerState });
}

/**
 * This install's own claim is still on the mailbox while this install is not organizing it. A real state: an install
 * that stood down without its claim being removed leaves a record every OTHER install reads as "somebody holds this",
 * so they stand down too — and this one reads their absence the same way. Nothing organizes the mailbox, each side's
 * row says the other does; a claim seen this way had been sitting for three days. "Ours" is an identity `kind` cannot
 * answer: this asked `organizedBy.kind === "cloud"`, but the hosted organizer's id is SCOPED BY ENVIRONMENT (a
 * staging deployment pointed at a production mailbox is a different organizer) and the claim removal matches on that
 * id — so `cloud` is also what a SECOND Cloud deployment is, and the predicate answered "ours" over a claim this
 * install could not remove.
 */

/**
 * A mailbox has one organizer AT A TIME; another Cloud install is foreign, exactly like a foreign desktop. So the
 * server compares the ids and sends the answer, and this reads it — the id itself is not on the wire (an internal
 * deployment name with no use on a screen), and re-deriving the comparison here would be the same rule in two
 * vocabularies, which is what went wrong the first time. The verb this unlocks is the ordinary release — the only
 * thing that takes a claim off a mailbox is the process holding it — so only REACHABILITY moves: the release is
 * reachable whenever this install's claim is on the mailbox, whatever the local stand-down state says, because that
 * state is exactly what is wrong here. Consent is asked for {@link readerStandDown}'s reason: a reader that never
 * agreed to be organized is a fresh mailbox, whose next screen is the consent statement and not a release.
 */
export function claimLeftBehind(m: {
  status?: string;
  organizerRole?: "organizer" | "reader";
  organizeConsentedAt?: string | null;
  /** The server's own comparison — see the header. Absent reads as NOT ours, the safe direction. */
  organizedByThisInstall?: boolean;
}): boolean {
  if (m.status !== "connected") return false;
  if (m.organizerRole !== "reader") return false;
  if (m.organizeConsentedAt === null || m.organizeConsentedAt === undefined) return false;
  return m.organizedByThisInstall === true;
}

/**
 * The mailboxes `notOrganizingYet` (core's `reader-refusal`) names, and whether they are every live one — `null` when
 * none. The Screener and the Ohbox read it so neither claims screening over a mailbox nothing organizes.
 */
export interface NotOrganizingYet {
  /** `why` absent is never agreed, the only reason {@link notOrganizingYetOf} names. */
  mailboxes: { id: string; address: string; why?: NothingOrganizesWhy; event?: number }[];
  every: boolean;
}

type NotOrganizingRow = Parameters<typeof notOrganizingYet>[0] & { id: string; address: string };
/* One answer per polled roster, so the shell can ask in its render and the views see a stable object. */
const notOrganizingSeen = new WeakMap<readonly NotOrganizingRow[], NotOrganizingYet | null>();

export function notOrganizingYetOf(facts: readonly NotOrganizingRow[] | null): NotOrganizingYet | null {
  if (facts === null) return null;
  const seen = notOrganizingSeen.get(facts);
  if (seen !== undefined) return seen;
  const live = facts.filter((m) => m.status !== "disabled");
  const not = live.filter(notOrganizingYet);
  const out = not.length === 0
    ? null
    : { mailboxes: not.map((m) => ({ id: m.id, address: m.address })), every: not.length === live.length };
  notOrganizingSeen.set(facts, out);
  return out;
}

/** The reason every named mailbox shares (absent is never agreed), or `stopped`, the general one, for a mix. */
export function sharedNotOrganizedWhy(n: NotOrganizingYet): NothingOrganizesWhy {
  const whys = new Set(n.mailboxes.map((m) => m.why ?? "never_agreed"));
  return whys.size === 1 ? [...whys][0]! : "stopped";
}

type NothingOrganizesRow = Parameters<typeof nothingOrganizesWhy>[0] & {
  id: string;
  address: string;
  organizerEventAt?: string | null;
};
const nothingOrganizesSeen = new WeakMap<readonly NothingOrganizesRow[], NotOrganizingYet | null>();

/**
 * EVERY MAILBOX NOTHING ORGANIZES, and why — never agreed, handed back, or its holder stopped — for
 * the Screener and the Ohbox, which may not say "all clear" over any of them (`gateKept`).
 */
export function nothingOrganizesOf(facts: readonly NothingOrganizesRow[] | null): NotOrganizingYet | null {
  if (facts === null) return null;
  const seen = nothingOrganizesSeen.get(facts);
  if (seen !== undefined) return seen;
  const live = facts.filter((m) => m.status !== "disabled");
  const not = live.flatMap((m) => {
    const why = nothingOrganizesWhy(m);
    const event = m.organizerEventAt ? Date.parse(m.organizerEventAt) : NaN;
    return why === null
      ? []
      : [{ id: m.id, address: m.address, why, ...(Number.isFinite(event) ? { event } : {}) }];
  });
  const out = not.length === 0 ? null : { mailboxes: not, every: not.length === live.length };
  nothingOrganizesSeen.set(facts, out);
  return out;
}

/* ── WHO FILES A MAILBOX THIS INSTALL ORGANIZES ─────────────────────────────────────────────
   The organizer block renders only where the ROLE says this install files the mailbox (the
   promotion clears every holder column), so what is left to say is which install this is, and
   the door answers that. The browser said "This computer files this mailbox" about a mailbox
   ohmail Cloud files, which reads as closing the laptop stopping it. One table, both panes. */

/** Who files a mailbox this install organizes: a desktop, ohmail Cloud, or a self-hosted server. */
export type FilerSelf = "computer" | "cloud" | "server";

/** A browser build is ohmail Cloud or the self-hosted server it is served by, never a computer. */
export type WebFiler = Exclude<FilerSelf, "computer">;

/* The rows below `siblingLapse` are the web pane's own: the heading, the claim left behind and the
   takeover. A self-hosted server said "Cloud" in every one of them, and a desktop headed a
   self-hosted door "Cloud mailboxes". */
const FILER_KEYS = {
  organizing: {
    computer: "stateOrganizingHere", cloud: "stateOrganizingCloud", server: "stateOrganizingServer",
  },
  stopWhat: {
    computer: "stopOrganizingWhat", cloud: "stopOrganizingWhatCloud", server: "stopOrganizingWhatServer",
  },
  stopQueued: {
    computer: "stopOrganizingQueued", cloud: "stopOrganizingQueuedCloud", server: "stopOrganizingQueuedServer",
  },
  stopNot: {
    computer: "stopOrganizingNot", cloud: "stopOrganizingNotCloud", server: "stopOrganizingNotServer",
  },
  siblingLapse: {
    computer: "stopOrganizingSiblingLapse",
    cloud: "stopOrganizingSiblingLapseCloud",
    server: "stopOrganizingSiblingLapseServer",
  },
  heading: { computer: "desktopModeLocal", cloud: "modeCloud", server: "modeSelfhost" },
  claimLeftBehind: { cloud: "stateClaimLeftBehind", server: "stateClaimLeftBehindServer" },
  releaseClaimWhat: { cloud: "releaseClaimWhat", server: "releaseClaimWhatServer" },
  claimedElsewhere: { cloud: "standDown_organized_elsewhere_cloud", server: "standDownClaimedByServer" },
  takeoverHow: { cloud: "standDownHow", server: "standDownHowServer" },
  takeoverHowLapsed: { cloud: "standDownHowLapsed", server: "standDownHowLapsedServer" },
  takeoverCheck: { cloud: "organizerCheck", server: "organizerCheckServer" },
  takeoverEffect: { cloud: "organizerEffect", server: "organizerEffectServer" },
  takeoverEffectLapsed: { cloud: "organizerEffectLapsed", server: "organizerEffectLapsedServer" },
  takeoverQueued: { cloud: "organizerQueued", server: "organizerQueuedServer" },
  takeoverAlready: { cloud: "organizerAlready", server: "organizerAlreadyServer" },
  /* The service is not fetching this mailbox's new mail: it is named, never this computer. */
  notChecked: { cloud: "notCheckedNoteCloud", server: "notCheckedNoteServer" },
} as const satisfies Record<string, Partial<Record<FilerSelf, string>>>;

/** One sentence about the install that files the mailbox. */
export type FilerSentence = keyof typeof FILER_KEYS;

/** The installs {@link FilerSentence} is written for — a web-only row has no `computer`. */
export type FilerOf<S extends FilerSentence> = keyof (typeof FILER_KEYS)[S] & FilerSelf;

/** The whole table, read by the self-host census. */
export const FILER_TABLE: Readonly<Record<FilerSentence, Partial<Record<FilerSelf, string>>>> = FILER_KEYS;

/** The `mailboxes` key for {@link FilerSentence} said about {@link FilerSelf}. */
export function filerKey<S extends FilerSentence>(sentence: S, self: FilerOf<S>): string {
  return (FILER_KEYS[sentence] as Partial<Record<FilerSelf, string>>)[self]!;
}

/** A paired desktop's organizer and door are the other computer, named as that pane names it. */
export const FILER_HOST_KEYS = {
  siblingLapse: "stopOrganizingSiblingLapseHost",
  heading: "modeHost",
} as const;

/** Every key this table can answer — the catalogue census reads it. */
export const FILER_KEY_SET: readonly string[] = [
  ...Object.values(FILER_TABLE).flatMap((row) => Object.values(row)),
  ...Object.values(FILER_HOST_KEYS),
];

/**
 * The refused stop and the heading are the organizer sentences a hosted or paired desktop pane
 * can carry, so they alone take the other computer as their subject.
 */
export function filerSentence(
  sentence: keyof typeof FILER_HOST_KEYS,
  self: FilerSelf | { host: string },
): { key: string; params: Record<string, string> } {
  if (typeof self === "object") return { key: FILER_HOST_KEYS[sentence], params: { name: self.host } };
  return { key: filerKey(sentence, self), params: {} };
}

/** The web row's stand-down sentence: a server holder is named by the table, the rest by reason. */
export function standDownKey(reason: StandDownReason, self: WebFiler): string {
  return reason === "organized_elsewhere_cloud" ? filerKey("claimedElsewhere", self) : `standDown_${reason}`;
}

/**
 * A desktop files as this computer on its own door. A hosted door's organizer is the server it
 * reads: the self-hosted one when the engine says `selfhost`, otherwise the managed service — the
 * reading the pane's own heading already takes for every hosted door.
 */
export function desktopFiler(door: string | null | undefined, flavor?: string | null): FilerSelf {
  if (door !== "cloud") return "computer";
  return flavor === "selfhost" ? "server" : "cloud";
}

/**
/**
 * ONE ROW, AS BOTH DERIVATIONS BELOW NEED TO SEE IT.
 *
 * Structural rather than `MailboxFacts`, on this file's standing rule: a derivation may consult
 * exactly the fields it names, so what a sentence is entitled to assert is readable from the
 * signature. Every member is optional because every one of them is a column some deployment
 * predates, and absent has an answer in each case that is stated where it is read.
 */
type OrganizerRow = Parameters<typeof readerStandDown>[0] & {
  id?: string;
  address?: string;
  organizedBy?: { kind: string | null; name: string | null; since: string | null } | null;
  organizerState?: "held" | "stopped" | null;
  organizerAcceptsRequests?: boolean;
  authKind?: string;
  organizerEventAt?: string | null;
  organizerEventSeenAt?: string | null;
  takeoverAuthorizedAt?: string | null;
  gapLetters?: number | null;
  gapStrangers?: number | null;
};

/**
 * What the Screener can do on this install — three answers, and they are not two. `organizer`: this install organizes
 * at least one live mailbox; every verb works as it always has. `pending`: every live mailbox belongs to somebody
 * else AND that somebody can take a decision made here and apply it on their next pass — the bar stays, a press is
 * real, it just does not land immediately, and the pane says who lands it. `blocked`: every live mailbox belongs to
 * somebody else and no decision has anywhere to go — the bar is WITHHELD and the pane names the way out. The third
 * state is not a disabled second, because a control wired to a refusal is worse than an absent one, with a receipt: a
 * released build drew the full bar on a mailbox it did not organize — the press said "filed", the sender left the
 * list, and forty-five seconds later was back marked "Not saved" with no sentence why.
 */

/**
 * The refusal has to be visible BEFORE the press.
 */

/**
 * The whole roster rather than one mailbox, because the Screener's queue does not say which mailbox each sender
 * belongs to. Account-scoped configuration is permitted where the account holds at least one organized mailbox, and a
 * Screener decision writes a rule, so it is inside that set — also the SAFE direction: with an organizer present
 * nothing is refused, so a decision that could have succeeded never is. The aggregation FLIPS for `pending`: every
 * live reader must accept decisions before the bar is offered, because one that does not is a sender whose press
 * would be refused. Permissive where refusing costs a decision that works; conservative where offering costs one that
 * does not. And `live` first, not cosmetic: a `disabled` row is a tombstone that KEEPS its role ({@link
 * readerStandDown}), and a mailbox removed last week must not decide whether the Screener works today.
 */

/**
 * An empty roster answers `organizer`: "we cannot see" is not "somebody else has it".
 */
export type ScreenerMode = "organizer" | "pending" | "blocked";

/**
 * WHY A DECISION HAS NOWHERE TO GO — the finer answer under {@link ScreenerMode} `blocked`.
 * · `organizer_outdated` — a LIVE holder whose build cannot take a decision from a reader. The way out is to take
 *   the mailbox over, or to update that install.
 * · `no_organizer` — nobody holds it, or its holder stopped renewing. Nothing is filing this mailbox, which is a
 *   different sentence and a different remedy.
 * The decision door's own type and decider (`@trafficflow/core/reader-refusal`), so the pane and the refusal cannot
 * come to describe one state differently.
 */
export type ScreenerBlockReason = RequestRefusalReason;

export interface ScreenerRole {
  mode: ScreenerMode;
  /**
   * The LIVE holder's own name for the copy, or `null` where the holder is real but this build has
   * no name for it — a claim written by a version that recorded none. `null` in `organizer`, and
   * under `no_organizer`, where no holder is live.
   */
  name: string | null;
  /** Only in `blocked`; `null` in the other two. See {@link ScreenerBlockReason}. */
  reason: ScreenerBlockReason | null;
  /**
   * THIS INSTALL WAS ASKED TO ORGANIZE A LIVE READER ROW and the claim has not landed: its takeover
   * stamp stands. Only in `blocked`. A decision then goes to the door, which keeps it as a rule
   * until the claim lands rather than being refused here.
   */
  takeoverAsked?: true;
  /**
   * EVERY live reader is signed in with OAuth — so the refusal is permanent for this release
   * rather than a build somebody can update.
   *
   * ALL of them, not any: on a mixed roster the sentence would name a limitation that does not
   * apply to some of these mailboxes, and a person reading it would conclude the wrong thing
   * about the password one. `false` in the other two modes and wherever this build cannot tell.
   */
  oauthOnly: boolean;
}

export function screenerMode(facts: ReadonlyArray<OrganizerRow> | null): ScreenerRole {
  const organizes: ScreenerRole = { mode: "organizer", name: null, reason: null, oauthOnly: false };
  if (facts === null) return organizes;
  const live = facts.filter((m) => m.status !== "disabled");
  if (live.length === 0) return organizes;
  /* `=== null` IS "THIS INSTALL ORGANIZES IT", and a RELEASED row is deliberately not that. It
     answers `released` — non-null — so a mailbox this account let go does not turn the Screener
     back on. Nothing files that mailbox, which is precisely what `no_organizer` below says. */
  if (live.some((m) => readerStandDown(m) === null)) return organizes;

  /* ONLY A LIVE HOLDER IS NAMED, by the server's decider: a holder whose lease lapsed organizes
     nothing, so no sentence built from this role may call it the organizer. */
  const leaseOf = (m: OrganizerRow) => ({ by: m.organizedBy, state: m.organizerState });
  const liveName = live.filter((m) => holderIsLive(leaseOf(m)))
    .map((m) => m.organizedBy?.name).find((n) => n && n.trim()) ?? null;
  /* `=== true` and never a truthy read: absent is "this build cannot tell", and the whole point of
     the field is that it withholds rather than offers. */
  if (live.every((m) => m.organizerAcceptsRequests === true)) {
    return { mode: "pending", name: liveName, reason: null, oauthOnly: false };
  }
  const oauthOnly = live.every((m) => m.authKind === "oauth");
  /* THE SERVER'S DECIDER, over the roster: a LIVE holder that cannot take the decision is
     outdated; none named, or one whose lease lapsed (`organizerState: "stopped"`), organizes
     nothing. Outdated names a live holder, so "update ohmail on it" names the machine that still
     organizes. */
  const reason = rosterRefusalReason(live.map(leaseOf));
  const asked = live.some((m) => m.organizerRole === "reader" && (m.takeoverAuthorizedAt ?? null) !== null);
  return {
    mode: "blocked",
    name: liveName,
    reason,
    oauthOnly,
    ...(asked ? { takeoverAsked: true as const } : {}),
  };
}

/**
 * THE HOLDER, FOR A SURFACE THAT ASKS A TWO-WAY QUESTION — `null` where this install organizes. Several panes ask
 * only "does this install organize these mailboxes, or read them?": the install's own About and Desktop rows, and the
 * screening preferences, whose stored values take effect on a takeover and take effect on nothing before one. Both
 * reader modes answer that question identically — a `pending` reader still moves no mail here — so narrowing at the
 * read is the honest shape rather than a lossy one. It exists so the narrowing is written ONCE. A surface that wrote
 * `role.mode !== "organizer"` inline would be one edit away from accidentally treating `pending` as organizing on the
 * day somebody adds a fourth mode.
 */
export function readerHolder(role: ScreenerRole): ReaderHolding | null {
  return role.mode === "organizer"
    ? null
    : { name: role.name, nobody: role.mode === "blocked" && role.reason === "no_organizer" };
}

/**
 * Who a reader's sentence may name. `nobody` is the decider's `no_organizer` — none named, or its
 * lease lapsed — and then `name` is null: a sentence says nothing organizes the mailbox and points
 * to Organize here. Otherwise `name` is the live holder's, or null where it recorded none.
 */
export interface ReaderHolding {
  name: string | null;
  nobody: boolean;
}

/**
 * May these mailboxes be written to from here — the sentence to say, or `null` for yes. One predicate, two lanes: the
 * single-message verbs (Backspace/Delete) and the bulk verbs over a selection ask the same question about different
 * numbers of mailboxes; the single-message arm passes `[m.mailboxId]` deliberately, so a selection spanning two
 * mailboxes cannot take a route the single press has never been down. It takes the RAW roster because the only
 * resolved role here is `screenerMode`'s, and that is the wrong one: deliberately permissive account-wide, right for
 * the Screener, wrong for a message verb — an account organizing mailbox A and reading mailbox B answered
 * `organizer`, so Delete on B's mail was offered, held, hidden and dispatched, rolled back only by the server's
 * per-mailbox `assertOrganizerRole` (review, 2026-09-06).
 */

/**
 * So nothing is aggregated: each named mailbox is judged on its own row, and the FIRST refusal supplies the sentence
 * — list order, stable across calls.
 */

/**
 * An unknown roster refuses, because these verbs fail closed. Everywhere else an absent fact reads as `organizer` ("a
 * host that does not send the column has not demoted anybody"); a WRITE inverts that calculus — refusing an organizer
 * for the second the roster takes costs a sentence, permitting a reader moves mail on somebody else's server, and the
 * roster is `null` before the first probe and through an outage, so the window is real. Four things refuse: a PENDING
 * roster, an empty `mailboxIds`, an id no live row carries, and a row this install reads rather than organizes — the
 * first three take `say.unknown()`, which claims no particular install. A shell with NO PROBE permits (see the
 * `absent` arm below), and a `disabled` row is skipped as unknown: a tombstone KEEPS whatever role it had ({@link
 * readerStandDown}), and nothing should be written to a removed mailbox.
 */
export type RosterState =
  /** This shell was given no probe: the desktop, the demo. There is no roster and never will be. */
  | { kind: "absent" }
  /** A probe exists and has not answered — mid-first-poll, or an outage. */
  | { kind: "pending" }
  | { kind: "known"; rows: ReadonlyArray<OrganizerRow> };

/** Build the state from the provider's two fields. One place, so the collapse cannot come back. */
export function rosterStateOf(
  probed: boolean,
  facts: ReadonlyArray<OrganizerRow> | null,
): RosterState {
  if (!probed) return { kind: "absent" };
  return facts === null ? { kind: "pending" } : { kind: "known", rows: facts };
}

export function readerMoveRefusal(
  roster: RosterState,
  mailboxIds: ReadonlyArray<string>,
  say: { named: (name: string) => string; unknown: () => string; nobody: () => string },
): string | null {
  /* NO PROBE, NO GATE. On a door with no roster the wire has always been the only authority, and
     it still is — the server refuses a reader's delete with `assertOrganizerRole` exactly as
     before this predicate existed. A press-time refusal is an IMPROVEMENT where a roster exists;
     it must not become a new gate where none does. Refusing here made every delete on the desktop
     and in the demo fail with a sentence naming another install, which is false on both. */
  if (roster.kind === "absent") return null;
  /* PENDING IS A REFUSAL, and it is the arm the original rule was written for: the answer is
     coming, the verb is destructive, and a second's wait costs a sentence while a wrong permit
     costs mail moved on somebody else's server. */
  if (roster.kind === "pending") return say.unknown();
  const facts = roster.rows;
  if (mailboxIds.length === 0) return say.unknown();
  for (const id of mailboxIds) {
    const row = id ? facts.find((m) => m.id === id && m.status !== "disabled") : undefined;
    if (!row) return say.unknown();
    if (readerStandDown(row) === null) continue;
    // A holder whose lease lapsed organizes nothing: the refusal's own decider says so.
    if (!holderIsLive({ by: row.organizedBy, state: row.organizerState })) return say.nobody();
    const name = row.organizedBy?.name && row.organizedBy.name.trim() ? row.organizedBy.name : null;
    return name ? say.named(name) : say.unknown();
  }
  return null;
}

/**
 * What changed about who organizes these mailboxes, and has not been acknowledged yet. One entry per mailbox whose
 * `organizerEventAt` is newer than its `organizerEventSeenAt`. Two instants rather than a flag is the whole
 * mechanism: once per change on every door (every client computes the same predicate, so an acknowledgement on the
 * phone removes the line in the browser); two changes between two reads collapse to one line describing where it
 * ended up (no queue to drain — the only statement still true); and an acknowledgement cannot suppress a later change
 * — it answers the change that stood when the press happened.
 */

/**
 * Withheld: a tombstone (a removed mailbox is not news about organizing); an absent or unparseable instant ("this
 * build cannot tell" must not become a sentence about a machine that never changed hands); and a reader with no
 * holder nobody ever agreed to organize — a freshly connected mailbox, whose next screen is the agreement. Newest
 * change first. Only TWO kinds are news: another install took the mailbox, or its holder stopped. This install
 * organizing, a release the person pressed, and the wall's pause are things the person asked for or is told
 * elsewhere (DESIGN-026 §1.1); their durable record is Settings → Mailboxes.
 */
export type OrganizerNoticeKind = "elsewhere" | "stopped";

export interface OrganizerNotice {
  /** The mailbox the line is about — the id the acknowledgement is sent for. */
  id: string;
  /** Its address: the line names the mailbox, and a roster may hold several. */
  address: string;
  kind: OrganizerNoticeKind;
  /** The holder's name, when the claim recorded one. `null` otherwise. */
  name: string | null;
  /** `organizerEventAt`, so a caller can order or date the line. */
  at: string;
  /** The row's place in the roster, so a block lists its mailboxes in the roster's order. */
  order: number;
}

export function organizerNotices(facts: ReadonlyArray<OrganizerRow> | null): OrganizerNotice[] {
  if (facts === null) return [];
  const out: OrganizerNotice[] = [];
  for (const [order, m] of facts.entries()) {
    if (m.status === "disabled") continue;
    const at = m.organizerEventAt;
    if (at === null || at === undefined) continue;
    const when = Date.parse(at);
    if (!Number.isFinite(when)) continue;
    /* A NULL OR ABSENT `seenAt` IS "NEVER ACKNOWLEDGED", which shows the line. An UNPARSEABLE one
       is not: a stamp this build cannot read is no evidence the change was never seen, and
       treating it as such would re-show a line somebody has already dismissed, on every poll. */
    const seenRaw = m.organizerEventSeenAt;
    if (seenRaw !== null && seenRaw !== undefined) {
      const seen = Date.parse(seenRaw);
      if (!Number.isFinite(seen)) continue;
      if (when <= seen) continue;
    }
    const kind = noticeKind(m);
    if (kind === null) continue;
    out.push({
      id: m.id ?? "",
      address: m.address ?? "",
      kind,
      name: m.organizedBy?.name && m.organizedBy.name.trim() ? m.organizedBy.name : null,
      at,
      order,
    });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * THE GAP OFFERS STANDING (mail 0151, 0158): per live mailbox this install organizes, the letters
 * that arrived while no device was organizing it and that the person's rules would file (`count`),
 * and those from senders they have not decided about (`strangers`, 0 from an older server). The
 * server sends the counts only while the offer waits for an answer; nothing moves until the press.
 */
export interface GapOffer {
  id: string;
  address: string;
  count: number;
  strangers: number;
}

export function gapOffers(facts: ReadonlyArray<OrganizerRow> | null): GapOffer[] {
  return (facts ?? []).flatMap((m) => {
    if (m.status === "disabled" || m.organizerRole === "reader" || typeof m.gapLetters !== "number") return [];
    const strangers = typeof m.gapStrangers === "number" ? m.gapStrangers : 0;
    return m.gapLetters + strangers > 0
      ? [{ id: m.id ?? "", address: m.address ?? "", count: m.gapLetters, strangers }] : [];
  });
}

/**
 * Which kind one row is in, or `null` for a row with nothing to announce — read off the one derivation
 * (`organizerSituation`). This install organizing, never agreeing, the wall's pause and an unread lease
 * are not news; a hand-back is the person's own act and stands as a state line, never a notice.
 */
function noticeKind(m: OrganizerRow): OrganizerNoticeKind | null {
  const s = standingOf(organizerSituation(m));
  if (s.kind === "organized_elsewhere") return "elsewhere";
  if (s.kind !== "nothing_organizes") return null;
  if (s.lapsed !== null) return "stopped";
  return s.why === "stopped" ? "stopped" : null;
}

/** The Cloud mirror's refused rows, as `GET /mailboxes` states them — see {@link MailboxFacts.storeRefusals}. */
export interface StoreRefusals {
  count: number;
  retrying: number;
  exact: boolean;
}

/**
 * ONE mailbox, as the shared shell is allowed to know it.
 *
 * Structural and shell-owned, NOT `MailboxDTO`. The Cloud client's API layer is not part of the
 * Desktop app, so this file may not name its types; and narrowing to the fields the
 * ladder reads is the honest declaration of what the derivation is entitled to consult.
 * Anything the Cloud client can see and this interface does not name is a fact the copy may
 * not assert.
 */
/**
 * THE ACCOUNT'S OWN ADDRESSES, as the server counts them (`addressIsOwn`), in the server's order and
 * case: the one set every own-mail question on this surface reads. A row without the field counts.
 */
export function ownAddressesOf(facts: readonly Pick<MailboxFacts, "address" | "addressIsOwn">[]): string[] {
  return facts.filter((m) => m.addressIsOwn !== false).map((m) => m.address);
}

export interface MailboxFacts {
  /** One deployment-wide worker status, the same on every row, when the API supplied it. Null or absent: this server does not say. */
  service?: { state: "ok" | "updating" | "catching_up" | "delayed"; since: string | null; until: string | null } | null;
  /**
   * WHICH mailbox this is — added for the From seam, NOT for the ladder.
   *
   * `deriveMailState` must never read it, and does not: every state below is about the account
   * or about one mailbox already in hand, and an id is not a fact any sentence can assert. It
   * is here because `compose-from.ts` needs a stable, non-address handle — the From selector's
   * value is a mailbox id and never an address string, so that an alias landing later cannot
   * turn one address into two mailboxes' worth of ambiguity.
   */
  id: string;
  address: string;
  /**
   * The mailbox's user-facing label from `GET /mailboxes` — what the "me" recipient chip wears
   * as the account's name (viewer redesign). The ladder never decides on it: a label says nothing
   * about whether mail is arriving; the filing arm only carries it to name the mailbox. OPTIONAL
   * and nullable because the wire is (`MailboxDTO.displayName` — OAuth connects fill it from the
   * provider, IMAP connects only when the user typed one), and the chip's fallback for both
   * absences is the bare address.
   */
  displayName?: string | null;
  /** The person's own name, while this mailbox sends none and nobody was ever asked: a new letter offers it once. */
  senderNameOffer?: string;
  /** When a person last decided that name, none included. Absent: nobody did, or an older server. */
  senderNameDecidedAt?: string;
  /** The 3-member lifecycle union, widened to `string` because the wire is a string. */
  status: string;
  /** Null unless `status === 'error'`. A stable key; the wording lives in `messages/*.json`. */
  errorCode: string | null;
  /** The allowlisted token beside it; one of them changes the sentence (`mailboxErrorKey`). */
  errorDetail?: string | null;
  /** Beside `auth`/`timeout`: the server is on this computer, said as its own (`mailboxErrorKey`). */
  errorLocalServer?: boolean;
  /**
   * WHEN THIS INSTALL LAST FOUND THE MAIL SERVER UNREACHABLE, from the outage's first observation —
   * the local door's own socket, overlaid on `GET /mailboxes`; absent on every other door and
   * while the server answers. A fact rather than an error, so it rides at any age: the strip and
   * a Pull press say "can't reach the mail server" from it.
   */
  unreachableSince?: string | null;
  /** Start of the current provider failure, cleared after a successful connection. */
  failedAt?: string | null;
  /**
   * WHY a `disabled` mailbox is disabled, when the ORGANIZER LEASE decided it (mail 0027).
   *
   * The raw wire token, colon and all — {@link standDownToken} is what turns it into copy. Null
   * is the ordinary disconnect, and under `status === 'disabled'` that distinction is the whole
   * of what separates "you removed this" from "somebody else has claimed it".
   */
  disabledReason: string | null;
  /** WHY a `connected` mailbox is not being synced (mail 0029). Null is the healthy case. */
  syncBlockedReason: string | null;
  /** When the CURRENT block began. `coalesce`d server-side, so it does not restart per pass. */
  syncBlockedSince: string | null;
  /** End of a completed worker cycle. The ladder reads it ONLY as `=== null`. See the header. */
  lastSyncAt: string | null;
  inboxCheckedAt?: string | null;
  /**
   * CLOUD'S OWN SCAN OF THIS MAILBOX, on a Cloud-paired desktop only — there `lastSyncAt` is the
   * desktop's pull from Cloud. Present on every row of that door, `null` while not known yet;
   * absent everywhere else. Read by the Ohbox's "Checked" line and the Mailboxes Settings summary.
   */
  hostedLastSyncAt?: string | null;
  /**
   * When this mailbox's FIRST import finished, or null while it has not (mail 0038). The one
   * server stamp this module reads — per-mailbox, not shared; late, not early — read as a floor
   * and only as `=== null`. Its third failure mode is the bound's reason: the write needs a
   * no-backlog cycle, which is not guaranteed, and a mailbox that never got one held a
   * permanent "Syncing your mail" ({@link importFloorSpeaks}). OPTIONAL is the whole
   * distinction: an older server omits the field, which must reach the ladder as `undefined`,
   * never `null` — a `?? null` at the probe would read every non-empty mirror as "still
   * importing" for ever. `CloudShell` forwards the field untouched.
   */
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  /**
   * Who organizes this mailbox — `organizer` is this install, `reader` is
   * somebody else's. Optional; absent reads as `organizer` everywhere:
   * every install was one before the column existed, and a host that does
   * not send it cannot have demoted anybody — the dangerous default is the
   * other one, a claim banner over a mailbox this machine already
   * organizes. `organizedBy.since` is when that install BECAME organizer,
   * not last-seen — a banner says "since Tuesday", never a heartbeat.
   * `organizerState` is whether the holder still renews; `stopped` turns the banner from a fact into a problem.
   */
  organizerRole?: "organizer" | "reader";
  organizedBy?: { kind: string | null; name: string | null; since: string | null } | null;
  organizerState?: "held" | "stopped" | null;
  /**
   * A stand-down as a pre-role engine reports one — `disabled` with a
   * reason and no `organizerRole` at all. Computed at the wire seam because
   * only there is the ABSENCE of the role still visible: the mapper coerces
   * an absent role to `organizer` (the safe default), which erases exactly
   * this signal. It exists so a window newer than its engine does not
   * silently withdraw the only exit from a stand-down: the claim predicate
   * is written against the new vocabulary, and a legacy row satisfies none
   * of it.
   */
  legacyStandDown?: boolean;
  /**
   * When somebody agreed to let ohmail organize this mailbox, `null` for "nobody has", ABSENT
   * for "this build cannot tell" — three states, and the third is not the second. It sits
   * beside `organizerRole` because the pair cannot collapse: a browser-connected mailbox is a
   * reader never agreed to (needs the agreement screen); a displaced organizer is a reader that
   * HAS been (must never see it again) — and `organizedBy` cannot tell them apart.
   * `deriveMailState` never reads it. Every reader tests `=== null`: read `== null`, an absent
   * field would offer a claim on every mailbox of every older deployment.
   */
  organizeConsentedAt?: string | null;
  /**
   * When the organizing situation last changed, and when somebody last
   * acknowledged it. Two instants rather than a flag; the notice is
   * `eventAt > seenAt`, computed here — which makes the line appear once
   * per change rather than once per client: a phone, a browser and a
   * desktop reading one row agree, and a dismissal on any travels to the
   * others on their next poll. Two changes between reads collapse to the
   * later one, the only statement still true. Absent is "this build cannot
   * tell" and withholds the notice — the safe direction.
   */
  organizerEventAt?: string | null;
  organizerEventSeenAt?: string | null;
  /**
   * WHEN THIS INSTALL LET THIS MAILBOX GO ON PURPOSE, or `null`.
   *
   * The one thing that separates a mailbox somebody released from a mailbox whose holder simply
   * vanished — both are readers with no holder, and only one of them is something the person at
   * this screen did. Read for the pane's permanent line and for nothing else.
   */
  organizerReleasedAt?: string | null;
  /**
   * WHEN THE CLOSED ACCOUNT'S PARK RELEASED THIS MAILBOX (mail 0135), or `null`; cleared by the
   * promotion or the stand-down that spends its resume. Absent is an older host ({@link parkedByWall}).
   */
  organizerParkedAt?: string | null;
  /**
   * THE STANDING ASK TO STOP ORGANIZING THIS MAILBOX HERE, or `null` — pending until the
   * organizer's own pass confirms the record out of the mailbox (or the wait ends at the
   * record's own expiry). While it stands, the row is still an ORGANIZER and files nothing:
   * without this field that whole window renders as an ordinary organized mailbox, and on a
   * server that keeps refusing the confirmation the person's press shows no trace at all.
   *
   * ABSENT is an older server and withholds the sentence — the ordinary organized description
   * stands, which is what such a server actually reports.
   */
  releaseRequestedAt?: string | null;
  /**
   * WHY the standing ask has not finished, or `null` (mail 0121). `sibling_lapse` means the
   * release was refused because a live claim carries this install's id under a nonce it never
   * wrote — a restored image or clone — and the request stands until that claim lapses. The pane
   * renders the doc's own sentence for it instead of the ordinary pending one, which is false in
   * that state. ABSENT is an older engine and withholds nothing but the better sentence.
   */
  releaseRefusal?: "sibling_lapse" | null;
  /**
   * THE STANDING PRESS TO ORGANIZE THIS MAILBOX HERE, or `null` — the takeover's pending half,
   * spent by the gate's next pass. Read to END a pane's own "asked for" note once the row has
   * answered, rather than showing it for ever. ABSENT is an older server and changes nothing.
   */
  takeoverAuthorizedAt?: string | null;
  /**
   * THE GAP OFFER'S COUNT (mail 0151) — {@link gapOffers} reads it. Every narrowing forwards it as the
   * server sent it: absent is an older server, `null` is no offer waiting. It was read through the
   * structural `OrganizerRow` alone and never declared here, so no narrowing carried it and the
   * offer the server counted was drawn on no surface.
   */
  gapLetters?: number | null;
  /** The gap offer's stranger count (mail 0158), forwarded on the same rule as {@link gapLetters}. */
  gapStrangers?: number | null;
  /**
   * Is new mail being fetched for this mailbox: `behind` when nothing is fetching or fetching has
   * fallen behind, `since` the last finished pass. `null` when this server does not say (a mailbox
   * it does not fetch, or a host that keeps no such record): silence, never "up to date".
   * Absent on a server older than the field.
   */
  fetching?: { behind: boolean; since: string | null } | null;
  /**
   * `false` while the local engine has not read the lease for this reader row, when its NULL
   * `organizerState` is "not looked" rather than "nobody". Absent is every other case and every
   * door that cannot say. Setup waits on it before offering Agree.
   */
  organizerChecked?: boolean;
  /**
   * IS THIS ADDRESS THE ACCOUNT'S OWN — the server's one set (`MailboxDTO.addressIsOwn`: neither erased
   * nor removed). `ownAddressesOf` reads it; absent is a server older than the field and reads as yes.
   */
  addressIsOwn?: boolean;
  /**
   * Would a decision made here be accepted by whoever organizes this
   * mailbox? `true` only where a press has somewhere to go. Absent and
   * `false` both mean it has not, deliberately undistinguished: an older
   * server that cannot answer and a holder that cannot accept produce the
   * same screen — withhold the controls and name the way out. The dangerous
   * default is the other one: a `true` draws a decision bar whose every
   * press ends in a refusal, the shape that once let this product say
   * "filed" and take it back a minute later.
   */
  organizerAcceptsRequests?: boolean;
  /**
   * How this mailbox is signed in — and it decides one sentence, not one
   * control. A password mailbox lets both installs derive the same signing
   * key, so an organizer can tell a reader's decision from a stranger's;
   * an OAuth mailbox has no shared secret, so a reader's decision is
   * refused however new both installs are — a property of the sign-in, not
   * version skew, and the pane says it plainly instead of implying a wait.
   * Absent says nothing, which is right for a build that cannot tell.
   */
  authKind?: "password" | "oauth";
  /** Its servers reached without encryption, as the last proof found them. Absent: none, or an older server. */
  plaintextServers?: readonly ("imap" | "smtp")[];
  /**
   * How many of the user's own filings this mailbox has not applied yet. The API never opens
   * IMAP: a decision writes `folder_state` and the worker moves the mail — a window that does
   * not close when the mail host refuses connections, and nothing else on the row notices
   * (still `connected`, `syncBlockedSince` null), so the strip said nothing while a backlog of
   * the user's own decisions grew. Optional, read with `typeof === "number"` ({@link
   * initialImportCompletedAt}'s rule): `undefined` means "this build cannot tell", never `0`.
   * The arm also tests `> 0` — "Filing 0 messages" is a sentence about nothing.
   */
  pendingMoves?: number;
  /**
   * THE SAME OUTSTANDING FILINGS, SPLIT BY THE OPERAND THAT DECIDES — see {@link FilingFacts}.
   *
   * OPTIONAL on {@link pendingMoves}' rule and read with a presence test, never `?? {}`: ABSENT is
   * a server older than the field, and the arm then runs on the legacy count alone and produces
   * exactly the sentence it always produced. Inventing zeros here would report "nothing is
   * deferred" about a deployment that never said.
   */
  filing?: FilingFacts;
  /**
   * How much mail the server says is in this mailbox — the first pull's denominator (mail
   * 0083), Σ `mailbox_folders.server_exists` over opened folders. `deriveMailState` never reads
   * it: the strip is about whether mail is arriving; this is how much is still to come, asked
   * only by the first-run pull screen. Optional, `typeof === "number"`, never `?? 0`: absent is
   * "no folder carries a count yet", and a `0` in its place claims the person's mail server
   * holds nothing. It grows while the first cycle walks the tree and may sit below the mirror's
   * own count, so every consumer clamps the remainder at zero.
   */
  serverMessageCount?: number;
  /**
   * WHERE A BUDGETED FIRST SYNC IS CONTINUING (mail 0115) — the folder the last pass's byte budget
   * stopped at, from the PERSISTED stop and not the adapter's in-memory copy, because the fact
   * has to survive the restart it is about. The `importing` arm names it; a first sync of a
   * mailbox with many large-first folders runs in bounded passes and pauses between them, and the
   * count stepping and then sitting still said nothing about why. Optional AND nullable on {@link
   * junkFolder}'s rule: absent is an API that cannot say, `null` is "no pass stopped", and both
   * render nothing.
   */
  firstSyncStopFolder?: string | null;
  /**
   * The biggest message this mailbox's submission server said it will accept, in bytes — its
   * own `SIZE` announcement, recorded at connect. `deriveMailState` never reads it; it is here
   * because `compose-from.ts` needs it and this is the narrowed shape `GET /mailboxes` arrives
   * as. Optional AND nullable, two different things ({@link
   * MailboxFacts.initialImportCompletedAt}'s rule): absent is an API predating the column,
   * `null` is a server that announced no ceiling. Both fall back to the product constant at the
   * compose surface; the distinction is kept because collapsing it once broke the import floor.
   */
  smtpMaxSizeBytes?: number | null;
  /**
   * Does ohmail read this mailbox's provider's word on who sent a message (`MailboxDTO.providerConfirms`).
   * `deriveMailState` never reads it; the screen-out's unsubscribe disclosure does
   * (`autoUnsubscribeConfirms`): where no mailbox's is read, nothing is sent by itself. Absent is a
   * server that cannot say, which keeps the disclosure.
   */
  providerConfirms?: boolean;
  /**
   * The provider's own Junk folder, canonical path, as discovery resolved it at the last attach.
   * `deriveMailState` never reads it: a folder name says nothing about whether mail is arriving.
   * It is here because the two surfaces where somebody hunts for missing mail — the rail's
   * folders group and search's empty state — can only NAME the place the provider put it if they
   * are told what this server calls it. Optional AND nullable on {@link
   * MailboxFacts.smtpMaxSizeBytes}'s rule; both absences render the note silent.
   */
  junkFolder?: string | null;
  /**
   * The Sent folder the attach recorded (mail 0132), when its name is not one of the Sent-shaped
   * ones ('Envoyés'). `deriveMailState` never reads it; the shell states it to the engine
   * (`setSentFolders`) so the account's own letters there are its own. Optional AND nullable on
   * {@link MailboxFacts.junkFolder}'s rule.
   */
  sentFolder?: string | null;
  /**
   * Why sending is not set up for this mailbox — the probe's own reason, or
   * `null`/absent when it is. An outgoing server is not a reason to stop
   * receiving: the local door stores the incoming credential when only the
   * submission dial is refused, records the reason here, and the send path
   * refuses with it rather than guessing. Every surface that mentions it
   * reads THIS field, so the pane, the setup summary and the send refusal
   * cannot say three different things. `null` is "settled" — proof the
   * submission server answered when the password was stored, not a promise about tomorrow.
   */
  sendingUnsettledReason?: string | null;
  /**
   * How many messages the ACCOUNT holds for this mailbox — the server's count, not this device's.
   * The reader's question is a comparison: the numerator is {@link MailStateInputs.mirrored}, this
   * is the denominator. Two consumers, neither an alarm: the `importing` arm quotes the pair as
   * progress; the Mailboxes pane states it at rest ({@link deviceHoldings} — the `behind` strip
   * state was removed 2026-08-30). Optional, `typeof === "number"`: absent means
   * "cannot tell", never `0` — a `?? 0` would make an unknowable denominator look like an emptied
   * account. The hosted client never sends it.
   */
  hostedMessageCount?: number;
  /**
   * When the ACCOUNT finished this mailbox's first import, on a Cloud-paired desktop only (its own
   * {@link initialImportCompletedAt} is the mirror's first pull). The Screener dates a Cloud claim
   * against this one (`consent-options.ts#firstImportsOf`); nothing else reads it. Absent elsewhere.
   */
  hostedImportCompletedAt?: string | null;
  /**
   * HOW MANY OF THE ACCOUNT'S ROWS THIS COPY COULD NOT STORE — the Cloud-paired desktop's
   * overlay beside `errorCode: "storage"` (`cloud-engine.ts` `decorateStoreStuck`). The count is
   * the ACCOUNT's, the same on every row; `retrying` is the part "Sync now" re-applies; `exact`
   * false makes `count` a floor. Absent means "not stated": the count-less sentence stands.
   */
  storeRefusals?: StoreRefusals;
  /**
   * MESSAGES IN THE STORE THIS IMPORT IS WRITING INTO — the import's true numerator ({@link
   * pulledCount}). It used to be the renderer's mirror; `DESKTOP_WINDOW` ended that in 0.17.0.
   * THE DOORS WITH A STORE OF THEIR OWN POPULATE IT AND NOTHING ELSE DOES — the local door, and
   * the Cloud mirror since `cloud-read.ts` was taught `?counts=1`. Never a hosted tab: there the
   * same field is the SERVER's count, what this device is pulling towards rather than what it has
   * pulled, and that door's narrowing drops it for that reason. Asked for only while a mailbox is
   * unstamped, because it costs a grouped `count(*)`. Absent means "not asked", never `0`.
   */
  messageCount?: number;
  /**
   * The forwarding-detection notice's evidence pair (mail 0078). `inboundQuietSince` non-null
   * is a standing quiet episode: the worker judged this connected, healthily-syncing mailbox to
   * have received essentially no genuine inbound for a generous window ("almost nothing since
   * {this}"); `inboundQuietDismissedAt` is the mailbox's dismissal. `deriveMailState` never
   * reads them: the feature is a quiet note on the Mailboxes pane, and a strip state would be
   * the alarm the copy exists not to be. Optional; absent means the engine or API predates the
   * columns — forwarded untouched, no `?? null`.
   */
  inboundQuietSince?: string | null;
  inboundQuietDismissedAt?: string | null;
  /** When this mailbox was connected. The one per-mailbox clock that is not shared. */
  createdAt: string;
}

/**
 * THIS INSTALL CANNOT REACH THE MAILBOX'S SERVER: its own outage clock, or a settled connect error.
 * One reading for Pull's watch and the setup screen's reconnect line.
 */
export function serverUnreachable(m: Pick<MailboxFacts, "status" | "errorCode" | "unreachableSince">): boolean {
  return typeof m.unreachableSince === "string" || (m.status === "error" && m.errorCode === "connect");
}

/**
 * THE ROW REPORTS A FAILURE: an error status, or an outage stamp observed at any age. The ONE reading
 * the ladder's failure arm and the pane's row words share; `serverUnreachable` stays separate — it
 * means only connection failures.
 */
export function hasMailboxFailure(m: {
  readonly status: string;
  readonly unreachableSince?: string | null | undefined;
}): boolean {
  return m.status === "error" || typeof m.unreachableSince === "string";
}

/**
 * NEW MAIL IS LATE: the server says, on at least one row, that new mail is not being fetched.
 * `null`, an absent field and `behind: false` say nothing, and no status or role is read here: the
 * server already answers `null` for a row it does not fetch. `since` is the newest time the behind
 * rows carry, the last instant the service checked anything, so the sentence never overstates;
 * `null` when none is on record.
 */
export const NOTICE_DELAY_MS = 30 * 60_000;

export function noticeDelayPassed(since: string | null | undefined, now: number): boolean {
  return typeof since === "string" && now - Date.parse(since) >= NOTICE_DELAY_MS;
}

export function mailboxErrorNeedsAction(m: Pick<MailboxFacts, "errorCode" | "errorDetail">): boolean {
  const { key } = mailboxErrorKey(m.errorCode, m.errorDetail);
  return isSignInError(key) || key === "err_storage" || key === "err_host_refused" || key === "err_port_refused" ||
    key === "err_plaintext_refused";
}

function mailboxFailureState(m: MailboxFacts, now: number, count: number): MailState {
  const unreachable = typeof m.unreachableSince === "string" && !mailboxErrorNeedsAction(m);
  return {
    ...QUIET,
    key: "mailboxError",
    clock: true,
    count,
    errorCode: m.errorCode ?? (unreachable ? "connect" : "unknown"),
    errorDetail: m.errorDetail,
    errorLocalServer: m.errorLocalServer,
    address: m.address,
    mailboxId: m.id,
    unreachable,
    minutes: minutesSince(m.failedAt ?? m.unreachableSince ?? null, now),
    storeRefusals: m.storeRefusals,
  };
}

export function fetchingLate(
  rows: readonly Pick<MailboxFacts, "fetching">[] | null | undefined,
): { since: string | null } | null {
  const behind = (rows ?? []).filter((m) => m.fetching?.behind === true);
  if (behind.length === 0) return null;
  let newest: { iso: string; at: number } | null = null;
  for (const m of behind) {
    const iso = m.fetching?.since;
    const at = typeof iso === "string" ? Date.parse(iso) : NaN;
    if (!Number.isNaN(at) && (newest === null || at > newest.at)) newest = { iso: iso as string, at };
  }
  return { since: newest?.iso ?? null };
}

/**
 * Whether the forwarding-detection notice shows on a mailbox row (mail
 * 0078). Exported pure so the suite can bite each clause; in the shared
 * shell because two panes render it — one rule, or two surfaces tell one
 * owner two stories. Three gates: `inboundQuietSince` set (the worker's
 * pass is the predicate's single owner); the mailbox healthy ON SCREEN
 * (connected, unblocked, synced, FRESH — `now` is a parameter; health gates
 * hide, never reset); and not dismissed, or dismissed before this
 * episode's evidence (`dismissedAt < since`, via `Date.parse`, never string order).
 */
export const INBOUND_QUIET_SHOW_FRESH_MS = 24 * 60 * 60 * 1000;

export function showInboundQuiet(m: {
  status: string;
  lastSyncAt: string | null;
  hostedLastSyncAt?: string | null;
  syncBlockedSince?: string | null;
  unreachableSince?: string | null;
  inboundQuietSince?: string | null;
  inboundQuietDismissedAt?: string | null;
  fetching?: MailboxFacts["fetching"];
}, now: number): boolean {
  if (!m.inboundQuietSince) return false;
  if (m.status !== "connected" || m.syncBlockedSince) return false;
  /* Checks behind: the advice would rest on facts the server has not refreshed. */
  if (m.fetching?.behind === true) return false;
  if (hasMailboxFailure(m)) return false;
  const checked = mailboxCheckedAt(m);
  if (checked === null) return false;
  const syncedAt = Date.parse(checked);
  const sinceAt = Date.parse(m.inboundQuietSince);
  if (!Number.isFinite(syncedAt) || !Number.isFinite(sinceAt)) return false;
  if (now - syncedAt > INBOUND_QUIET_SHOW_FRESH_MS) return false;
  if (!m.inboundQuietDismissedAt) return true;
  return Date.parse(m.inboundQuietDismissedAt) < sinceAt;
}

/**
 * The account's own message total, summed over the mailboxes that can be behind — or `null`.
 * Every-or-nothing is the load-bearing half: a partial sum is not a smaller total, it is a
 * WRONG one ("1,114 of 20,000" while the truth is 34,000), so one missing answer withdraws the
 * whole claim. Summed over every mailbox the facts carry, connected or not, because the
 * numerator is the whole mirror and a disconnected mailbox's mail stays in it — summing only
 * connected rows compares two different populations (an earlier version did exactly that). A
 * mailbox the account no longer names reports no count, which withdraws the denominator by the
 * same rule.
 */
export function hostedTotal(mailboxes: readonly MailboxFacts[]): number | null {
  if (mailboxes.length === 0) return null;
  let sum = 0;
  for (const m of mailboxes) {
    if (typeof m.hostedMessageCount !== "number") return null;
    sum += m.hostedMessageCount;
  }
  return sum;
}

/**
 * THE FIRST IMPORT'S NUMERATOR — one derivation, so the strip, the growth episode and the pull
 * screen's rate and estimate are one number, and each door contributes ONE producer here.
 *
 * Never the mirror's row count: the engine evicts as the pages land, so on a windowed client that
 * number pins at the window's floor while the import runs on (measured: 5,000 held of 15,000
 * received under `BROWSER_WINDOW`). The hosted producer is `OhmailEngine.receivedMessages()`,
 * which equals the row count wherever nothing is evicted. `mirrored` is the FLOOR and never the
 * answer: a reader that has not counted leaves the number where it stands today.
 */
/**
 * HOW MUCH MAIL THE SERVER SAYS THIS IMPORT HAS PULLED — the FACTS half of the numerator.
 *
 * Not the renderer's row count: `pruneToPolicy` pins that at the window's `minRows` over a mailbox
 * whose mail predates the window, so it stops while the import runs on. This reads
 * {@link MailboxFacts.messageCount} — the store the import writes into — under
 * {@link hostedTotal}'s every-or-nothing rule. Never `hostedMessageCount`: that is the DENOMINATOR
 * this pair is quoted against. `max` guards the SUMMED path only — the two early returns hand back
 * the row count itself, so this cannot promise monotonicity on its own, and the sentence that once
 * claimed it here was false at the moment an import completes. Not reading backwards is the
 * CALLER's half of the contract, and {@link wantsImportCounts} is where it is kept.
 */
export function pulledCount(mirrored: number, mailboxes: readonly MailboxFacts[] | null): number {
  if (mailboxes === null || mailboxes.length === 0) return mirrored;
  let sum = 0;
  for (const m of mailboxes) {
    if (typeof m.messageCount !== "number") return mirrored;
    sum += m.messageCount;
  }
  return Math.max(mirrored, sum);
}

/**
 * HAS THIS DEVICE TAKEN IN WHAT THE ACCOUNT HOLDS? The import's end condition from the client's
 * own side. `initial_import_completed_at` is written by a no-backlog cycle nothing guarantees, so
 * an unwritten stamp kept "Syncing your mail" on screen for over an hour over a mirror that
 * already held it all, and an in-progress claim that never settles reads as stuck. The device's
 * own evidence outranks an unwritten stamp: denominator known and reached means the import is
 * over. `false` with no denominator on the wire (an older server, counts nobody asked for),
 * which leaves the floor exactly as it was.
 */
export function mirrorCaughtUp(
  mailboxes: readonly MailboxFacts[] | null,
  pulled: number,
): boolean {
  if (mailboxes === null) return false;
  const total = hostedTotal(mailboxes);
  return total !== null && pulled >= total;
}

export function firstRunProgress(input: { mirrored: number; received: number | null }): number {
  const { mirrored, received } = input;
  if (typeof received !== "number") return mirrored;
  return Math.max(mirrored, received);
}

/**
 * What this device holds, against what the account holds — the pair, or `null` when no sentence may quote
 * one. Not an alarm, and it used to be: the `behind` strip state was removed because a difference between the
 * two numbers is the NORMAL shape of a windowed mirror in front of working reach-past doors, the arm could
 * not tell a healthy window from a stalled one, and the banner contradicted its own destination ("Up to
 * date"). The fact moved to a quiet line in the Mailboxes pane, and this is that line's one derivation — also
 * what the `importing` arm quotes. `null` in three say-nothing cases: facts not visible yet; {@link
 * hostedTotal} withheld the denominator; or the total is not STRICTLY above `mirrored` (a passed denominator
 * is a stale reading — stop quoting, never clamp).
 */
export interface DeviceHoldings {
  /** Messages in the local mirror — every folder, every mailbox. */
  count: number;
  /** Messages the hosted account holds. Strictly greater than {@link DeviceHoldings.count}. */
  total: number;
}

export function deviceHoldings(
  mailboxes: readonly MailboxFacts[] | null,
  mirrored: number,
): DeviceHoldings | null {
  if (mailboxes === null) return null;
  const total = hostedTotal(mailboxes);
  if (total === null || total <= mirrored) return null;
  return { count: mirrored, total };
}

/**
 * May the holdings sentence be said at all right now? — the gate in front of {@link deviceHoldings}, a separate
 * question from the arithmetic. Two findings: a mirror nobody has read yet (`bootstrapping` — the engine fills page
 * by page while the probe answers on the first tick, so a cold launch read "holds 0 of N" over a full store), and a
 * loop that cannot keep the promise — the sentence says the rest loads when reached, and both reach-past doors are
 * network reads. {@link HOLDINGS_SILENT_KEYS} is four keys: `stopped`, `failing`, `stale` (on the desktop the
 * SIDECAR's own stamp — the offline case), `catchingUp`. This differs from {@link MailState.settled}, which admits
 * stopped/failing on purpose: "the list is empty" stays true on a dead loop, "the rest will load" does not. Written
 * against the ladder's VERDICT; exported pure.
 */
export const HOLDINGS_SILENT_KEYS: readonly MailStateKey[] = [
  "stopped", "failing", "stale", "catchingUp",
];

export function holdingsSpeak(
  state: MailState,
  /**
   * The same freshness verdict the ladder judged — the desktop's probed
   * one, the sidecar's stamp against the hosted account. A third gate, and
   * the one the key list cannot express: `unknown` is not a key — the
   * stale arm does not fire for it — so a door whose freshness was never
   * established falls through to `quiet` and `settled` can be true on
   * nothing more than "this client's first drain finished"; exactly a
   * desktop whose `/mirror/freshness` hangs while the local feed serves
   * perfectly. A promise about on-demand loading is made from evidence only, so `unknown` is silence.
   */
  freshness: { state: "unknown" | "stale" | "current" },
): boolean {
  return state.settled
    && freshness.state === "current"
    && !HOLDINGS_SILENT_KEYS.includes(state.key);
}

/* ══════════════════════════════════════════════════════════════════════════════════════════
   IS THE MIRROR GROWING? — a pure reducer over two or more observations
   ══════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * How long a rise keeps counting, and how close two rises must be to be
 * one run. Thirty seconds: it must survive one missed 8 s poll plus
 * backoff jitter plus a worker writing in batches — a one-poll window
 * would flap between "syncing" and silence — and stay far below "finished
 * three hours ago". A duration, not a poll count (a count silently retunes
 * when `POLL_MS` changes). It bounds the RUN, not the episode: the gap
 * that governs mid-import is the SERVER's ~60 s cycle, which no 30 s
 * window can span — that is {@link IMPORT_END_IDLE_MS}'s job.
 */
export const GROWTH_WINDOW_MS = 30_000;

/**
 * How long an import EPISODE survives a mirror that is not moving. Observed: three worker drains with
 * 45 s idle between them showed the strip five times in one import — every gap outlived {@link
 * GROWTH_WINDOW_MS} and ended the run. Ninety seconds: the mid-import gap is one server cycle (default
 * 60 s) plus up to one 8 s client poll (~68 s floor; largest measured gap 45 s), and
 * `test/mail-state.test.ts` asserts the relation against the server's own constant. The cost, said out
 * loud: the strip lingers up to 90 s after the last message — accepted, because there is no
 * end-of-import signal to replace it (`lastSyncAt` cannot be read positively; `/sync` answers per
 * drain). A stale-but-true tail beats a strip appearing five times.
 */
export const IMPORT_END_IDLE_MS = 90_000;

/**
 * How much a run of rises must add before it is called an import rather
 * than the post. Without it the strip appears for one decay window every
 * busy morning, for ever — the permanent chrome `SyncBar.tsx` was built to
 * avoid. Twenty-five messages is crossed in ~19 s at the measured import
 * rate and is not crossed by a thread burst. Measured against
 * {@link MirrorGrowth.added} — what the run ADDED — not `count -
 * runStartCount`, a net delta a single delete could walk back. A first
 * import from an EMPTY mirror does not have to reach it ({@link isImporting}).
 */
export const IMPORT_MIN_DELTA = 25;

/**
 * What the sampler remembers. Two observations are the minimum evidence for "growing", so a
 * single arrival can never make the claim.
 */
export interface MirrorGrowth {
  /** The last count observed. */
  count: number;
  /** When the count last ROSE. `-Infinity` until it ever has — never `Date.now()`. */
  lastRiseAt: number;
  /** Rises in the CURRENT run. `growing` needs two; one rise is an arrival, not an import. */
  rises: number;
  /** The count this run started from. Zero means "this mirror was empty", i.e. a first import. */
  runStartCount: number;
  /**
   * Messages the current run has ADDED. Cumulative, never reduced: the
   * qualifier used to be `count - runStartCount`, a net delta, and a fall
   * moves `count` while leaving `runStartCount` alone — so every delete and
   * every Screener-backfill move SHRANK the evidence, and the strip
   * followed the delta back and forth across {@link IMPORT_MIN_DELTA} for
   * as long as the backfill ran. `added === count - runStartCount` exactly
   * when no fall happened in the run — asserted, not asserted-in-a-comment.
   */
  added: number;
  /**
   * The episode latch. True from the moment a run first qualifies as an import until the mirror
   * is still for {@link IMPORT_END_IDLE_MS} — deliberately NOT cleared when a run ends: both
   * qualifiers are effectively single-use in a session (`runStartCount === 0` only holds before
   * the first gap; `bootstrapping` never returns), so without a latch an import that pauses 31
   * s re-earns two rises and twenty-five messages before speaking — five times in one measured
   * import. A boolean, not a timestamp: nothing reads WHEN the episode began, and a field
   * nobody reads is a claim under test that fails.
   */
  importing: boolean;
}

/**
 * The seed. `lastRiseAt: -Infinity`, not `Date.now()`: the mirror persists
 * into IndexedDB, so a tab opening onto a settled mailbox starts at 495
 * rather than 0, and seeding "now" would make the next arrival look like
 * the second rise of a run that never had a first — every reload of a
 * healthy mailbox would announce an import. `importing: false` for the
 * same reason, the one place the latch does not survive: a tab opening
 * mid-import cannot tell itself from one opening onto a settled mailbox,
 * so it claims nothing; it re-enters via `bootstrapping`, then needs {@link IMPORT_MIN_DELTA} to latch.
 */
export function seedGrowth(count: number): MirrorGrowth {
  return {
    count,
    lastRiseAt: -Infinity,
    rises: 0,
    runStartCount: count,
    added: 0,
    importing: false,
  };
}

/**
 * Fold one observation of the mirror's size in.
 *
 * A FALL — a delete, a move out of the mirror — moves the baseline and touches nothing else.
 * It is not a rise, and it is not evidence that the previous rise did not happen. That was
 * already true and already deliberate; what changed is that it now MATTERS, because `added`
 * is the qualifier and a fall may not reduce it.
 */
export function growthStep(prev: MirrorGrowth, count: number, now: number): MirrorGrowth {
  if (count === prev.count) return prev;
  if (count < prev.count) return { ...prev, count };
  const continues = now - prev.lastRiseAt <= GROWTH_WINDOW_MS;
  const rises = continues ? prev.rises + 1 : 1;
  // A new run starts from the count BEFORE this rise — so a run that begins on an empty
  // mirror has `runStartCount === 0`, which is what identifies a first import.
  const runStartCount = continues ? prev.runStartCount : prev.count;
  const added = (continues ? prev.added : 0) + (count - prev.count);
  // THE EPISODE OUTLIVES THE RUN. A 31 s gap ends the run — it is longer than GROWTH_WINDOW_MS —
  // and must not end the import, because the worker's cycle is 60 s and a gap of that size is
  // simply what the middle of an import looks like from a client that can only see its mirror.
  const held = prev.importing && now - prev.lastRiseAt < IMPORT_END_IDLE_MS;
  const qualifies = rises >= 2 && (runStartCount === 0 || added >= IMPORT_MIN_DELTA);
  return { count, lastRiseAt: now, rises, runStartCount, added, importing: held || qualifies };
}

/**
 * Two rises, the second of them recent. Nothing else counts as growth.
 *
 * It is the ENTRY evidence, and {@link isImporting} bypasses it entirely once an episode has
 * latched — which is the most surprising line in this file, so it is said in both places. A
 * latched episode is not required to keep proving that the mirror is growing right now; it is
 * required only not to have been still for {@link IMPORT_END_IDLE_MS}.
 */
export function isGrowing(g: MirrorGrowth, now: number): boolean {
  return g.rises >= 2 && now - g.lastRiseAt < GROWTH_WINDOW_MS;
}

/**
 * Is this growth an import worth interrupting the screen for? Two ways in, all client facts. 1:
 * the episode is latched — {@link growthStep} set it when a run first qualified (an
 * empty-mirror start, or {@link IMPORT_MIN_DELTA} added); the only question here is whether the
 * mirror has been still for {@link IMPORT_END_IDLE_MS} — qualifiers are evaluated once, never
 * re-litigated between worker cycles. 2: this tab's first drain has not completed — true for
 * seconds, covers the cold-start window, cannot latch and does not need to. Neither reads a
 * server timestamp; that rule is why the import FLOOR is a separate arm in {@link
 * deriveMailState}, not a third way in here.
 */
export function isImporting(g: MirrorGrowth, bootstrapping: boolean, now: number): boolean {
  if (g.importing) return now - g.lastRiseAt < IMPORT_END_IDLE_MS;
  return isGrowing(g, now) && bootstrapping;
}

/**
 * MAY THE NEXT POLL STOP ASKING FOR `?counts=1`? — the aggregate's one gate.
 *
 * It asks the SAME question the strip asks, because the number is quoted by the sentence the strip
 * writes: the door's completion stamp arrives while {@link isImporting} is still latched (the
 * episode outlives the stamp by {@link IMPORT_END_IDLE_MS}), and a poll that dropped the aggregate
 * in that gap left `messageCount` undefined, so {@link pulledCount} fell to its row-count arm and a
 * large import was reported as the window's floor — backwards, under a screen still saying "importing".
 * Sourced for exactly as long as it can be quoted; the clock is the CALLER's, never an effect's.
 */
export function wantsImportCounts(
  facts: readonly MailboxFacts[] | null,
  growth: MirrorGrowth,
  bootstrapping: boolean,
  now: number,
): boolean {
  if ((facts ?? []).some((m) => m.initialImportCompletedAt === null)) return true;
  return isImporting(growth, bootstrapping, now);
}

/**
 * How long the import floor is trusted with no corroboration. Twenty-four
 * hours; the number's job is to DOMINATE any genuine first import rather
 * than estimate one — the measured scale is a first attach at ~6 minutes
 * (twice), thousands of messages drained in minutes, attaches serial so a
 * second mailbox waits with nothing stamped. A day is an order of
 * magnitude past all of it, which is what makes the window safe to treat
 * as absolute: inside it the floor is obeyed exactly as before the bound
 * existed. Defined in client-engine, which the phone reads too; re-exported so a test can drive either side.
 */
export { IMPORT_FLOOR_MAX_MS };

/**
 * Does the server's unwritten stamp still entitle the strip to say "importing" about THIS mailbox? The stamp is written only
 * by a no-backlog cycle, which nothing guarantees: a mailbox observed four days unstamped kept a permanent "Syncing" over a
 * drained, motionless mirror, and the floor's `some` spread it to a healthy sibling. A null is an unknown, and an unknown that
 * has outlived every plausible import is not grounds for a claim about work in flight. Inside {@link IMPORT_FLOOR_MAX_MS} the
 * floor is absolute; past it, corroboration — `!bootstrapping` (a completed full drain) AND `failures === 0` (a frozen mirror
 * during failures is a broken instrument, not a reading) AND a still `lastRiseAt`. A real import past the window re-enters
 * through the growth arm, which outranks this. Taken as the struct, not a pre-computed boolean: a bare `drained` parameter is
 * invertible at the call site with both polarities green.
 */
export function importFloorSpeaks(
  mailbox: MailboxFacts,
  growth: MirrorGrowth,
  sync: { bootstrapping: boolean; failures: number },
  now: number,
): boolean {
  // `!== null` and not `!= null`, which is the deploy-skew rule the header and {@link
  // MailboxFacts.initialImportCompletedAt} both turn on: a server older than the column omits the
  // field, it arrives as `undefined`, and `undefined !== null` is true — so an absent stamp leaves
  // this function immediately and the ladder degrades to growth-only rather than announcing a
  // false import over every settled mailbox on the account.
  if (mailbox.initialImportCompletedAt !== null) return false;

  // Inside the window the floor is absolute. `Number.isFinite` fails for an unparseable or absent
  // `createdAt`, and that case DELIBERATELY takes the corroborated path below rather than the
  // absolute one: the alternative is a mailbox whose clock cannot be read holding a permanent
  // banner, which is the defect this function exists to remove, and the corroboration is what
  // makes skipping the window safe. Pinned by a test so it stays a decision rather than an
  // accident of `now - NaN < bound` evaluating false.
  if (importFloorInWindow(mailbox, now)) return true;

  // Past the window the client must have something of its own to say. It has not drained, or its
  // last drain failed: it has observed nothing it can rely on, so the server's claim stands.
  if (sync.bootstrapping || sync.failures > 0) return true;

  // Drained, healthy — so a mirror that is still moving is the import itself, and a mirror that has
  // been still for {@link IMPORT_END_IDLE_MS} is a server handing over nothing. `seedGrowth` leaves
  // `lastRiseAt` at `-Infinity`, so a tab that opens onto a settled mirror and never sees a rise
  // reads as still, which is the case that produced the report.
  return now - growth.lastRiseAt < IMPORT_END_IDLE_MS;
}

/**
 * IS THIS MAILBOX'S FIRST IMPORT OVER — the strip's own reading, for every surface that ends on it
 * (the strip's arm 2b, the setup stage's pull, the first-run cursor): the server's stamp, the
 * device holding the account's total, or the bounded floor released. One predicate, so the pull
 * screen cannot stay up over an import the strip has stopped announcing.
 */
export function importOver(
  mailbox: MailboxFacts,
  growth: MirrorGrowth,
  sync: { bootstrapping: boolean; failures: number },
  pulled: number,
  mailboxes: readonly MailboxFacts[] | null,
  now: number,
): boolean {
  if (mailbox.initialImportCompletedAt !== null) return true;
  if (workerImportOpen(mailbox, now)) return false;
  return mirrorCaughtUp(mailboxes, pulled) || !importFloorSpeaks(mailbox, growth, sync, now);
}

/* ══════════════════════════════════════════════════════════════════════════════════════════
   THE LADDER
   ══════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * The six states: `awaiting` (connected, no cycle completed, empty mirror — says how long, so never a frozen
 * spinner); `importing` (the mirror is growing — an EPISODE, keyed on the client's own count rising, never a stamp);
 * `screenerCandidate` (mail landed, settled, nothing wrong — the Ohbox pane combines it with its own emptiness);
 * `blocked` (our infrastructure declining, mail 0029); `mailboxError` (the mailbox refused us); `noMailbox` (the
 * probe answered: none). A state for a mirror SHORT OF THE ACCOUNT is gone — {@link deviceHoldings} carries the
 * argument; do not put it back without the sidecar's "drained to the horizon and still short" verdict, which is on
 * no wire today. `behind` is another fact, the server's own word that new mail is not being fetched
 * ({@link fetchingLate}). `stopped`/`failing` outrank all six (a frozen mirror count cannot speak); `failing` needs a
 * SUSTAINED streak — a single unconfirmed 401 falls through to the calm states. `quiet` is the rest.
 */
export type MailStateKey =
  | "stopped"
  | "ownerLost"
  | "failing"
  | "stale"
  | "catchingUp"
  | "behind"
  | "blocked"
  | "mailboxError"
  | "filing"
  | "noMailbox"
  | "importing"
  | "awaiting"
  | "quiet";

export interface MailState {
  key: MailStateKey;
  /** Account-level service status, when the deployment supplied one. */
  serviceState?: "updating" | "catching_up" | "delayed";
  /**
   * Does this state's copy depend on ELAPSED TIME rather than on a mirror change?
   *
   * If it does, the surface must run its own clock or the sentence freezes: a healthy tab
   * publishes an identical `SyncStatus` every eight seconds and `engine.tsx` deliberately
   * bails out of re-rendering for it, so nothing else would ever re-paint. See
   * `MailStateProvider.tsx`.
   */
  clock: boolean;
  /** Messages in the MIRROR. `importing` renders it; the others carry it for context. */
  count: number;
  /**
   * Messages in the ACCOUNT — the denominator {@link count} is measured against, or `null`
   * whenever no sentence may name one. `null` is the common case: the hosted browser client
   * never learns this number, one silent mailbox withdraws it for the whole account, and it is
   * withheld unless STRICTLY greater than {@link count} — a passed denominator is a stale
   * reading, and the honest response is to stop quoting it, never to clamp. Carried by
   * `importing` alone — progress while the mirror moves; every other state leaves it `null` (a
   * frozen numerator under a fraction is the frozen-counter lie this module refuses elsewhere).
   */
  total: number | null;
  /**
   * `blocked` only, and a COPY TOKEN, not a wire value — `SyncBar`
   * interpolates it into `t(\`blocked_${reason}\`)`. A member of
   * {@link SYNC_BLOCK_REASONS} (mail 0029) or {@link STAND_DOWN_REASONS}
   * (mail 0027), or `null` for an unrecognised sync-block reason — the
   * state still fires with generic copy; silence would re-create mail
   * 0029's "unobservable by design" one layer up. The two sets share one
   * field because they are one sentence to a reader; they stay apart at the
   * source. A stand-down never yields `null` ({@link standDownToken}).
   */
  reason: SyncBlockReason | StandDownReason | null;
  /** `mailboxError` only — the `errorCode` key whose sentence lives in `mailboxes.err_*`. */
  errorCode: string | null;
  /** `mailboxError` only — the detail token beside it, for `mailboxErrorKey`. */
  errorDetail?: string | null;
  /** `mailboxError` only — the failure is a server on this computer's own (`mailboxErrorKey`). */
  errorLocalServer?: boolean;
  /** `mailboxError` only — the mailbox's server cannot be reached from here right now. */
  unreachable?: boolean;
  /** `mailboxError` only — how many of the account's mailboxes have to be signed in to again. */
  refusedSignIns?: number;
  /** `mailboxError` only — the refused-row count beside `errorCode: "storage"`, when stated. */
  storeRefusals?: StoreRefusals;
  /**
   * `stale` only — the instant the mirror on screen was last known current, verbatim from the
   * freshness input (the engine's own completion stamp, or the desktop mirror's). It is the
   * time the label renders — "As of 14:32 · catching up" — and the arm never fires without it:
   * a staleness claim with no time in it is not a sentence anyone can check. `behind` carries the
   * server's last finished pass here, and may carry none.
   */
  asOf: string | null;
  /** The affected settings row. */
  mailboxId?: string;
  /** The mailbox the state is ABOUT, when it is about exactly one. */
  address: string | null;
  /**
   * Whole minutes this state has been true; which clock differs per state
   * because the useful number does: `blocked` — since `syncBlockedSince`,
   * the server's own record; `awaiting` — since the mailbox was connected
   * (`createdAt`), the one per-mailbox clock not shared between rows and
   * the honest answer to "how long have I been looking at this". `null`
   * when the stamp behind it is absent or unparseable.
   */
  minutes: number | null;
  /**
   * `awaiting` only — has this outlasted what a first import is measured to take?
   *
   * Not a different state: the same fact, said without the explanation, plus the one action
   * that exists. It never claims an error, because at this point nothing has failed.
   */
  slow: boolean;
  /**
   * Mail has landed, the mirror is settled, and nothing is wrong — so IF a list is empty, the
   * mail is in the Screener and that is worth saying.
   *
   * A flag and not a key, because it is a statement about the OHBOX. Rendered by the shell
   * strip it would tell somebody standing in the Screener that everything is in the Screener.
   * The rule `SyncBar.tsx` enforces is one DERIVATION, not one DOM node: this is derived here,
   * once, and the pane may only combine it with the row count it is already the authority on.
   * The pane may not re-derive it.
   */
  screenerCandidate: boolean;
  /**
   * `filing` only — how many of OUR OWN filings the mail server has not
   * applied yet. Its own field, not `count`: overloading would make one
   * number mean two things depending on the key beside it, and the first
   * surface to read it without checking the key would report a backlog of
   * six as a mailbox holding six messages. `0` in every other state; the
   * arm never fires at 0 ({@link MailboxFacts.pendingMoves} — "Filing 0
   * messages" is as wrong as silence).
   */
  pending: number;
  /**
   * `filing` only — WHY those filings are outstanding, or `null` when the arm has not fired OR
   * when no live mailbox reported the aggregate.
   *
   * The second half is the load-bearing one: `null` beside `key === "filing"` means the servers
   * behind this account sent the COUNT and not the split, so the surface renders the sentence it
   * always rendered. A renderer that assumed this object whenever the key was `filing` would
   * paint an empty reason over an older deployment.
   */
  filing: FilingReport | null;
  /**
   * `importing` only — the FOLDER a budgeted first sync is continuing at, or `null` when no pass
   * stopped, when no mailbox can say, or when more than one says (mail 0115).
   *
   * That last case is why this is derived here and not in the strip: the sentence names a folder
   * and has no room to say whose mailbox it is, so two accounts mid-first-sync name none rather
   * than one of them arbitrarily. `null` in every other state.
   */
  continuesAtFolder: string | null;
  /**
   * May an empty list be stated as a settled fact? Reported: a slow connection showed "Nothing in your
   * Ohbox" before the product finished looking — "empty", "not loaded yet" and "the read failed" had
   * one rendering. A qualification each pane owns, not a strip key (a sentence that flashes for 200 ms
   * is worse than a quiet frame). Reads the ladder's VERDICT, not its conditions: `!bootstrapping ||
   * key === "stopped" || key === "failing"` — keys, so a change to what counts as failing flows
   * through. `bootstrapping` is the right clock here (has anything authoritative populated this mirror
   * yet — seconds, and the scheduler hydrates from the device before it drains). The desktop also
   * waits for its window pulls and the sidecar copy to finish before asserting emptiness.
   */
  settled: boolean;
  /** The desktop shows the pull arrow while the list is waiting for evidence. */
  quietPull?: boolean;
  /**
   * DO THE ACCOUNT'S OWN FACTS SAY MAIL IS STILL ON ITS WAY TO THIS MIRROR? A completed drain is
   * not a read mailbox: measured on the managed web, this pane stated an emptiness and then a
   * partial count as settled fact while the rail beside it said the mail was still arriving. So
   * the lists take the strip's own verdict rather than guessing, through `listSurface`'s
   * `pending` arm. The KEY, not its conditions — `importing`.
   */
  /**
   * `awaiting` is deliberately NOT here: a connected mailbox that has never completed a cycle
   * says so in the strip, and the pane's own empty sentence beside it is a ruled behaviour
   * (`test/signup-copy-and-empty-ohbox.test.ts` owns it, with its mutations).
   */
  owed: boolean;
  /**
   * IS THE ACCOUNT'S OWN FIRST IMPORT STILL OPEN — the import floor alone ({@link importFloorSpeaks}),
   * never this mirror's growth or its first drain. A list whose set is the store's own (the
   * Screener's queue) is withheld by this, not by {@link owed}: this device's import cannot change
   * what the store says. Unknown mailbox facts read as {@link owed}, the reading such a list had,
   * and so does an absent field (a resting value built by hand).
   */
  storeImportOpen?: boolean;
}

const QUIET: MailState = {
  key: "quiet",
  clock: false,
  count: 0,
  total: null,
  reason: null,
  errorCode: null,
  asOf: null,
  address: null,
  minutes: null,
  slow: false,
  screenerCandidate: false,
  pending: 0,
  filing: null,
  continuesAtFolder: null,
  // Overwritten for every state by `deriveMailState`'s wrapper — see {@link MailState.settled}.
  // `true` here so that a `QUIET` used directly as a resting value never withholds a pane's
  // ordinary empty state.
  settled: true,
  // Same rule from the other side: a resting value owes nothing, so a pane reading it speaks.
  // Overwritten for every state by the wrapper — see {@link MailState.owed}.
  owed: false,
  storeImportOpen: false,
};

/**
 * When a first import has taken longer than one is measured to take. Ten minutes, set against a
 * measurement: attach has been timed at ~6 minutes, twice, on a mailbox of a few thousand
 * messages — so six minutes with an empty mirror is NORMAL, and escalating at three would dress
 * a healthy large-mailbox import as a fault. Attaches are serial, so a second mailbox waits
 * behind the first; ten leaves room. It must stay under the server's `syncLag` alert threshold
 * (15 min) — `test/mail-state.test.ts` asserts that against the real constant: if operators are
 * paged before the screen escalates, the user is again the last to know.
 */
export const AWAITING_SLOW_MS = 600_000;

/**
 * Why an outstanding filing is outstanding — the four situations one
 * sentence used to cover ("the server is catching up", on screen ten
 * minutes, twice; the count was right, the reason was not):
 *  · WORKING — the organizer has not reached this mailbox in its rotation.
 *  · WAITING — the server refused the move; deferred until    `next_attempt_at`, so nothing is catching up.
 *  · STUCK — refused more than once, or outstanding past a rotation.
 *  · SOMEBODY ELSE FILES IT — a reader install: the reconcile pass is
 *    skipped, and "the server is catching up" is false by construction.
 */
export type FilingArm = "working" | "waiting" | "stuck" | "elsewhere";

/**
 * The aggregate `GET /mailboxes` reports for one mailbox's outstanding filings.
 *
 * OPTIONAL on {@link MailboxFacts}, and ABSENT is "this build cannot tell" — the same contract
 * {@link MailboxFacts.pendingMoves} states, and the reason the legacy count is still read: an
 * older server sends the number alone, and the arm must then behave exactly as it did before this
 * field existed rather than going silent or inventing a reason.
 */
export interface FilingFacts {
  /** Outstanding filings the next reconcile turn will pick up. */
  due: number;
  /** Outstanding filings that are asleep — refused, retry scheduled ahead. */
  deferred: number;
  /** When the oldest outstanding filing was written, or null when none is. */
  oldestPendingAt: string | null;
  /** When the soonest deferred filing may be attempted again, or null. */
  nextAttemptAt: string | null;
  /** The highest refusal count among the outstanding filings. */
  attempts: number;
  /** Why the worst-off outstanding filing was refused, or null. A CLOSED set on the wire. */
  lastRefusalClass: string | null;
  /**
   * The STUCK rows alone, by the server's rule (`@trafficflow/db#filingStuck`): how many, the
   * oldest, and the class the worst of them carries. ABSENT from an older server, where the arm
   * keeps the aggregate rule below; present, the stuck sentence is about these rows only.
   */
  stuck?: number;
  stuckSince?: string | null;
  stuckRefusalClass?: string | null;
  /** When this was read. The strip states it rather than running a clock over a stale figure. */
  asOf: string;
  /** When the organizer's last pass finished, or null where there is no heartbeat to read. */
  lastCycleAt: string | null;
}

/** What the strip renders once the filing arm has fired. See {@link FilingArm}. */
export interface FilingReport {
  arm: FilingArm;
  /**
   * The report's own scope — `due + deferred`: across the covered mailboxes for the ordinary
   * arms, and for `elsewhere` the holder's mailbox alone, since that sentence names the holder.
   */
  count: number;
  /** How many of {@link count} are asleep. */
  deferred: number;
  /** The refusal class, narrowed to the closed set this build knows, or null. */
  reason: FilingRefusalReason | null;
  /** When the soonest retry is due, verbatim, or null. */
  nextAttemptAt: string | null;
  /** Whole minutes the oldest outstanding filing has waited, or null. */
  waitedMinutes: number | null;
  /** Whole seconds since the organizer's last pass finished, or null. */
  lastPassSeconds: number | null;
  /**
   * For `elsewhere`: who files this mailbox, and whether they are still renewing the claim.
   *
   * `mailboxId` and `since` ride along for the intention this strip can be silenced by
   * (`reading-along.ts`): the id is what an intention is stored AGAINST, and `since` is the half
   * of the holder's identity that changes when a different install takes the mailbox over — the
   * install id itself is deliberately not on the wire. Neither is rendered.
   */
  who: {
    kind: string | null;
    name: string | null;
    stopped: boolean;
    mailboxId: string;
    since: string | null;
  } | null;
  /** When the facts behind this were read — the strip says "as of HH:MM". */
  asOf: string | null;
  /** How many live mailboxes the arm is about. */
  mailboxes: number;
  /** The first of them in `GET /mailboxes` order — the strip names it and links to it. */
  first: { id: string; address: string; displayName: string | null } | null;
  /** The covered mailboxes carry different reasons; {@link reason} is then null. */
  reasonsDiffer: boolean;
}

/* The refusal classes this build renders a sentence for, shared with the phone: `filing-reasons.ts`. */
export { FILING_REFUSAL_REASONS, type FilingRefusalReason };

const filingReason = filingRefusalReason;

/**
 * How long one serialized reconcile rotation legitimately takes, as this strip must assume.
 *
 * NOT a configuration read and not a claim about a particular deployment: the worker's tick queues
 * one pass over every mailbox, each gets one bounded turn, and the source's own doorbell figure
 * puts a busy deployment's pass at about four minutes (longer on the first rotation after a
 * restart, where every turn is a cold one). This is the floor the stuck threshold has to clear.
 */
export const FILING_ROTATION_ESTIMATE_MS = 240_000;

/**
 * How long an outstanding filing may wait before the strip calls it STUCK
 * rather than WORKING. Five minutes; it must exceed
 * {@link FILING_ROTATION_ESTIMATE_MS} or a mailbox waiting its ordinary
 * turn is reported stuck — a false alarm on the healthy path, which is how
 * a warning becomes something people learn to ignore. A test asserts the
 * inequality, so the two move together. Data-driven, never a flag: the
 * operand is the row's own `updated_at` — nothing here reads a setting, so
 * there is no state to get out of step with the rows.
 */
export const FILING_STUCK_MS = 300_000;

/**
 * How many refusals make an outstanding filing STUCK regardless of how long it has waited.
 *
 * Two, because the retry ladder's first two rungs are one minute and five: a row that has been
 * refused twice has been refused across a gap the server had every chance to recover in, and the
 * next rung is fifteen minutes. One refusal is WAITING — the common "refusal" is a folder briefly
 * read-only during the provider's own maintenance, and calling that stuck would be alarming about
 * something that is about to fix itself.
 */
export const FILING_STUCK_ATTEMPTS = 2;

/**
 * Which of the four sentences, over every live mailbox that reported the aggregate. One report
 * for the account, and the worst arm wins — severity, not recency: a filing refused four times
 * is the fact worth attention even while another mailbox files normally. The operands are
 * aggregated across the mailboxes the winning arm covers (longest wait, soonest retry, highest
 * attempts), so no number in the sentence is about a different mailbox than the arm chose.
 * Returns `null` when no live mailbox carries the aggregate — an older deployment sends the
 * count alone, and the caller renders the sentence it always rendered.
 */
function filingReportOf(live: MailboxFacts[], now: number): FilingReport | null {
  const rows = live.filter((m): m is MailboxFacts & { filing: FilingFacts } =>
    m.filing !== undefined && m.filing !== null);
  if (rows.length === 0) return null;

  const count = rows.reduce((n, m) => n + m.filing.due + m.filing.deferred, 0);
  const deferred = rows.reduce((n, m) => n + m.filing.deferred, 0);
  const attempts = rows.reduce((n, m) => Math.max(n, m.filing.attempts), 0);
  const oldestPendingAt = earliest(rows.map((m) => m.filing.oldestPendingAt));
  const nextAttemptAt = earliest(rows.map((m) => m.filing.nextAttemptAt));
  // The NEWEST read across the mailboxes: they are polled in one request, so these agree in
  // practice, and where they do not the most recent is the honest "as of".
  const asOf = rows.reduce<string | null>(
    (best, m) => (best === null || m.filing.asOf > best ? m.filing.asOf : best), null,
  );
  const lastCycleAt = rows.reduce<string | null>(
    (best, m) => {
      const at = m.filing.lastCycleAt;
      if (at === null) return best;
      return best === null || at > best ? at : best;
    }, null,
  );
  const waitedMinutes = minutesSince(oldestPendingAt, now);
  /* WHICH MAILBOXES AN ARM IS ABOUT, and their reason: each covered mailbox brings its own class,
   * and the report states the shared one or says they differ. The first non-null class across
   * every mailbox spoke for all of them, and a mailbox nothing refused read as refused. */
  type Row = (typeof rows)[number];
  const about = (covered: Row[], cls: (m: Row) => string | null) => {
    const reasons = covered.map((m) => filingReason(cls(m)));
    const reasonsDiffer = reasons.some((r) => r !== reasons[0]);
    const m = covered[0];
    return {
      mailboxes: covered.length,
      first: m ? { id: m.id, address: m.address, displayName: m.displayName ?? null } : null,
      reason: reasonsDiffer ? null : reasons[0] ?? null,
      reasonsDiffer,
    };
  };
  const last = (m: Row) => m.filing.lastRefusalClass;
  const lastPassSeconds = secondsSince(lastCycleAt, now);
  /* NOTHING OUTSTANDING ⇒ NO REPORT, rather than a report with an arm nobody renders.
   *
   * The caller only attaches this once the arm has fired, so a `count: 0` report was a value that
   * could be computed and never displayed — a state whose contrary is unreachable from any
   * surface, which the next reader takes for a guarantee. `null` is the same answer the ABSENT
   * case gives and the caller already handles it. */
  if (count === 0) return null;

  const base = {
    count, deferred, nextAttemptAt, waitedMinutes, lastPassSeconds, who: null, asOf,
    ...about(rows.filter((m) => m.filing.due + m.filing.deferred > 0), last),
  } as const;

  /* Who files this mailbox, when it is not us: a READER's decisions are
   * applied by the install that HOLDS the mailbox (`reconcileFolders` is
   * skipped for a reader), so "the server is catching up" is false by
   * construction. Outranks the three arms below because it changes WHO the
   * sentence is about. A holder must be NAMED, not merely "the role says
   * reader": the per-cycle peek rewrites the holder columns all-null on an
   * empty claim folder, so a genuine stand-down decays into the holder-less
   * shape on its own (`readerStandDown` records the same rule) — a
   * holder-less reader falls through to the ordinary arms, which describe
   * our own side and are true there. */
  const elsewhere = rows.find((m) =>
    m.organizerRole === "reader"
    && (m.filing.due + m.filing.deferred) > 0
    && Boolean(m.organizedBy && (m.organizedBy.kind || m.organizedBy.name)));
  if (elsewhere) {
    return {
      ...base,
      ...about([elsewhere], last),
      arm: "elsewhere",
      // The sentence is about THIS mailbox's decisions, not the account total.
      count: elsewhere.filing.due + elsewhere.filing.deferred,
      deferred: elsewhere.filing.deferred,
      // The SCHEDULE is withheld deliberately: it is our ladder, and it is not what these rows
      // are waiting for.
      reason: null, nextAttemptAt: null,
      who: {
        kind: elsewhere.organizedBy?.kind ?? null,
        name: elsewhere.organizedBy?.name?.trim() ? elsewhere.organizedBy.name : null,
        // The decider's stop: a holder no longer renewing gets a different sentence from one that
        // has not run its own pass yet. ABSENT reads as NOT stopped — the less alarming error.
        stopped: holderStopped({ by: elsewhere.organizedBy, state: elsewhere.organizerState }),
        mailboxId: elsewhere.id,
        since: elsewhere.organizedBy?.since ?? null,
      },
    };
  }

  /* STUCK — refused past the ladder's early rungs, OR outstanding longer than a rotation can
   * account for. The second arm is not redundant: a TRANSPORT failure writes NOTHING (no attempt
   * count, no deferral), so a row can sit due-now for ever with `attempts` at 0 while the mail
   * host is unreachable, and keying stuck on refusals alone would leave exactly that case saying
   * "filing" indefinitely. See {@link FILING_STUCK_MS} for why the wait must exceed the rotation
   * estimate. */
  /* Where the server names the stuck rows, the sentence is about them alone: their count, the
   * oldest of them, their recorded class. The aggregate rule counted a seconds-old move under
   * the oldest row's age and handed a never-refused row another row's reason. */
  if (rows.every((m) => typeof m.filing.stuck === "number")) {
    const stuck = rows.reduce((n, m) => n + (m.filing.stuck ?? 0), 0);
    if (stuck > 0) {
      return {
        ...base, arm: "stuck", count: stuck,
        waitedMinutes: minutesSince(earliest(rows.map((m) => m.filing.stuckSince ?? null)), now),
        ...about(rows.filter((m) => (m.filing.stuck ?? 0) > 0), (m) => m.filing.stuckRefusalClass ?? null),
      };
    }
  } else if (attempts >= FILING_STUCK_ATTEMPTS
      || (waitedMinutes !== null && waitedMinutes * 60_000 >= FILING_STUCK_MS)) {
    // An older server: the aggregate rule, and the mailboxes that meet it on their own figures.
    const legacyStuck = (m: Row): boolean => {
      const w = minutesSince(m.filing.oldestPendingAt, now);
      return m.filing.attempts >= FILING_STUCK_ATTEMPTS || (w !== null && w * 60_000 >= FILING_STUCK_MS);
    };
    return { ...base, arm: "stuck", ...about(rows.filter(legacyStuck), last) };
  }

  /* WAITING — a refusal is recorded and the retry is scheduled ahead. Keyed on `deferred` rather
   * than on `attempts`, because attempts SURVIVE the deferral expiring: a row refused once whose
   * next attempt has already come round is due again and is being worked on, which is WORKING.
   * The class stays on the report either way — it is what the row has been through, not a
   * schedule. */
  if (deferred > 0) {
    // The title counts the rows that wait for a retry, not the ones the next pass will take.
    return { ...base, arm: "waiting", count: deferred, ...about(rows.filter((m) => m.filing.deferred > 0), last) };
  }

  /* WORKING — the ordinary shape of the handoff. `lastPassSeconds` is the half that makes it a
   * fact rather than reassurance. */
  return { ...base, arm: "working" };
}

/** Whole seconds since an ISO instant, floored, never negative. */
function secondsSince(iso: string | null, now: number): number | null {
  if (iso === null) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 1_000));
}

/** Whole minutes since an ISO instant, floored, never negative. */
function minutesSince(iso: string | null, now: number): number | null {
  if (iso === null) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 60_000));
}

/** The oldest of the given ISO stamps — the one that has been true longest. */
function earliest(stamps: Array<string | null>): string | null {
  let best: { iso: string; t: number } | null = null;
  for (const iso of stamps) {
    if (iso === null) continue;
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) continue;
    if (best === null || t < best.t) best = { iso, t };
  }
  return best?.iso ?? null;
}

/** Everything the ladder is allowed to read. Every field is something the CLIENT observes. */
export interface MailStateInputs {
  /**
   * `useSyncStatus()` — what the tab's own drain loop is doing. Structural,
   * re-declared rather than imported ({@link MailboxFacts}'s reason). All
   * five scheduler fields, four of which the ladder keys on: `refused` — a
   * coded 401/403 not yet RE-MADE — is received and NOT rendered as a
   * failure, because one request's evidence is transient; only a confirmed
   * refusal speaks. `ownerLost` is the gate standing down because the
   * account marker changed, which used to be silent.
   */
  sync: {
    bootstrapping: boolean; failures: number; terminal: boolean; refused: boolean;
    ownerLost: boolean;
    /** A `402` stood the loop down: the ACCOUNT is refused, and the wall is its sentence. */
    standingDown?: boolean;
  };
  /** `SYNC_FAILURE_STREAK`, passed in so the surfaces cannot drift from the scheduler. */
  failureStreak: number;
  /**
   * The freshness contract's verdict (INSTANT-ARCH §6.6) — structural,
   * re-declared for {@link MailboxFacts}'s reason. On the web it is
   * `useFreshness()`; on the desktop it is the SIDECAR mirror's verdict
   * over `GET /mirror/freshness`, because the window engine drains the
   * sidecar's local feed and its own stamp cannot say the desktop is behind
   * the hosted account. `unknown` — never drained; the skeleton owns it.
   * `stale` — truth as of `asOf`, labeled quietly until a drain settles
   * (staleness labeled is honest; silent is the bug). `current` — resting.
   */
  freshness: { state: "unknown" | "stale" | "current"; asOf: string | null; catchingUp?: boolean };
  desktopWindow?: boolean;
  /**
   * THE RENDERED ENGINE'S OWN VERDICT — `useFreshness()`, never the probe. Identical to
   * {@link MailStateInputs.freshness} wherever no probe overrides (web, the demo); different on
   * the desktop, where the label reads the SIDECAR's stamp and this reads the window engine's.
   * It exists for exactly one reader: the `settled` wrapper. Settled is a statement about the
   * mirror ON SCREEN — the window engine's own in-memory store, which can be mid-first-snapshot
   * and empty while the sidecar's mirror is complete — so upstream freshness must not settle a
   * pane the rendered store has not populated.
   */
  engineFreshness: { state: "unknown" | "stale" | "current"; asOf: string | null };
  /**
   * `GET /mailboxes`, narrowed — or `null` for "we cannot see mailboxes".
   *
   * **`null` and `[]` ARE DIFFERENT FACTS and the distinction is load-bearing.** `null` is the
   * demo, the Desktop bundle, a probe that has not answered yet, and a probe that FAILED; `[]`
   * is "the server told us there are none". Collapsing a rejected `GET /mailboxes` into `[]`
   * would render "No mailbox connected" to somebody who has five — a 503 turned into a lie
   * about their account.
   */
  mailboxes: MailboxFacts[] | null;
  /** Messages in the MIRROR — every folder, not the Ohbox's rows. */
  mirrored: number;
  /**
   * How much the import has PULLED — {@link firstRunProgress}. The `importing` arms quote this and
   * nothing else does: every other reading below is a statement about the mirror ON THIS DEVICE
   * and stays on {@link MailStateInputs.mirrored}. Equal to it wherever no producer answered.
   */
  pulled: number;
  /** The growth sampler's memory. THE progress signal. */
  growth: MirrorGrowth;
  /** `Date.now()`, injected so the ladder is pure and the tests need no clock control. */
  now: number;
  /** True in the demo and on the Desktop: a fixture world has no sync to report. */
  demo: boolean;
  /**
   * WHOSE MAIL STATE THIS IS: the scope of the mount that asks, handed in. The ladder names no stored
   * key with it; it is whose answer the access window is asked for, so the service's open word for
   * another account withholds no date of this one's copy and silences no block of this one's mailbox.
   */
  scope: StorageScope;
}

/**
 * The states under which a catch-up cannot complete, so an unfinished first drain OWES the
 * screen nothing: the loop is disarmed (`stopped`, `ownerLost`), confirmed failing, there is no
 * mailbox to drain, or a banner is already saying why mail is not arriving (`blocked`,
 * `mailboxError`). Every other key mid-`bootstrapping` means an answer is still on its way, and
 * an empty pile is withheld rather than stated as a fact ({@link MailState.owed}).
 */
export const OWES_NOTHING_KEYS: readonly MailStateKey[] = [
  "stopped", "ownerLost", "failing", "blocked", "mailboxError", "noMailbox",
];

/**
 * What to say, from what the client can see — plus whether the panes may
 * call an empty list empty. Pure. The `settled` stamp is applied HERE and
 * not inside the ladder: it is a property of every state and `climb` has
 * ten returns — stamping in one place makes the flag impossible to omit,
 * including from the eleventh state somebody adds next year. That is also
 * why the derivation can read `climb`'s KEY: the verdict exists before the
 * stamp does ({@link MailState.settled}).
 */
/** A live mailbox the door has marked failing — the verdict that outranks this window's own pull. */
function mailboxInError(mailboxes: MailStateInputs["mailboxes"]): boolean {
  return mailboxes !== null && mailboxes.some((m) => m.status === "error");
}

/**
 * This computer's copy refused its own pull: frozen, so never labelled "catching up", and each
 * refused pull leaves its door offline, so a write made now waits.
 */
export function copyRefused(mailboxes: readonly MailboxFacts[] | null | undefined): boolean {
  return (mailboxes ?? []).some((m) =>
    m.status === "error" && m.errorCode === "storage" && m.errorDetail === MIRROR_STORE_REFUSED_DETAIL);
}

export function deriveMailState(input: MailStateInputs): MailState {
  const reading = climb(input);
  const quietPull =
    input.desktopWindow === true &&
    !input.demo &&
    !input.sync.terminal &&
    !input.sync.ownerLost &&
    !input.sync.standingDown &&
    (input.freshness.catchingUp === true ||
      (reading.key !== "noMailbox" && (input.sync.failures > 0 || input.sync.refused)));
  const state = quietPull && reading.key !== "mailboxError" && reading.key !== "blocked" ? QUIET : reading;
  const owed = state.key === "importing"
    || (input.sync.bootstrapping && !input.demo && !OWES_NOTHING_KEYS.includes(state.key));
  return {
    ...state,
    ...(quietPull ? { quietPull } : {}),
    // A completed window drain makes the list renderable on a warm resume. The sidecar's
    // freshness stamp describes its copy, and cannot settle the window's own first read.
    settled:
      !quietPull &&
      (!input.sync.bootstrapping ||
        state.key === "stopped" ||
        state.key === "failing" ||
        input.engineFreshness.state !== "unknown"),
    // AND THE SECOND HALF OF THE SAME QUESTION — see {@link MailState.owed}. Stamped beside
    // `settled` and for its reason: it is a property of every state and `climb` has ten
    // returns. Two ways mail is still on its way: the mirror is GROWING (`importing`), and this
    // TAB'S OWN CATCH-UP has not completed once (`bootstrapping`) while the loop can still
    // finish it — on an established account no growth arm can fire mid-catch-up (the sampler
    // re-baselines while bootstrapping), so keying on the import alone let a warm tab assert
    // "Nothing in your Ohbox" over mail that was minutes from the screen (INCIDENT-021). A key
    // in {@link OWES_NOTHING_KEYS} is a loop that will not run again, and a list withheld for
    // it is the spinner nobody can escape; a fixture world owes nothing by construction.
    owed,
    storeImportOpen: input.mailboxes === null ? owed : !input.demo && input.mailboxes.some((m) =>
      (m.status === "connected" || workerImportOpen(m, input.now))
        && importFloorSpeaks(m, input.growth, input.sync, input.now)),
  };
}

/**
 * The ladder itself. First match wins.
 *
 * The order below is PRECEDENCE and is deliberately not the order the states are numbered in.
 * Each step says why it outranks the next.
 */
function climb(input: MailStateInputs): MailState {
  const { sync, failureStreak, freshness, mailboxes, mirrored, pulled, growth, now, demo, scope } = input;

  // A fixtures engine drains once from local data and is permanently settled. There is no
  // sync here to have a state, and the demo promises that nothing leaves the tab — so it gets
  // the resting value before anything else is even considered.
  if (demo) return QUIET;

  // THE SERVICE REFUSED THE ACCOUNT. The loop stood down on purpose and the shell's wall covers
  // this surface; "sync failed" would be a sentence about the loop that is false of it.
  if (sync.standingDown === true) return QUIET;

  // ── The loop's own health outranks everything, because it invalidates the evidence ──────
  //
  // `terminal` first: the loop has disarmed itself and will not restart, so no count below
  // can move and no mailbox fact below can be refreshed.
  if (sync.terminal) return { ...QUIET, key: "stopped" };
  // A SUSTAINED failing loop means the mirror is frozen — every state below would read a number
  // that cannot change, and the streak is what makes it sustained rather than a blip.
  // `sync.refused` deliberately does NOT join it: a single coded 401/403 is one request's
  // evidence and routinely transient (cold function, warming session, deploy alias mid-roll), and
  // rendering "failed" on it painted a false alarm over a healthy first sync — an unconfirmed
  // refusal takes the calm `catchingUp` floor below, a confirmed one latches `terminal`.
  // AND THIS COUNTS THE WINDOW'S OWN PULL, NOT A MAILBOX'S SYNC: it renders the refresh sentence
  // and steps aside for a mailbox the facts poll marks `error`, the one settled source for "Sync
  // failed" — named by address, cleared by that mailbox's next served cycle. The shipped desktop
  // said "Sync failed. Retrying." all session over a mailbox whose own drain was what failed.
  if (sync.failures >= failureStreak && !mailboxInError(mailboxes)) return { ...QUIET, key: "failing" };

  // THIS WINDOW HAS LOST TRACK OF ITS ACCOUNT — the marker it was confirmed for changed, the
  // gate revoked, and the loop stood down. Above everything below it for the reason `failing` is:
  // nothing under here can move while the gate is shut, and a "catching up" or an age would
  // describe a mirror that is not converging on anything. Below `stopped`, which is a refusal the
  // server re-made and outranks a state the next page load undoes.
  if (sync.ownerLost) return { ...QUIET, key: "ownerLost" };

  // STALE — the content on screen is real and OLD, and the strip says
  // which: "As of <time> · catching up", the last completed drain's own
  // stamp; it clears itself when a drain settles. A claim about AGE, not
  // progress (importing owns the moving count). Below `stopped`/`failing`
  // (a frozen loop is not "catching up"); above everything else including
  // the probe gate — staleness is an ENGINE fact known before any probe
  // answers, and the first seconds of a days-stale resume are exactly when
  // the label is owed. Never without a time: the freshness input carries
  // `asOf` for every `stale` by construction; the guard is belt for a
  // probe-fed desktop value. A copy this computer cannot store into is not catching up: it falls
  // through to the mailbox error.
  if (freshness.state === "stale" && freshness.asOf !== null && !copyRefused(mailboxes)) {
    // …but never a date from before the account reopened (mail 0135): it would date the closure.
    // The first drain after the lift moves `asOf` past it.
    const lifted = liftedAt(scope);
    if (lifted !== null && Date.parse(freshness.asOf) < lifted) return { ...QUIET, key: "catchingUp" };
    return { ...QUIET, key: "stale", clock: true, count: mirrored, asOf: freshness.asOf };
  }

  // The calm FLOOR for an UNCONFIRMED coded refusal: a 401/403 made once
  // and not yet re-made (`REFUSAL_CONFIRM_MS`) must never be answered with
  // "Sync failed. Retrying." — nor with silence. A floor, not a
  // high-priority arm: the visible states below are calm true sentences in
  // their own right, so a refusal during one of them changes nothing a
  // reader needs (`test/mail-state.test.ts` pins the first-sync case);
  // what it replaces is only the silent `quiet` fall-throughs. Once
  // confirmed, the scheduler latches `terminal` and `stopped` renders the
  // banner. Not in the `settled` keys: a transient refusal is not an
  // answer about whether the mailbox is empty.
  const quietOrCatchingUp: MailState = sync.refused ? { ...QUIET, key: "catchingUp" } : QUIET;

  // "We cannot see mailboxes" — not "there are none". Everything from here reads them. Silent unless
  // a refusal is being confirmed, in which case the floor speaks rather than the screen going blank.
  if (mailboxes === null) return quietOrCatchingUp;

  const live = mailboxes.filter((m) => m.status !== "disabled");

  // NEW MAIL IS LATE — the server reaches us and says it is not fetching. With the connection's own
  // states above (a loop that cannot read the server cannot know this), while an urgent mailbox
  // error still needs attention. "Syncing" or "filing" over a
  // service that is not running is the healthy look this state exists to end. `clock`: the
  // sentence turns to its day form by time alone.
  const immediate = live.find((m) => m.status === "error" && mailboxErrorNeedsAction(m));
  if (immediate) {
    const refusedSignIns = live.filter((m) =>
      m.status === "error" && isSignInError(mailboxErrorKey(m.errorCode, m.errorDetail).key)).length;
    return { ...mailboxFailureState(immediate, now, mirrored), refusedSignIns };
  }
  /* Read off any row, a disabled one too: it is the account's fact, never the first mailbox's. */
  const service = mailboxes.find((m) => m.service != null)?.service ?? null;
  if (service !== null && service.state !== "ok") {
    return { ...QUIET, key: "behind", clock: true, asOf: service.since, serviceState: service.state, count: mirrored };
  }
  const late = fetchingLate(live);
  if (late) {
    const mailboxId = live.find((m) => m.fetching?.behind === true && m.fetching.since === late.since)?.id;
    return { ...QUIET, key: "behind", clock: true, count: mirrored, asOf: late.since, mailboxId };
  }

  /* 4a. STOOD DOWN — the organizer lease is declining to serve it. The
   * `live` filter drops every `disabled` row, so an account whose only
   * mailbox was stood down read "No mailbox connected" minutes after
   * connecting one. This arm scans `mailboxes`, not `live` — "disabled" has
   * two causes and `disabledReason` discriminates; an ordinary disconnect
   * still reaches `noMailbox`. It outranks `blocked`: a sync block retries
   * and clears itself, a stand-down is terminal from this side — between
   * two true sentences, the one that will not stop being true wins. Above
   * the growth states for `blocked`'s reason. `minutes` stays null: nothing
   * timestamps a stand-down. */
  /* `typeof === "string"` AND NOT `!== null`, and the difference is a caught defect. The field
   * is typed `string | null`, but a probe compiled before the field existed — a cached Cloud
   * bundle, a fixture that predates it — simply omits it, and `undefined !== null` is TRUE. That reading
   * turns EVERY ordinary disconnect into an organizer conflict, which is a brand-new false
   * sentence in the place a false sentence was being removed. It went red on exactly that. */
  /* A stood-down row whose ADDRESS is back is superseded, not speaking.
   * Reconnecting after a stand-down is the supported path
   * (`mailboxes_active_address_uq` is unique only WHERE status <> 'disabled'), and it leaves the old row disabled with
   * `organized_elsewhere:*` for ever — which pinned the whole strip to
   * "Not organized here" while Settings showed the same address connected
   * and syncing (measured on a self-hosted instance). The comparison is
   * `addressKey` — the fold the Mailboxes pane already uses — imported, not
   * re-derived: a case-sensitive rail beside a case-folding pane put the
   * contradiction back from the other side, and trimming is wider than the constraint (`address-key.ts`).
   */
  const liveAddresses = new Set(live.map((m) => addressKey(m.address)));
  const stoodDown = mailboxes.find(
    (m) => m.status === "disabled"
      && typeof m.disabledReason === "string"
      && !liveAddresses.has(addressKey(m.address)),
  );

  if (stoodDown) {
    return {
      ...QUIET,
      key: "blocked",
      count: mirrored,
      reason: standDownToken(stoodDown.disabledReason),
      address: stoodDown.address,
      mailboxId: stoodDown.id,
    };
  }

  // ── 5. MAILBOX ERROR — the mailbox itself refused us ───────────────────────────────────
  //
  // Above the progress states because a mailbox in `error` is quarantined and earning a
  // backoff: whatever the mirror is doing, THIS mailbox is contributing nothing to it.
  // A server this install cannot reach is the same arm from its first observation, said as the
  // Settings pane says it; a mailbox in error for another reason is named first.
  const failed = live
    .filter(hasMailboxFailure)
    .map((m) => mailboxFailureState(m, now, mirrored))
    .reduce<MailState | null>(
      (oldest, issue) => oldest === null || (issue.minutes ?? -1) > (oldest.minutes ?? -1) ? issue : oldest,
      null,
    );

  // 4. BLOCKED — our own infrastructure declining to serve it (mail 0029).
  // Above the error and progress states: the mailbox is `connected` with no
  // `errorCode` (the design of the column), so nothing else on the ladder
  // would notice; and a mailbox not being synced makes "syncing" false whatever a second mailbox is doing. The test is
  // `syncBlockedSince !== null`, NOT the reason field: the server narrows
  // the reason to the closed set and forwards the timestamp
  // unconditionally, so a fourth reason arrives as `{reason: null, since:
  // <ts>}` — gating on the reason gave that mailbox silence. Complete only
  // because reason non-null ⇒ since non-null (five writers audited, each
  // sets and clears both in one statement).
  const reopened = refusalIsStale(scope, now);
  // …except the WALL's own block inside the minute after the service said open (mail 0135): the
  // reopening has just cleared it, and a list read a moment before still carries it.
  const blocked = live.find((m) => m.syncBlockedSince !== null
    && m.syncBlockedReason !== "organizer_folders_unavailable"
    && !(reopened && m.syncBlockedReason === "account_closed"))
    ?? (failed ? undefined : live.find((m) => m.syncBlockedSince !== null
      && m.syncBlockedReason === "organizer_folders_unavailable"));
  if (blocked) {
    return {
      ...QUIET,
      key: "blocked",
      clock: true,
      count: mirrored,
      reason: isSyncBlockReason(blocked.syncBlockedReason) ? blocked.syncBlockedReason : null,
      address: blocked.address,
      mailboxId: blocked.id,
      minutes: minutesSince(blocked.syncBlockedSince, now),
    };
  }

  if (failed) return failed;

  // 5a. FILING — we have filed the mail and the server has not. The API
  // never opens IMAP: decisions write `folder_state` and the worker moves
  // mail on its next cycle — a window nothing above this arm can see
  // (still `connected`, not `blocked`, not stood down), so the ladder fell
  // through to `quiet` while the backlog grew. Below `mailboxError` (a
  // quarantined mailbox is the larger fact); above `importing` (decisions
  // going OUT must not be buried under mail coming in).
  // `typeof === "number"` and `> 0`: an absent field must produce silence,
  // and "Filing 0 messages" is a sentence about nothing. Summed across live
  // mailboxes; the address is named only when there is exactly one.
  /* Both wires describe the same rows — the legacy count and the aggregate — so one mailbox
     contributes ONE number, never the sum of both representations of it. */
  const pendingOf = (m: MailboxFacts) =>
    Math.max(m.pendingMoves ?? 0, m.filing ? m.filing.due + m.filing.deferred : 0);
  const filing = live.filter((m) => pendingOf(m) > 0);
  const outstanding = filing.reduce((n, m) => n + pendingOf(m), 0);
  // And WHY they are outstanding, when the server can say (mail 0097): the
  // count fires the arm; this decides which of four sentences it renders
  // ({@link FilingArm}). The report is derived over the mailboxes that
  // CARRY the aggregate — possibly a subset of `live` during a rolling
  // deploy. `filingReportOf` returns null when none does and when nothing
  // is outstanding, so a non-null report is by itself the arm's condition;
  // the legacy count remains the only other way in, and an older server
  // renders exactly what it rendered before.
  const report = filingReportOf(live, now);
  if (outstanding > 0 || report !== null) {
    return {
      ...QUIET,
      key: "filing",
      // The mirror is not the subject here, but every state carries it for context.
      count: mirrored,
      // The account total: each mailbox contributes its own larger representation, never both.
      pending: outstanding,
      address: filing.length === 1 ? filing[0]!.address : null,
      filing: report,
      // TIME-DEPENDENT, so the strip runs its own clock: nothing in the MIRROR changes when the
      // worker drains this backlog — `folder_state` is server-side and `/sync` carries no
      // change for a move that has already been applied locally — so a state keyed only on
      // mirror movement would never re-paint and the number would freeze at whatever it was.
      //
      // The clock is why {@link FilingFacts.asOf} exists. The facts behind it are re-fetched
      // every 30 s and on nothing else, so a clock alone was animating a number up to thirty
      // seconds stale; the surface states when it last looked instead of implying it is live.
      clock: true,
    };
  }

  // ── 6. NO MAILBOX — the probe answered, and there are none ─────────────────────────────
  //
  // Reachable only because `mailboxes` is known to be non-null. Nothing can arrive, and no
  // amount of waiting changes that, so the two progress states below would both be false.
  if (live.length === 0) return { ...QUIET, key: "noMailbox" };

  const connected = live.filter((m) => m.status === "connected");
  if (connected.length === 0) return quietOrCatchingUp;

  // 2. IMPORTING — the mirror is growing. Above `awaiting` by construction
  // (that arm needs an empty mirror) and above the Screener pointer ("it is
  // all in the Screener" is a claim about a set still changing). `now` is
  // the shell's clock, beaten by `MailStateProvider` while `state.clock` is
  // true — the reducer only runs when the mirror moves, so a stopped import
  // would otherwise never be told it had. The denominator is
  // {@link deviceHoldings} measured against `pulled` — the same number this
  // arm quotes — so the pair can never render a fraction already passed;
  // `null` means no sentence may name a total.
  const totalIfAhead = deviceHoldings(mailboxes, pulled)?.total ?? null;
  /**
   * WHERE THE FIRST SYNC IS CONTINUING — see {@link MailState.continuesAtFolder}. Exactly one
   * connected mailbox may answer: the folder name is the whole sentence, so two of them naming
   * different folders leaves the strip with no way to say which mailbox each belongs to.
   */
  const opening = connected.filter((m) => !importOver(m, growth, sync, pulled, mailboxes, now));
  const mixed = opening.length > 0 && opening.length < live.length; // a removed mailbox is no mailbox beside it
  const stopped = (mixed ? opening : connected)
    .map((m) => m.firstSyncStopFolder)
    .filter((f) => typeof f === "string" && f !== "");
  const continuesAtFolder = stopped.length === 1 ? stopped[0]! : null;
  const openingCount =
    mixed && opening.every((m) => typeof m.messageCount === "number")
      ? opening.reduce((sum, m) => sum + m.messageCount!, 0)
      : 0;
  const importProgress = {
    ...QUIET,
    key: "importing" as const,
    clock: true,
    count: mixed ? openingCount : pulled,
    total: mixed ? null : totalIfAhead,
    continuesAtFolder,
  };

  if (isImporting(growth, sync.bootstrapping, now)) return importProgress;

  /**
   * Has any cycle completed? The ONE use of `lastSyncAt`, and only as a negative — sound under
   * both worker defects (see the header): only ids in `synced` are stamped, so a null cannot be
   * somebody else's success or an early stamp. Also necessary: a non-null stamp over an empty
   * mirror means a cycle ran and the mailbox is genuinely empty — which must be QUIET, not
   * "waiting" for ever. `every`, not `some`: with one synced and one young mailbox the strip
   * stays quiet about the young one — its status belongs on its row; `some` would put "nothing
   * has arrived" over a mirror already full from the other mailbox.
   */
  const noCycleYet = connected.every((m) => m.lastSyncAt === null);

  // ── 1. AWAITING — connected, and nothing at all has arrived ────────────────────────────
  //
  // The state the dead string was shown for, and it is often CORRECT. What was wrong was
  // saying it alone, for ever, and saying it while the mirror grew. It carries the elapsed
  // minutes so it cannot be mistaken for a frozen spinner, and escalates past
  // `AWAITING_SLOW_MS` — to a plainer sentence, never to a claim that something failed.
  if (noCycleYet && mirrored === 0) {
    const since = earliest(connected.map((m) => m.createdAt));
    return {
      ...QUIET,
      key: "awaiting",
      clock: true,
      address: connected.length === 1 ? connected[0]!.address : null,
      minutes: minutesSince(since, now),
      slow: since !== null && now - new Date(since).getTime() >= AWAITING_SLOW_MS,
    };
  }

  // 2b. THE IMPORT FLOOR — the server has not stamped this mailbox's first
  // import done. A first import leaves a PARTIAL mailbox for minutes, and
  // the growth arm is blind at the edges: a tab opening onto it declares a
  // mailbox with a hole complete. `initial_import_completed_at` is read as
  // a floor, `=== null` never `== null` (an older server omits the field,
  // degrading to growth-only). `some`, not `every`, judged per mailbox — a
  // young mailbox keeps its floor while a four-day sibling releases. The
  // floor is bounded ({@link importFloorSpeaks}); `mirrored > 0` confines
  // it to the partial-mailbox case (`awaiting` owns the empty one);
  // `clock: true` is load-bearing — the release is driven by time alone.

  // …and `mirrorCaughtUp` is its END: the account's own total reached means there is no import
  // left to claim, whatever the stamp says. See that function for the claim this closes.
  if (opening.some((m) => mirrored > 0 || workerImportOpen(m, now))) return importProgress;

  // ── 3. THE SCREENER POINTER — a candidate, for the OHBOX to finish ─────────────────────
  //
  // Mail has landed, the mirror is settled and nothing above matched. `mirrored > 0` is
  // load-bearing rather than defensive: without it an account that has never received
  // anything would offer to explain where its mail went.
  //
  // THE SETTLED-CASE FLOOR. This is where the silence hole was: a mirror that had already drained
  // left an unconfirmed refusal with no calm progress arm to fall into, so it fell here to `quiet`
  // — silence. When a refusal is being confirmed the floor speaks instead, and `screenerCandidate`
  // stays false (a refusal is not the "all clear, it's in the Screener" moment).
  if (sync.refused) return { ...QUIET, key: "catchingUp", count: mirrored };
  return { ...QUIET, count: mirrored, screenerCandidate: mirrored > 0 };
}

/**
 * The states the SHELL STRIP renders, in every view.
 *
 * `screenerCandidate` is not among them and never can be — it is not a key. The strip renders
 * account-wide truths; the one view-level truth is finished by the view that owns the fact.
 * Neither surface may re-derive anything.
 */
export function stripSpeaks(key: MailStateKey): boolean {
  return key !== "quiet";
}

/**
 * WHO ORGANIZES THE MAILBOXES A SHEET'S SUBJECT LIVES IN, by the one derivation (`organizerSituation`):
 * another install's name, or `null` when it has none on the wire; `nobody` where nothing organizes one
 * of them — handed back, its holder stopped, or never agreed (a hand-back read as this
 * install organizing it, and the sheet promised filing). `undefined` when this install organizes them
 * or nothing can be said, which is when a rule made from the sheet is made now.
 */
export function otherOrganizerOf(
  facts: readonly OrganizerRow[] | null | undefined, mailboxIds: ReadonlySet<string>,
): ReaderHolding | undefined {
  let nobody = false;
  for (const m of facts ?? []) {
    if (m.id === undefined || !mailboxIds.has(m.id)) continue;
    const s = standingOf(organizerSituation(m));
    if (s.kind === "organized_elsewhere") {
      const name = s.by.name?.trim();
      return { name: name ? name : null, nobody: false };
    }
    if (s.kind === "nothing_organizes") nobody = true;
  }
  return nobody ? { name: null, nobody: true } : undefined;
}
