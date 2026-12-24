import {
  claimInside, decideScreener, isHeldClaim, isResurfaced, isUnconfirmedHold, letterIsActive, messageMs,
  type ScreeningWindow,
} from "./screener-decision.js";
import type { EngineMessage, Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import { authScreens, counterpartyEvidence, isRelayShare, type CounterpartyEvidence, type CounterpartyMessage } from "./sender-headers.js";
import { ORGANIZED_FOLDERS, isConsentingDestination } from "./destinations.js";
import { bodyTermOf, compareRules, effectForDestination, personConsentRule, personDomainConsentRule,
  placingRule, ruleMatchKey, sharedProviderAllowRefusal, subjectTermOf, type OrderedRule } from "./rule-order.js";
export { decideScreener, isUnconfirmedHold, messageMs as heldSortMs, senderWaits } from "./screener-decision.js";

const DEFAULT_DORMANCY_DAYS = 60;

/** Every folder the product presents, both News spellings. A Sent folder or a user's own tree is not a place. */
const KNOWN_FOLDERS: ReadonlySet<string> = new Set<string>(ORGANIZED_FOLDERS);

/** The Spam place: its letters are no activity of their sender ({@link senderActivity}). */
const SPAM_FOLDER: Folder = "ohmail/Quarantine";

/**
 * The two folders a message can sit in without any decision standing behind it.
 *
 * The INBOX because that is where mail arrives and where a backlog predates the product, and
 * the Screener folder because holding mail at the gate is the absence of a decision by
 * definition.
 */
const UNDECIDED_RESIDENCES: ReadonlySet<string> = new Set<Folder>(["INBOX", "ohmail/Screener"]);

export type SenderActivity = "active" | "dormant";

/** The rules in force per address and per domain, under the server's order ({@link consentIndex}). */
export interface ConsentIndex {
  /** The winner among every rule naming the key, terms or none: the standing decision. */
  readonly bySender: ReadonlyMap<string, RuleDTO>;
  readonly byDomain: ReadonlyMap<string, RuleDTO>;
  /** Every rule naming the key, for the readers that rank the ones applying to one message. */
  readonly allBySender: ReadonlyMap<string, readonly RuleDTO[]>;
  readonly allByDomain: ReadonlyMap<string, readonly RuleDTO[]>;
  /**
   * ASKED TO BE ASKED ABOUT AGAIN: the address's own rule to the gate for all its mail, where no other rule for all of
   * it ranks before. The gate holds their mail, so nobody has decided about them, whatever a rule on a subject or for
   * their domain says beside it. The queue's `askedAgainSql` is the server's twin.
   */
  readonly asked: ReadonlyMap<string, RuleDTO>;
  /**
   * The index of each mailbox this install only READS, from its `mailbox_profile` entity. A
   * reader's local rule entities are not what the organizer decided, so its mail is judged by the
   * organizer's document; a mailbox absent here is judged by the four maps above.
   */
  readonly byMailbox: ReadonlyMap<string, ConsentIndex>;
}

export interface ConsentCounts {
  /** Senders with a rule that lets them through. */
  consentedSenders: number;
  /** Senders with no rule, with unread or recent mail — the queue a decision is wanted for. */
  activeUndecidedSenders: number;
  /** Senders with no rule and nothing recent. They wait in History and cost nothing. */
  dormantUndecidedSenders: number;
  /** Messages presented in History. */
  historyMessages: number;
}

export interface ConsentPartition {
  /**
   * Where each message presents. A folder, or `null` for History. The map
   * is total over the mirror so a caller can never silently fall through to
   * the physical folder for a message this did consider. One exception to
   * "null for History": a folder-filed row shown through the History lens
   * (spec §16.5) keeps its folder as its place — `history` is the authority
   * on History's contents; `placeOf` is the authority on removal.
   */
  readonly placeOf: ReadonlyMap<string, Folder | null>;
  /** History's contents, newest first. Read or unread: under a baseline age outranks the read flag. */
  readonly history: readonly EngineMessage[];
  readonly activity: ReadonlyMap<string, SenderActivity>;
  readonly counts: ConsentCounts;
  /**
   * Decided senders the cutline has retired whose mail still sits at the gate. Not waiting: an
   * admission changes standing, not place, and the server's queue retires them by the same
   * cutline. Read by `screenerSegments` through `presentationReader` (`RETIRED_DECIDED_TYPE`).
   */
  readonly retiredDecided: ReadonlySet<string>;
  /**
   * HELD LETTERS THEIR SENDER'S OWN RULE TO THE GATE KEEPS WAITING ({@link ConsentIndex.asked}), by id. Nothing that
   * speaks for others answers for them: no offer to release a colleague's mail, no silence of an older queue page.
   */
  readonly askedHeld: ReadonlySet<string>;
  /**
   * Own letters in the recorded Sent folder that History holds while they keep their folder place
   * (the lens, folders on). Read by `ohboxView` through `presentationReader` (`SENT_IN_HISTORY_TYPE`).
   */
  readonly sentInHistory: ReadonlySet<string>;
}

/**
 * ONE MAILBOX'S SCREENING WINDOW — `GET /consent`'s `screeningByMailbox` entry: the
 * window its ORGANIZER applies; `unread`/`unstated` arrive as `all_time`, the folder whole. The
 * window only: whose it is ({@link ScreeningSource}) is no input to the partition.
 */
export interface MailboxScreening {
  baselineAt: string | null;
  dormancyDays: number;
  scope: "window" | "all_time" | string;
}

export interface ConsentOptions {
  now?: Date;
  /**
   * Is "Use folders" ON for this account — the consent answer, not the mirror's contents.
   * `true` widens History into the lens over the user's own folders (spec §16.5); absent or
   * `false` is the pre-feature partition byte for byte, whatever `folder` entities the mirror
   * happens to hold (they can be stale after a disable this tab never drained).
   */
  foldersEnabled?: boolean;
  /** Days. Defaults to {@link DEFAULT_DORMANCY_DAYS}. */
  dormancyDays?: number;
  /**
   * When this account finished screening its backlog
   * (`account_settings.screening_baseline_at`); `null` = never
   * decided anything. Without it the cutoff `now - dormancyDays` moves on
   * its own: the window slides, and old unread mail entering the mirror
   * (the normal case — sync walks newest-first) resurrects worked-past
   * senders. With it the cutoff is fixed at `baselineAt - dormancyDays`:
   * pre-cutoff mail never resurrects a sender, even unread. Absent = the
   * behaviour before the baseline was stored; `(baselineAt ?? now)` would be a different program.
   */
  baselineAt?: Date | string | null;
  /**
   * Screening scope — `account_settings.screening_scope`.
   * `'window'` (or absent) is the dial above; `'all_time'` is a MODE, not
   * a window value (`dormancy_days` is bounded 1-365, so no number can
   * spell "no cutoff"). Re-declared rather than imported, like
   * {@link DEFAULT_DORMANCY_DAYS}: this package has no `@trafficflow/core`
   * dependency; the parity test pins this to `resolveScreeningCutoff`,
   * order included — `all_time` is tested before the baseline. Anything not
   * exactly `'all_time'` reads as the window, the safe failure direction.
   */
  screeningScope?: "window" | "all_time" | string | null;
  /**
   * The account's own mailbox addresses. Mail from these is the user writing: never queued or
   * retired, never making anybody active, and held at the gate presented in the INBOX. Most of it
   * sits in Sent (outside the presented set), but self-sent mail and providers that file into
   * INBOX as well land in presented folders — without this the user appears in their own Screener
   * queue. Defaults to the mirror's mailbox rows, which can be empty; a caller that knows the
   * addresses should pass them (`consent-cutline.pg.test.ts` pins the server's answer to this one).
   */
  ownAddresses?: Iterable<string>;
  /**
   * The account's cutline is NOT KNOWN yet — its `GET /consent` has not answered. A decision is a
   * rule the mirror already holds, so a ruled sender is decided and their mail presents exactly as
   * with the window known — where the mailbox has it, a DENY rule's on the shelf; only the two halves
   * that need the window wait: no unruled sender is queued in the Screener and nothing is cut to
   * History. An unruled row stays where its folder is, so nothing is hidden.
   */
  rulesOnly?: boolean;
  /**
   * WHEN EACH MAILBOX'S FIRST IMPORT FINISHED (`MailboxDTO.initialImportCompletedAt`, by mailbox id;
   * `null` while it runs). A claim the store wrote at ingest counts only once recorded after that, as
   * the server's `heldClaimInsideSql` reads it. Absent, or a mailbox it does not name, is an import
   * taken as finished: such a claim is listed rather than lost.
   */
  firstImportDoneAt?: Readonly<Record<string, string | null | undefined>>;
  /**
   * EACH MAILBOX'S WINDOW. When present a message is judged by its own mailbox's
   * window and the three account fields above are not read; a mailbox it does not name is listed
   * whole — the server's admitting `else`. A sender is waiting when active in ANY of its mailboxes.
   * Absent (an older server): the account fields, as before.
   */
  byMailbox?: Readonly<Record<string, MailboxScreening>>;
}

/** A mirror rule as the shared order reads it: the effect is its destination's side of the gate. */
export function orderedConsentRule(r: RuleDTO): OrderedRule {
  return { ...r, effect: effectForDestination(r.destination) };
}

/** Does `a` outrank `b` under the one order the router uses (`@trafficflow/core/rule-order`)? */
function outranks(a: RuleDTO, b: RuleDTO): boolean {
  return compareRules(orderedConsentRule(a), orderedConsentRule(b)) < 0;
}

/**
 * Index the rules actually in force. Skipped: disabled rules; `header` rules (about a message,
 * not a person); rules pointing at the SCREENER (the absence of a decision), save that one for an address keeps
 * the rules it ranks before off it ({@link ConsentIndex.asked}). Two rules for one key
 * are ranked by the ROUTER'S order — deny over allow, then terms, provenance and id; no instant is
 * read, and the input order decides nothing. A subject- or body-narrowed rule counts as a decision
 * about the WHOLE sender: terms narrow placement ({@link placedDestination}, per
 * message), never admission. Never add a term check here.
 */
export function indexConsentRules(
  rules: readonly RuleDTO[], byMailbox: ReadonlyMap<string, ConsentIndex> = new Map(),
  ranksBefore = outranks,
): ConsentIndex {
  const bySender = new Map<string, RuleDTO>();
  const byDomain = new Map<string, RuleDTO>();
  const allBySender = new Map<string, RuleDTO[]>();
  const allByDomain = new Map<string, RuleDTO[]>();
  const asked = new Map<string, RuleDTO>();
  for (const r of rules) {
    if (!r.enabled) continue;
    if (r.destination === "ohmail/Screener") {
      const twin = asked.get(ruleMatchKey(r.match));
      if (r.kind === "sender" && isBare(r) && (!twin || ranksBefore(r, twin))) asked.set(ruleMatchKey(r.match), r);
      continue;
    }
    // An allow rule for everyone at a shared provider decides about nobody: the router's
    // `namesAuthor` declines it, and so does every client's index.
    if (sharedProviderAllowRefusal(r) !== null) continue;
    const target = r.kind === "sender" ? bySender : r.kind === "domain" ? byDomain : null;
    if (!target) continue;
    // The router's and the queue SQL's key (`ruleMatchKey`), so all three name one principal.
    const key = ruleMatchKey(r.match);
    if (!key) continue;
    const held = target.get(key);
    if (held === undefined || ranksBefore(r, held)) target.set(key, r);
    const all = r.kind === "sender" ? allBySender : allByDomain;
    const list = all.get(key);
    if (list === undefined) all.set(key, [r]);
    else list.push(r);
  }
  for (const [address, r] of asked) {
    const others = [...(allBySender.get(address) ?? []), ...(allByDomain.get(domainOfAddress(address) ?? "") ?? [])];
    if (others.some((other) => isBare(other) && ranksBefore(other, r))) asked.delete(address);
  }
  return { bySender, byDomain, allBySender, allByDomain, asked, byMailbox };
}

/** The index a message of `mailboxId` is judged by — its organizer's, where this install reads it. */
export function scoped(index: ConsentIndex, mailboxId: string | undefined): ConsentIndex {
  return mailboxId === undefined ? index : index.byMailbox.get(mailboxId) ?? index;
}

/**
 * The rules naming this address and the rules naming its domain, in `mailboxId`'s index: for an address asked to be asked
 * about again only those the router ranks before that rule, as the gate takes everything else.
 */
export function rulesNaming(
  whole: ConsentIndex, address: string, mailboxId?: string, ranksBefore = outranks,
): readonly (readonly RuleDTO[])[] {
  const index = scoped(whole, mailboxId);
  const addr = senderKey(address);
  const domain = domainOfAddress(addr);
  const asked = index.asked.get(addr);
  const naming = [index.allBySender.get(addr) ?? [], (domain === null ? undefined : index.allByDomain.get(domain)) ?? []];
  return asked === undefined ? naming : naming.map((list) => list.filter((r) => ranksBefore(r, asked)));
}

/** A rule with no term claims every message of the sender that no narrower rule claims. */
function isBare(r: RuleDTO): boolean {
  return subjectTermOf(r) === null && bodyTermOf(r) === null;
}

/**
 * A rule's two terms as the order reads them (case-folded, trimmed, `null` when absent) — the
 * reader the press modules use, so none of them imports the order itself (`press-forecast.ts`).
 */
export function ruleTerms(r: RuleDTO): { subject: string | null; body: string | null } {
  return { subject: subjectTermOf(r), body: bodyTermOf(r) };
}

/**
 * The ONE destination a decision names for this sender, or `null` when no decision exists. With a
 * bare rule, the winner among the bare rules (the router files every message no term claims there);
 * with only narrowed rules, core `standingRule`'s reading over all of them. At equal priority the
 * address rule wins, the more specific claim; a higher-priority domain rule wins over it.
 */
export function decisionForSender(
  whole: ConsentIndex, address: string, mailboxId?: string, ranksBefore = outranks,
): Folder | null {
  const index = scoped(whole, mailboxId);
  let bare: RuleDTO | undefined;
  for (const list of rulesNaming(index, address, undefined, ranksBefore)) {
    for (const r of list) if (isBare(r) && (bare === undefined || ranksBefore(r, bare))) bare = r;
  }
  if (bare !== undefined) return bare.destination;
  const addr = senderKey(address);
  if (index.asked.has(addr)) return null;
  const exact = index.bySender.get(addr);
  const domain = domainOfAddress(addr);
  const wide = domain === null ? undefined : index.byDomain.get(domain);
  if (exact === undefined) return wide?.destination ?? null;
  if (wide === undefined) return exact.destination;
  return ranksBefore(wide, exact) ? wide.destination : exact.destination;
}

/** The rule a message is filed by, and the rule whose body term this client cannot read. */
export interface MessagePlacement {
  rule: RuleDTO | null;
  /** A body-term rule that would outrank `rule` if it claims the message; its text is not held. */
  undecided: RuleDTO | null;
}

/**
 * WHERE THE ORGANIZER FILES THIS MESSAGE, asked of the ONE claim (`placingRule`, core
 * `rule-order.ts`) the router's `evaluateRules` asks. The body is read only when a rule naming the
 * sender carries a body term; a text not held makes that rule `undecided`, never a guess. A reader
 * naming WHICH rule placed a row asks this, the partition's own answer.
 */
export function placeMessage(index: ConsentIndex, m: EngineMessage, bodyText: (id: string) => string | null): MessagePlacement {
  const rules = rulesNaming(index, m.from.address, m.mailboxId).flat();
  const needsText = rules.some((r) => bodyTermOf(r) !== null);
  const placed = placingRule(rules.map((r) => ({ ...r, effect: effectForDestination(r.destination), of: r })), {
    author: senderKey(m.from.address), subject: m.subject ?? "",
    text: needsText ? bodyText(m.id) : null, headers: null,
  });
  return { rule: placed.rule?.of ?? null, undecided: placed.undecided?.of ?? null };
}

/** The senders a claim at the gate is held for inside the cutline ({@link claimInside}) — the server's
 *  `senderHasHeldClaimSql` with its cutoff, and like it not a row the person skip takes ({@link personSkip}). */
function sendersWithAHeldClaim(
  messages: readonly EngineMessage[], cutOf: ReturnType<typeof cutlineOfMailbox>, index: ConsentIndex,
  imports: ConsentOptions["firstImportDoneAt"],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const m of messages) {
    if (m.folder === "ohmail/Screener" && isHeldClaim(m)
        && claimInside(m, cutOf(m.mailboxId).cutoff, imports)) {
      const key = senderKey(m.from.address);
      if (!personSkip(index, m, key)) out.add(key);
    }
  }
  return out;
}

/**
 * A PERSON CONSENTED TO THIS ADDRESS, as far as the mirror can say: core's `personConsentRule` over
 * the sender's rules in the message's own index. The gate's other half, a person's contact, is not on
 * the mirror; the store's queue page answers for it, since `senderHasHeldClaimSql` skips it there. A
 * claim from a LIST ADDRESS (`senderCheck.list`) is never skipped: only a brand a press
 * consented there would be, and a claim the gate still holds under one carries a brand no press gave.
 * A letter held for want of confirmation alone (`unverified` and `held`) is answered by a
 * domain rule a person wrote or pressed too (`personDomainConsentRule`, the wire's `personDecided`), as
 * `senderHasPersonConsentSql` reads it.
 */
function personConsented(index: ConsentIndex, m: EngineMessage, key: string): boolean {
  if (m.senderCheck?.list === true) return false;
  const own = scoped(index, m.mailboxId);
  const named = own.allBySender.get(key) ?? [];
  if (named.some((r) => personConsentRule({ ...r, effect: effectForDestination(r.destination) }, key))) return true;
  if (m.senderCheck?.reason === "impersonation" || !isUnconfirmedHold(m)) return false;
  const domain = domainOfAddress(key);
  const wide = domain === null ? [] : own.allByDomain.get(domain) ?? [];
  return wide.some((r) => personDomainConsentRule({ ...r, effect: effectForDestination(r.destination) }, key));
}

/**
 * THE PERSON SKIP, the server's `personSkipSql` over the mirror: a person consented to the address and
 * the gate would not screen this row's stored verdict ({@link authScreens}), so it would not hold it now.
 */
function personSkip(index: ConsentIndex, m: EngineMessage, key: string): boolean {
  return personConsented(index, m, key) && !authScreens(m.authVerdict);
}

/** The cutoff both halves of the cutline measure from. See {@link ConsentOptions.baselineAt}. */
export function cutlineFor(
  opts: ConsentOptions,
): ScreeningWindow {
  const now = opts.now ?? new Date();
  const raw = opts.baselineAt == null ? null : new Date(opts.baselineAt).getTime();
  /* "All time" is no cutoff, and it is the FIRST test, before the baseline
   * read — mirroring the server (`resolveScreeningCutoff`); the other order
   * would make the mode inert for every account that ever screened anything.
   * `allTime` is a MODE and not only `-Infinity`, because a cutoff is read
   * through a COMPARISON: a row with no instant answered "not recent"
   * against every number, so the mode retired mail the server's own
   * `activeSenderExpr` returns `true` for. `-Infinity` stays for the date
   * arms that do compare; `baselined` still says whether one EXISTS.
   */
  if (opts.screeningScope === "all_time") {
    const baseRaw = raw !== null && Number.isFinite(raw) ? raw : null;
    return { cutoff: -Infinity, baselined: baseRaw !== null, allTime: true };
  }
  const days = opts.dormancyDays ?? DEFAULT_DORMANCY_DAYS;
  // An unparseable stored value is treated as ABSENT, not as epoch 0: a baseline of 1970 would
  // make every message post-cutoff and pin every undecided sender in the queue for ever, which is
  // the loudest possible failure for a value nobody can see. Absent is today's behaviour.
  const baseline = raw !== null && Number.isFinite(raw) ? raw : null;
  const from = baseline ?? now.getTime();
  return { cutoff: from - days * 24 * 60 * 60 * 1000, baselined: baseline !== null, allTime: false };
}

type Cutline = ReturnType<typeof cutlineFor>;
/** The server's admitting arm: no date retires anybody. */
const ADMIT: Cutline = { cutoff: -Infinity, baselined: false, allTime: true };

/**
 * THE CUTLINE A MESSAGE OF `mailboxId` IS JUDGED BY: the account's one cutline without a map, the
 * mailbox's own with one, and {@link ADMIT} for a mailbox the map does not name.
 */
export function cutlineOfMailbox(opts: ConsentOptions): (mailboxId: string | undefined) => Cutline {
  const by = opts.byMailbox;
  if (by === undefined) {
    const one = cutlineFor(opts);
    return () => one;
  }
  const memo = new Map<string, Cutline>();
  return (mailboxId) => {
    if (mailboxId === undefined || !Object.prototype.hasOwnProperty.call(by, mailboxId)) return ADMIT;
    let c = memo.get(mailboxId);
    if (c === undefined) {
      const w = by[mailboxId]!;
      c = cutlineFor({
        ...(opts.now === undefined ? {} : { now: opts.now }),
        dormancyDays: w.dormancyDays, baselineAt: w.baselineAt, screeningScope: w.scope,
      });
      memo.set(mailboxId, c);
    }
    return c;
  };
}

/**
 * ACTIVE if the sender has mail worth a decision today, DORMANT otherwise.
 * Without a baseline: any unread mail (regardless of age — that is exactly
 * where a decision is overdue), or any mail inside `now - dormancyDays`.
 * With one: the unread term narrows to `unread && inside the window`, fixed
 * at `baselineAt - dormancyDays` — pre-cutoff mail cannot resurrect a
 * sender. Sent mail is the user writing. `all_time` reads no date.
 */
export function readSenderActivity(
  messages: readonly EngineMessage[],
  opts: ConsentOptions = {},
  own: ReadonlySet<string> = new Set(),
  /** The rules in force ({@link consentIndex}), for the held claim's person-consent half; absent = none. */
  index: ConsentIndex | null = null,
  hasDecision = (m: EngineMessage) => index !== null && decisionForSender(index, m.from.address, m.mailboxId) !== null,
  cutOf = cutlineOfMailbox(opts),
): Map<string, SenderActivity> {

  const out = new Map<string, SenderActivity>();
  for (const m of messages) {
    if (!KNOWN_FOLDERS.has(m.folder)) continue;
    // A LETTER IN SPAM MAKES NOBODY ACTIVE: the server's `CUTLINE_ACTIVITY_FOLDERS`. It is mail
    // already judged (the provider's Junk folder is mirrored here), so it never brings its
    // sender's old letters back to the gate.
    if (m.folder === SPAM_FOLDER) continue;
    const key = senderKey(m.from.address);
    if (own.has(key)) continue;
    if (out.get(key) === "active") continue;
    // Per message, by its own mailbox's window: active in ANY mailbox is active.
    const skip = index !== null && isHeldClaim(m) && personSkip(index, m, key);
    out.set(key, letterIsActive(m, cutOf(m.mailboxId), opts.firstImportDoneAt, skip, hasDecision) ? "active" : "dormant");
  }
  return out;
}

export interface PlacementInput {
  messages: readonly EngineMessage[];
  live: readonly EngineMessage[];
  index: ConsentIndex;
  opts: ConsentOptions;
  own: ReadonlySet<string>;
  gone: ReadonlySet<string>;
  heldAhead: ReadonlySet<string>;
  routingReviews?: ReadonlySet<string>;
  inUserFolder(message: EngineMessage): boolean;
  isOwnSent(message: EngineMessage): boolean;
  notWaiting(message: EngineMessage, sender: string): boolean;
  decision(message: EngineMessage): Folder | null;
  userFolderDecision(message: EngineMessage): Folder | null;
  placement(message: EngineMessage): Folder | null;
  senderActivity(messages: readonly EngineMessage[]): Map<string, SenderActivity>;
  newestFirst(): readonly EngineMessage[];
  threadEvidence?: typeof counterpartyEvidence;
  cutOf?: ReturnType<typeof cutlineOfMailbox>;
}

/** Use the same History and presentation rules over the store and the device mirror. */
export function partitionMail({
  messages, live, index, opts, own, gone, heldAhead, routingReviews, inUserFolder, isOwnSent, notWaiting,
  decision, userFolderDecision, placement, senderActivity, newestFirst, threadEvidence = counterpartyEvidence, cutOf = cutlineOfMailbox(opts),
}: PlacementInput): ConsentPartition {
  const rulesOnly = opts.rulesOnly === true;
  const activity = rulesOnly ? new Map<string, SenderActivity>() : senderActivity(live);
  // A relay may send its own bills as well as other people's documents. Identify
  // mixed addresses before placing any letter, regardless of the mirror's order.
  const shares = new Set<string>();
  const relays = new Set<string>();
  if (!rulesOnly) {
    for (const m of live) {
      if (!UNDECIDED_RESIDENCES.has(m.folder)) continue;
      if (!isRelayShare(m.from.address, m.from.name, m.subject, m.snippet)) continue;
      shares.add(m.id);
      relays.add(senderKey(m.from.address));
    }
  }
  const heldClaim = sendersWithAHeldClaim(live, cutOf, index, opts.firstImportDoneAt);
  /* A CONVERSATION THE PERSON TOOK PART IN (owner, 21 Dec 2026): per thread, whom a letter they wrote on
     it names — their Sent mail only, the folder no stranger writes into (a From header is anybody's). */
  const wroteTo = new Map<string, Set<string>>();
  if (!rulesOnly) {
    for (const m of messages) {
      if (!m.threadId || !isOwnSent(m)) continue;
      const named = wroteTo.get(m.threadId) ?? new Set<string>();
      for (const r of [...(m.to ?? []), ...(m.cc ?? [])]) if (r?.address) named.add(senderKey(r.address));
      wroteTo.set(m.threadId, named);
    }
  }
  /** A removed mailbox's letters held at the gate, which no thread rescues into a pile. */
  const goneHeld = new Set<string>();

  const placeOf = new Map<string, Folder | null>();
  /** Messages whose sender is consented, by thread — the anchor the thread rule uses. */
  const consentedByThread = new Map<string, EngineMessage>();
  const historyIds = new Set<string>();
  const consentedSenders = new Set<string>();
  const activeUndecided = new Set<string>();
  const dormantUndecided = new Set<string>();
  const retiredDecided = new Set<string>();
  const askedHeld = new Set<string>();
  const sentKeptInFolder = new Set<string>();
  /** Outbound mail written before its mailbox's cutline: the backlog the baseline says is finished (see below). */
  const beforeSentCut = (m: EngineMessage): boolean => {
    if (rulesOnly || isResurfaced(m)) return false;
    const ms = messageMs(m);
    return ms !== null && ms < cutOf(m.mailboxId).cutoff;
  };

  for (const m of messages) {
    /**
     * OUTBOUND MAIL MEETS THE SAME CUTLINE AS INBOUND MAIL. A folder outside the presented set is either one of the
     * user's own folders (the lens branch below) or the mailbox's Sent folder ({@link isOwnSent}, a positive test on
     * the path); a row that is neither keeps its own place and presents under its folder. Sent rows ARE presented —
     * the Ohbox's "Earlier" is a history of what the reader has finished with, and half of every conversation is what
     * they wrote. This branch used to exempt outbound mail from the cutline entirely (`placeOf.set(m.id, m.folder);
     * continue;`), which on a mailbox with years of Sent mail poured the whole backlog into "Earlier" — the "1,847
     * unread" arrival state this product refuses, wearing a different label.
     */

    /**
     * With no sender to weigh (the user is never a stranger to themselves) the cutline reduces to its date half: mail
     * written before the line is part of the backlog the baseline says is finished, and it is History.
     */

    /*
     * Two deliberate exceptions, and the handoff. A RESURFACED row keeps its place — its only
     * home is the Ohbox's pinned group, and filing it in History would orphan a message the
     * user just asked to see. A row with NO instant is never assumed historical: {@link
     * messageMs} answers `null` only when neither the header nor the arrival is readable, and a
     * row nobody can place in time has not been shown to be finished with. The thread rule then
     * applies unchanged, which is why outbound mail routes through `historyIds` rather than
     * being filed directly: a pre-cutline reply on a thread holding consented mail follows its
     * thread, so the user's own half of a conversation is never in History alone.
     */
    if (!KNOWN_FOLDERS.has(m.folder)) {
      /**
       * FOLDER-FILED MAIL — the lens branch (spec §16.5), only while folders are on. A message in one of the user's
       * OWN folders is FILED: somebody put it there, and an explicit placement is already an answer (the rule
       * `UNDECIDED_RESIDENCES` states for the organized folders). It always KEEPS ITS PLACE — the folder view must
       * show everything the server holds there, and a null place would delete rows from a folder's own list. History
       * reads it as a LENS, never a move: the old-and-read slice from never-screened senders joins `historyIds` while
       * `placeOf` stays the folder, so the row presents in both. Unread mail never joins (History is read-only by
       * construction), a decided sender's mail never joins, the user's own mail never joins; the thread rule below
       * still applies.
       */

      /*
       * With the flag OFF `userFolders` is empty and every row falls through to the branch
       * below, byte-for-byte the pre-feature partition — which is why {@link isOwnSent} had to
       * stop being a negative test: with the flag off nothing here tells `Promotions` from
       * `Sent`, so the Ohbox's own-sent union claimed the mailbox's whole folder tree.
       * `placeOf` is unaffected either way; what the Ohbox does with the row is not this
       * partition's decision to make.
       */
      if (inUserFolder(m)) {
        placeOf.set(m.id, m.folder);
        /* The mailbox's recorded Sent folder, announced as a user folder ('Envoyés'): the Sent cut
           below, read as the lens. History holds the old letters and the folder keeps them; the
           Ohbox's own-sent union leaves them out (`sentInHistory`). */
        if (isOwnSent(m)) {
          if (beforeSentCut(m)) { historyIds.add(m.id); sentKeptInFolder.add(m.id); }
          continue;
        }
        const key = senderKey(m.from.address);
        if (!own.has(key) && !m.unread && !isResurfaced(m)) {
          const decided = userFolderDecision(m);
          const ms = messageMs(m);
          if (!rulesOnly && decided === null && ms !== null && ms < cutOf(m.mailboxId).cutoff) historyIds.add(m.id);
        }
        continue;
      }
      if (beforeSentCut(m)) {
        placeOf.set(m.id, null);
        historyIds.add(m.id);
      } else {
        placeOf.set(m.id, m.folder);
      }
      continue;
    }

    const key = senderKey(m.from.address);
    const ours = own.has(key);
    const removed = gone.has(m.mailboxId);
    const standing = ours ? null : decision(m);
    if (!removed && standing !== null && isConsentingDestination(standing)) consentedSenders.add(key);

    // Avoid rule and body lookups for rows that never enter screening.
    const screen = !ours && !isResurfaced(m) && UNDECIDED_RESIDENCES.has(m.folder);
    const placed = screen ? placement(m) : null;
    const active = activity.get(key) === "active";
    const askStore = screen && !removed && standing === null && placed === null && (rulesOnly || active);
    /* A letter the mailbox keeps in the INBOX stays there. Moving a held one is the server's, whose release reads
       what this copy cannot (the letter's list headers, the stored advice), within the hour; until it has answered
       for the letter, `notWaiting` says whether a surface shows it. */
    const conversation = screen && standing === null && placed === null && !!m.threadId
      && m.folder !== "ohmail/Screener" && wroteTo.get(m.threadId)?.has(key) === true && !authScreens(m.authVerdict);
    const asked = screen && m.folder === "ohmail/Screener" && scoped(index, m.mailboxId).asked.has(key);
    const result = decideScreener({
      letter: m, window: cutOf(m.mailboxId), imports: opts.firstImportDoneAt, rulesOnly,
      own: ours, gone: removed, active, standing, placed,
      share: shares.has(m.id), relay: relays.has(key), heldClaim: heldClaim.has(key),
      review: routingReviews?.has(m.id) === true,
      personSkip: screen && isHeldClaim(m) && personSkip(index, m, key),
      notWaiting: askStore && notWaiting(m, key), heldAhead: heldAhead.has(key), asked, conversation,
    });
    if (asked && result.place === "ohmail/Screener") askedHeld.add(m.id);
    placeOf.set(m.id, result.place);
    if (!screen) continue;
    if (result.place === null) {
      historyIds.add(m.id);
      if (removed && m.folder === "ohmail/Screener") goneHeld.add(m.id);
    }
    if (result.retired) retiredDecided.add(key);
    if (result.count === "active") activeUndecided.add(key);
    if (result.count === "dormant") dormantUndecided.add(key);

    // The thread anchor is the newest message from a CONSENTED sender, wherever it presents.
    const place = result.place;
    if (m.threadId && place !== null && consentedSenders.has(key)
        && isConsentingDestination(place)) {
      const held = consentedByThread.get(m.threadId);
      if (!held || byDateDesc(m, held) < 0) consentedByThread.set(m.threadId, m);
    }
  }

  /**
   * THE THREAD RULE. A conversation is one thing: if a consented sender and a never-screened sender both wrote on a
   * thread, splitting it across the Ohbox and History hides half a conversation in a place nobody looks — with the
   * hidden half decided by which participant happens to be dormant. So a thread holding any consented mail presents
   * ENTIRELY where that mail lives, anchored on the thread's most recent consented message. Nothing physical moves;
   * this is the same presentation filter as everything else in this file. It deliberately does NOT rescue
   * Screener-placed messages: the Screener is a per-sender decision queue, not a place, and pulling a sender out
   * because they replied on a consented thread would skip the decision the queue exists to ask. That sender keeps
   * their row; only their History mail follows the thread.
   */

  /**
   * The join itself has to be corroborated. `threadId` is the header chain, and In-Reply-To/References are the
   * sender's own writing: a stranger naming a Message-ID this mailbox holds joins that conversation, and the rescue
   * would carry their first message into the consented pile — a first-contact decision skipped by a header. So the
   * account's OWN outbound on the thread must name the sender: `we_wrote` is the only class that can corroborate,
   * because the placed row is the sender's writing and "they wrote to us" would corroborate itself
   * (`@trafficflow/core/sender-headers`). The stated cost: a stranger's reply on a consented thread the user has not
   * answered stays in History until they do — the recoverable direction, since an unrescued row is in a list while an
   * admitted one skipped the queue.
   */
  if (consentedByThread.size > 0) {
    const onThread = new Map<string, CounterpartyMessage[]>();
    for (const m of messages) {
      if (!m.threadId || !consentedByThread.has(m.threadId)) continue;
      const list = onThread.get(m.threadId) ?? [];
      if (list.length === 0) onThread.set(m.threadId, list);
      list.push({
        ownAuthored: isOwnSent(m),
        from: m.from?.address,
        // The wire's `MessageDTO.authVerdict`; absent (a server older than the field) is `null`,
        // "nobody asked" — the permissive member, never "the provider said it was fine".
        authVerdict: m.authVerdict ?? null,
        recipients: [...(m.to ?? []), ...(m.cc ?? [])].map((w) => w?.address),
      });
    }
    const ourRecordOn = new Map<string, Map<string, CounterpartyEvidence>>();
    for (const [threadId, list] of onThread) ourRecordOn.set(threadId, threadEvidence(list));

    for (const m of messages) {
      if (!historyIds.has(m.id) || !m.threadId || goneHeld.has(m.id)) continue;
      const anchor = consentedByThread.get(m.threadId);
      if (!anchor) continue;
      /* The account's OWN mail is not an admission of anybody: this rescue keeps the user's own
         half of a conversation out of History, and it is our own writing by construction. Only a
         stranger's row needs the corroboration. */
      const key = senderKey(m.from.address);
      const ours = isOwnSent(m) || own.has(key);
      if (!ours && ourRecordOn.get(m.threadId)?.get(key) !== "we_wrote") continue;
      const anchorPlace = placeOf.get(anchor.id);
      if (anchorPlace === null || anchorPlace === undefined) continue;
      /* AN OWN-SENT ROW IS RESCUED TO ITS OWN FOLDER, NEVER TO THE ANCHOR'S.
       *
       * The rescue exists so a conversation is not split, and for inbound mail "not split" means
       * "wherever the consented half is". For OUTBOUND mail it cannot: the anchor's place may be
       * `ohmail/Reads` or `ohmail/Receipts`, and re-homing a sent row there would put the user's
       * own mail into a reading stream — the piles group by folder, so the row would be counted
       * and rendered as an issue in Reads. Keeping its own folder presents it in "Earlier" when
       * that folder is the mailbox's Sent folder ({@link isOwnSent}), which is the one place
       * outbound mail belongs and is on the same screen as the thread it answers.
       */
      placeOf.set(m.id, KNOWN_FOLDERS.has(m.folder) ? anchorPlace : m.folder);
      historyIds.delete(m.id);
    }
  }

  // Filtered from the shared per-version order rather than sorted here: History is the one
  // subset that can be nearly the whole mirror, so its own sort was a second whole-mirror
  // sort on every bump (`messagesByDateDesc` carries the identical-order argument).
  const history = newestFirst().filter((m) => historyIds.has(m.id));

  return {
    placeOf,
    history,
    activity,
    retiredDecided,
    askedHeld,
    sentInHistory: new Set([...sentKeptInFolder].filter((id) => historyIds.has(id))),
    counts: {
      consentedSenders: consentedSenders.size,
      activeUndecidedSenders: activeUndecided.size,
      dormantUndecidedSenders: dormantUndecided.size,
      historyMessages: history.length,
    },
  };
}

function senderKey(address: string): string {
  return address.trim().toLowerCase();
}

export function domainOfAddress(address: string): string | null {
  const at = address.lastIndexOf("@");
  return at < 0 || at === address.length - 1 ? null : address.slice(at + 1).trim().toLowerCase();
}

function byDateDesc(a: EngineMessage, b: EngineMessage): number {
  const at = a.date ? new Date(a.date).getTime() : 0;
  const bt = b.date ? new Date(b.date).getTime() : 0;
  if (at !== bt) return bt - at;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
