"use client";

/**
 * Changing a sender's screening from anywhere. `POST /screener/:id` carries the DESTINATION and
 * resolves only mail still held at `ohmail/Screener`: a waiting sender is decided through it (held
 * mail filed and a rule promoted in one transaction); a sender past the gate would 404, so their
 * mail moves with `move` and the rule is written with `rule_create` (the old composed `move`s raced
 * `decide` and produced promoted rules pointing at INBOX). `scope: "domain"` widens both halves.
 * Making the rule is the DEFAULT; move-only is the opt-out. "Apply to all previous" belongs to the
 * server (`applyRetro` → the worker's resumable `ruleRetroPass`), which alone moves a rule's
 * backlog; the client moves mail only where the move IS the instruction. Pure: returns mutations.
 */
import { isRelayShare } from "@trafficflow/core/sender-headers";
import { isOrganizedFolder } from "@trafficflow/core/destinations";
import type { UnsubscribeClaim } from "@ohmail/client-engine";
import type { EngineMessage, EngineMutation, Folder, RuleEntity as RuleDTO } from "@ohmail/wire";
import {
  FOLDER_OF_VIEW,
  consentIndex,
  decidedDestination,
  folderLeaf,
  isOwnSent,
  isPersonsOwnFolder,
  mailboxProfiles,
  oneRowPerKey,
  ownRuleAddresses,
  pressedAddressWrites,
  pressLadder,
  pressOverTwins,
  PRESS_VISIBLE_ROWS,
  retroPassWouldMove,
  retroWalkWouldMove,
  ruleTwins,
  rulesList,
  screenerWaitingOf,
  senderKey,
  threadOf,
  twinWinner,
  type EntityReader,
  type MutationStatus,
  type PressForecast,
  type PressResolution,
  type ReleaseIntent,
  ruleMatchKey,
} from "@ohmail/client-engine";
import type { DecisionDestination } from "../screener/decision.js";
import { displayNameKey } from "../text/label-key.js";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import { heldSortMs } from "@trafficflow/core/consent-placement";
import { ruleMatchesSender } from "./sender-audit.js";
import { browserOffline, queuedWaitOf, type QueuedWait } from "./queued-sentence.js";

/** The five places a sender's mail can be screened to — the DecisionBar's own vocabulary. */
export type ScreeningDest = DecisionDestination;

export const SCREENING_DESTS: ScreeningDest[] = ["ohbox", "reads", "receipts", "screened", "spam"];

/**
 * The mapping that must not slip: which destinations ride the endpoint's
 * `no`. `decision` is the CONSENT — admit or refuse — and `dest` is the
 * filing address; both travel, and the server refuses a body where they
 * disagree (400), so this map is what keeps the sheet from writing one. It
 * was once caught shipping "yes unless screened", which made "Mark spam"
 * file that sender into the Ohbox and promote a rule sending future mail
 * there. `unsubscribes` below is computed from it, so a change here moves
 * both the wire body and the sentence the sheet shows before the click.
 */
export const DECISION_OF_DEST: Record<ScreeningDest, "yes" | "no"> = {
  ohbox: "yes",
  reads: "yes",
  receipts: "yes",
  screened: "no",
  spam: "no",
};

/**
 * WHOSE MAIL A CHOICE IS ABOUT.
 *
 * The case that forces it is `no-reply-kbdtwjmegmd_he…@x.com` — a per-send address from a
 * sender the reader experiences as one list, which nobody would ever rule on individually. `domain` widens both
 * halves of a decision at once: the mail that moves AND, when the sender is still waiting, the
 * `kind` of the rule the server promotes.
 */
export type ScreeningScope = "sender" | "domain";

export function screeningOrganizerCopy(organizer: { name: string | null; nobody?: boolean }) {
  if (organizer.nobody) return { key: "orgNobody" } as const;
  return organizer.name
    ? ({ key: "orgPending", values: { name: organizer.name } } as const)
    : ({ key: "orgPendingUnnamed" } as const);
}

/**
 * Whether "also apply it to my existing mail" is on when the sheet opens — it is. The requirement
 * is about the DEFAULT: an opt-in would have changed nothing about managing a mailbox. The server
 * agrees (absent `applyRetro` is `true`) and the surface sends the value explicitly anyway, so what
 * ships is decided here in one line. The prerequisite is checked, not assumed: a default that
 * creates rules is only safe behind a surface that can take them back — the rule list (`packages/app-logic/src/press/rule-list.ts`) is rendered by
 * `RulesSettings.tsx` with `onRevoke`/`onRetarget` (`test/rules-surface.test.ts`). Revoking does NOT
 * move mail back, which is why the way back offered here is the count and the opt-out BEFORE the
 * click.
 */
export const RETRO_DEFAULT_ON = true;

/**
 * How many messages a press that IS the instruction (a move with no rule, a subject sheet's "File
 * these to …") moves itself, newest first. A rule's backlog is never this: the server pass owns it
 * (see `planScreeningChange`). Each move is its own request on the account's write lock, so past
 * what a screen can show one buys nothing visible; uncapped, a domain scope fired thousands.
 */
export const RETRO_VISIBLE_MOVES = PRESS_VISIBLE_ROWS;

/** One scope's worth of facts. The sheet renders whichever the user has chosen. */
export interface ScreeningSubject {
  /** Every message the mirror holds for this subject, across all folders. */
  messages: EngineMessage[];
  /** Where the lists show that mail ({@link senderScreening}'s `placeOf`), or null when spread. */
  current: ScreeningPlace | null;
  /**
   * WHERE THEIR MAIL GOES — the sheet's mark. With a decision, its pile (`decidedDestination` for
   * an address; the winning domain rule for a domain), never {@link current}: letters an older rule
   * filed stay where they are. With none, the one place the lists show them, as before.
   */
  ruled: ScreeningDest | null;
  /** Each place the lists show that mail in, with how many — most first. */
  places: Array<{ place: ScreeningPlace; count: number }>;
  /** Still waiting: the ONLY state `POST /screener/:id` will resolve. */
  waiting: boolean;
  /** The representative message id that endpoint takes (the newest held one). */
  representativeId: string | null;
  /** How many distinct addresses this subject covers — 1 for `sender`, N for `domain`. */
  senders: number;
  /** Of those, the addresses with at least one message in a place the sheet counts. */
  placedSenders: number;
  /**
   * With a decision, the rows the lists show anywhere but its place — newest first, the rows the
   * sheet asks the server WHY about (`stayedFor`). Empty without one. Absent reads as empty.
   */
  elsewhere?: Array<{ id: string; place: ScreeningPlace }>;
}

export interface SenderScreening {
  relay?: true;
  /** The address, case-folded — the same key the selectors and the server group by. */
  key: string;
  address: string;
  /**
   * The part after the `@`, lower-cased, or `""` for an address that has none.
   *
   * Empty means the domain scope must not be OFFERED: `decide` refuses it with a 400, because
   * an empty `match` on a `kind:'domain'` row is compared against
   * `split_part(lower(from_address), '@', 2)` — also `""` for any other malformed address — so
   * one such rule would quietly rule on all of them.
   */
  domain: string;
  name: string | null;
  /** Every message the mirror holds from this sender, across all folders. */
  messages: EngineMessage[];
  /** Where the lists show their mail, or null when it is spread across more than one view. */
  current: ScreeningPlace | null;
  /** Still waiting: the ONLY state `POST /screener/:id` will resolve. */
  waiting: boolean;
  /** The representative message id that endpoint takes (the newest held one). */
  representativeId: string | null;
  /** The same four facts for each scope — `sender` mirrors the four fields above. */
  scopes: Record<ScreeningScope, ScreeningSubject>;
  /**
   * THE ENABLED RULES THE MIRROR ALREADY HOLDS FOR THIS SUBJECT.
   *
   * Read here rather than in the planner so the planner stays a pure function of its argument
   * and the sheet's preview cannot compute a different answer from the dispatch. Only rules
   * that would be THE SAME RULE the sheet is about to write — an exact `sender` match on the
   * address, or an exact `domain` match on the domain, by `sender-audit.ts#ruleMatchesSender`,
   * which is the client's copy of `core/src/rules.ts#matches`. Disabled rules are excluded:
   * a paused rule sorts nothing, so it is not a reason to withhold a working one.
   */
  rules: RuleDTO[];
  /**
   * THE STORE'S QUEUE SAYS A SCREEN-OUT OF THIS ADDRESS FILES THE LETTERS CLAIMING `brand` ALONE and
   * writes no rule (a list the person let in, mail 0150). Absent: the screen-out is the address's.
   */
  listClaims?: { brand: string };
}

/**
 * A place the lists show mail in: a pile, the gate, History (`placeOf` answers `null`), or a folder
 * the person made ({@link ownFolderPlace}) — where another mail app filed it and the rule's pass
 * leaves it. Trash, Junk and Sent are no place: the sheet counts none of them.
 */
export type ScreeningPlace = ScreeningDest | "screener" | "history" | `folder:${string}`;

/**
 * A folder the person made, as a place: keyed by its mailbox AND its path, because two mailboxes
 * can each have a `Fixture` and those are two places. {@link ownFolderOf} reads both back.
 */
export const ownFolderPlace = (mailboxId: string, folder: string): ScreeningPlace =>
  `folder:${mailboxId}|${folder}`;
export function ownFolderOf(p: ScreeningPlace): { mailboxId: string; path: string } | null {
  if (!p.startsWith("folder:")) return null;
  const bar = p.indexOf("|");
  return { mailboxId: p.slice(7, bar), path: p.slice(bar + 1) };
}

/**
 * A folder place's name: its leaf, or its last two segments when another place shown beside it has
 * the same leaf under a different path ("Work/Fixture", "Home/Fixture") — in the same mailbox or
 * another. Two paths that read the same at two segments ANYWHERE ("North/Work/Fixture",
 * "South/Work/Fixture") show their full path. When a place in ANOTHER mailbox still reads the same,
 * `inMailbox` adds this one's mailbox label ("Fixture (Work)"); it returns the name unchanged for a
 * mailbox with no label, and the address is never used.
 */
export function ownFolderName(
  place: { mailboxId: string; path: string },
  among: readonly ScreeningPlace[],
  inMailbox?: (name: string, mailboxId: string) => string,
): string {
  const folders = among.map(ownFolderOf).filter((o): o is { mailboxId: string; path: string } => o !== null);
  const twoOf = (path: string) => path.split("/").filter(Boolean).slice(-2).join("/");
  // One branch across mailboxes when spellings read alike; within a mailbox only the exact path is the same branch.
  const sameBranch = (f: { mailboxId: string; path: string }, o: { mailboxId: string; path: string }) =>
    f.mailboxId === o.mailboxId ? f.path === o.path : displayNameKey(f.path) === displayNameKey(o.path);
  const nameOf = (o: { mailboxId: string; path: string }): string => {
    const leaf = folderLeaf(o.path);
    const others = folders.filter(
      (f) => !sameBranch(f, o) && displayNameKey(folderLeaf(f.path)) === displayNameKey(leaf),
    );
    if (others.length === 0) return leaf;
    const two = twoOf(o.path);
    return others.some((f) => displayNameKey(twoOf(f.path)) === displayNameKey(two)) ? o.path : two;
  };
  const name = nameOf(place);
  const leaf = displayNameKey(folderLeaf(place.path));
  const twin = folders.some(
    (o) =>
      o.mailboxId !== place.mailboxId &&
      displayNameKey(folderLeaf(o.path)) === leaf &&
      displayNameKey(nameOf(o)) === displayNameKey(name),
  );
  return twin && inMailbox ? inMailbox(name, place.mailboxId) : name;
}

/** Only a pile is a rule's place: the gate, History and a folder the person made are not. */
const isPile = (p: ScreeningPlace | null): p is ScreeningDest =>
  p !== null && p !== "screener" && p !== "history" && ownFolderOf(p) === null;

/** How many of the subject's messages the sheet counts: the sum of its places, never the mirror's row count. */
export const countedOf = (s: Pick<ScreeningSubject, "places">): number =>
  s.places.reduce((n, p) => n + p.count, 0);

const DEST_OF_FOLDER = new Map<Folder, ScreeningDest | "screener">([
  [FOLDER_OF_VIEW.ohbox, "ohbox"],
  [FOLDER_OF_VIEW.reads, "reads"],
  [FOLDER_OF_VIEW.receipts, "receipts"],
  [FOLDER_OF_VIEW.screened, "screened"],
  [FOLDER_OF_VIEW.spam, "spam"],
  [FOLDER_OF_VIEW.screener, "screener"],
]);

export interface ScreeningMailboxScope {
  /** Contact cards include the seed mailbox and the sibling folders a sender rule can move. */
  readonly mailbox?: "seed" | "rule-covered";
  readonly mailboxIds?: ReadonlySet<string>;
}

/** THE LETTER'S HEADER AUDIENCE, surviving lists only: an older letter may omit one list entirely. */
export function headerRecipients(m: Pick<EngineMessage, "to" | "cc">) {
  return [...(m.to ?? []), ...(m.cc ?? [])];
}

/**
 * Read a sender in the seed message's account, starting from any of their messages. Every list stamps `data-id`
 * with a message id, and the Screener's row id is its representative message id, so one lookup
 * serves every view. The address override (contact chips): a recipient chip opens Screener settings
 * for THE CHIP'S address — a To/Cc person, not the sender — and `address` is how that reaches this
 * one lookup. The seed message still anchors everything and supplies the display name; the SUBJECT
 * of every fact becomes the override. Absent, the shipped behaviour. A recipient with no mail in
 * the mirror is a real subject: zero messages shown, and the rule still decides their future mail.
 */
export function senderScreening(
  reader: EntityReader,
  messageId: string,
  address?: string,
  /** The shell's consent partition: where each message is SHOWN. Absent, the filed folder. */
  placeOf?: ReadonlyMap<string, Folder | null>,
  /** The rules a press plans over (`pressRules`); absent, the local rows. */
  over?: readonly RuleDTO[],
  options?: ScreeningMailboxScope & {
    /** The letters explicitly named by a Move that leaves the Screener alone. */
    readonly messages?: readonly EngineMessage[];
    /** The account's own addresses: "everyone at" a domain never means the person's own mail. */
    readonly ownAddresses?: readonly string[];
  },
): SenderScreening | null {
  const seed = reader.get<EngineMessage>("message", messageId);
  if (!seed) return null;
  const subjectAddress = address ?? seed.from.address;
  const key = senderKey(subjectAddress);
  const relay =
    key === senderKey(seed.from.address) &&
    isRelayShare(seed.from.address, seed.from.name, seed.subject, seed.snippet);
  const domain = relay ? "" : domainOf(subjectAddress);

  // One pass for both scopes. The sheet reads the mirror, and a letter Move supplies its selection.
  const mine: EngineMessage[] = [];
  const theirs: EngineMessage[] = [];
  const self = new Set((options?.ownAddresses ?? []).map(senderKey));
  for (const m of options?.messages ?? reader.list<EngineMessage>("message")) {
    if (
      m.accountId !== seed.accountId ||
      (options?.mailboxIds !== undefined && !options.mailboxIds.has(m.mailboxId)) ||
      (m.mailboxId !== seed.mailboxId &&
        (options?.mailbox === "seed" ||
          (options?.mailbox === "rule-covered" && !isOrganizedFolder(m.physicalFolder ?? m.folder))))
    )
      continue;
    const k = senderKey(m.from.address);
    // `domain !== ""` guards the malformed-address case: without it every address with no `@`
    // would be grouped with every other one under the empty domain.
    const inDomain = domain !== "" && domainOf(m.from.address) === domain && !self.has(k);
    if (k !== key && !inDomain) continue;
    if (relay ? m.id !== seed.id : isRelayShare(m.from.address, m.from.name, m.subject, m.snippet)) continue;
    if (k === key) mine.push(m);
    if (inDomain) theirs.push(m);
  }
  // The queue's clock as a number; a date STRING cannot compare instants (a missing date, another
  // offset). Both sorts order the SAME letters, so one cache per call: a letter is asked once.
  // `undefined` is not an answer, so a stored zero or -Infinity is still a hit.
  const instants = new Map<EngineMessage, number>();
  const heldTimeOf = (m: EngineMessage): number => {
    const seen = instants.get(m);
    if (seen !== undefined) return seen;
    const ms = heldSortMs(m) ?? -Infinity;
    instants.set(m, ms);
    return ms;
  };
  const byDateDesc = (a: EngineMessage, b: EngineMessage) =>
    heldTimeOf(a) === heldTimeOf(b) ? 0 : heldTimeOf(a) > heldTimeOf(b) ? -1 : 1;
  mine.sort(byDateDesc);
  theirs.sort(byDateDesc);

  const all = over ?? rulesList(reader);
  const rules = relay ? [] : all.filter((r) => r.enabled && ruleMatchesSender(r, subjectAddress));
  // Per mailbox, as the lists judge it: a mailbox this install reads is decided by its organizer.
  const index = consentIndex(rulesList(reader), mailboxProfiles(reader));
  // A sibling's held mail contributes to the card's counts. Only the open mailbox can supply its decision.
  const gateMailbox = options?.mailbox === "rule-covered" ? seed.mailboxId : undefined;
  const sender = subjectOf(
    mine,
    placeOf,
    relay ? null : decidedDestination(index, subjectAddress, seed.mailboxId),
    gateMailbox,
  );
  // The chip's display name, from the seed message's own entries: the sender's when the
  // override IS the sender (or there is none), else whatever the To/Cc entry wrote — the same
  // spelling the chip's face wore. Null for an address the seed does not carry.
  const name =
    senderKey(seed.from.address) === key
      ? seed.from.name
      : (headerRecipients(seed).find((r) => senderKey(r.address) === key)?.name ?? null);
  const alone =
    screenerWaitingOf(reader)?.senders.some((r) => r.claimsOnly === true && senderKey(r.address) === key) ===
    true;
  const brand = alone
    ? (mine.find((m) => m.senderCheck?.reason === "impersonation")?.senderCheck?.brand ?? "")
    : "";
  return {
    key,
    address: subjectAddress,
    ...(relay ? { relay: true } : {}),
    domain,
    name,
    messages: sender.messages,
    current: sender.current,
    waiting: sender.waiting,
    representativeId: sender.representativeId,
    // With no domain there is nothing to widen to, so the domain subject IS the sender subject
    // and `SenderMenu` refuses to offer the switch. It is never a silently-empty second option.
    scopes: {
      sender,
      domain:
        domain === ""
          ? sender
          : subjectOf(
              theirs,
              placeOf,
              twinWinner(ruleTwins(rules, "domain", domain))?.destination ?? null,
              gateMailbox,
              { key, ruled: ownRuleAddresses(all) },
            ),
    },
    rules,
    ...(brand !== "" ? { listClaims: { brand } } : {}),
  };
}

/**
 * IS THE SHEET'S SUBJECT THE ACCOUNT ITSELF — one of its own addresses, or the sender of its own
 * Sent copy where no chip names somebody else. The sheet offers no Screening press about it: a rule
 * on our own address is refused by the server (`own_address`).
 */
export function isOwnSubject(
  reader: EntityReader,
  messageId: string,
  address: string | undefined,
  ownAddresses: readonly string[],
): boolean {
  const seed = reader.get<EngineMessage>("message", messageId);
  if (!seed) return false;
  const subject = senderKey(address ?? seed.from.address);
  if (ownAddresses.some((a) => senderKey(a) === subject)) return true;
  return address === undefined && isOwnSent(seed);
}

/**
 * WHAT A MOVE PRESS ON A ROW MOVES. A row is its conversation's newest letter; where that letter is
 * our own and the conversation holds letters from other people, the press is about theirs, which
 * move under their senders' rules while our Sent copies stay in Sent. Our letter with nobody
 * else's beside it is moved as itself (the caller writes no rule for it). Oldest first.
 */
export function moveSubjectIds(
  reader: EntityReader,
  messageId: string,
  ownAddresses: readonly string[],
): string[] {
  if (!isOwnSubject(reader, messageId, undefined, ownAddresses)) return [messageId];
  const received = threadOf(reader, messageId)
    .filter((m) => !isOwnSubject(reader, m.id, undefined, ownAddresses))
    .map((m) => m.id);
  return received.length > 0 ? received : [messageId];
}

/** Did the server refuse a rule or a decision of this press as being about our own address? Said
 *  only where the press moved nothing; otherwise the sentence that says what moved stands. */
export const refusedAsOwnAddress = (results: readonly { error?: { code: string | null } }[]): boolean =>
  results.some((r) => r.error?.code === "own_address");

/** The `match` a rule at this scope carries — normalized ONCE, for the overlay and the wire. */
export function ruleMatchOf(s: SenderScreening, scope: ScreeningScope): string {
  return scope === "domain" ? s.domain : s.address.trim().toLowerCase();
}

/** The part after the `@`, lower-cased — the server's `domainOf`, on the client. */
export function domainOf(address: string): string {
  const at = address.indexOf("@");
  return at >= 0
    ? address
        .slice(at + 1)
        .trim()
        .toLowerCase()
    : "";
}

/** The pile a decision files into, or null for the gate or a folder of the person's own. */
function pileOf(folder: Folder): ScreeningDest | null {
  const place = DEST_OF_FOLDER.get(canonicalDestination(folder) as Folder);
  return place === undefined || place === "screener" ? null : place;
}

/**
 * The four facts the sheet renders, plus the sender count, for one already-sorted message set.
 * `current` is where the LISTS show the mail — a rule's placement, History — never the filed
 * folder when the two differ; `waiting` and the representative stay physical, the decide's door.
 */
function subjectOf(
  messages: EngineMessage[],
  placeOf: ReadonlyMap<string, Folder | null> | undefined,
  decided: Folder | null,
  gateMailbox?: string,
  /**
   * AT A WHOLE DOMAIN, WHOSE WAITING LETTER SPEAKS FOR IT: the sheet's own address first, else somebody with no rule
   * of their own. Whoever has one, "ask me again" included, keeps waiting by it, so they alone make nobody wait here.
   */
  whole?: { key: string; ruled: ReadonlySet<string> },
): ScreeningSubject {
  const shown = (m: EngineMessage): ScreeningPlace | undefined => {
    const place = placeOf?.has(m.id) ? placeOf.get(m.id)! : m.folder;
    if (place === null) return "history";
    return (
      DEST_OF_FOLDER.get(canonicalDestination(place) as Folder) ??
      (isPersonsOwnFolder(place, m.mailboxId) ? ownFolderPlace(m.mailboxId, place) : undefined)
    );
  };
  const counts = new Map<ScreeningPlace, number>();
  for (const m of messages) {
    const p = shown(m);
    if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const speaks = (m: EngineMessage): boolean =>
    whole === undefined ||
    senderKey(m.from.address) === whole.key ||
    !whole.ruled.has(senderKey(m.from.address));
  const held = messages.filter(
    (m) =>
      m.folder === FOLDER_OF_VIEW.screener &&
      (gateMailbox === undefined || m.mailboxId === gateMailbox) &&
      speaks(m),
  );
  const current = counts.size === 1 ? [...counts.keys()][0]! : null;
  const ruled = decided === null ? (isPile(current) ? current : null) : pileOf(decided);
  const elsewhere: Array<{ id: string; place: ScreeningPlace }> = [];
  if (ruled !== null) {
    for (const m of messages) {
      const p = shown(m);
      if (p && p !== ruled) elsewhere.push({ id: m.id, place: p });
    }
  }
  return {
    messages,
    current,
    ruled,
    elsewhere,
    places: [...counts].map(([place, count]) => ({ place, count })).sort((a, b) => b.count - a.count),
    waiting: held.length > 0,
    // The newest HELD message, because `POST /screener/:id` resolves `:id` against held mail
    // only. Under domain scope that may belong to a different address than the one clicked —
    // which is correct: the server reads the representative's DOMAIN and rules on that.
    representativeId: (held.find((m) => senderKey(m.from.address) === whole?.key) ?? held[0])?.id ?? null,
    senders: new Set(messages.map((m) => senderKey(m.from.address))).size,
    // The chip counts what the split counts: an address with no message in any place is no sender here.
    placedSenders: new Set(
      messages.filter((m) => shown(m) !== undefined).map((m) => senderKey(m.from.address)),
    ).size,
  };
}

/**
 * What this did to the rule for this subject. Five states, because the
 * sheet says a different true sentence for each:
 *  · `promoted`   — `POST /screener/:id` wrote it as part of the decision.
 *  · `created`    — `POST /rules` wrote a new one (the past-the-gate default).
 *  · `retargeted` — the rule that decides pointed somewhere else, and every
 *                   rule for exactly this subject that did was PATCHed.
 *  · `already`    — the rule that decides already files their mail there.
 *  · `none`       — the user opted out; the move is all that happens.
 */
export type ScreeningRuleState = "promoted" | "created" | "retargeted" | "already" | "none";

/** What a plan may carry: every mutation but a `move`, which the type refuses. */
export type PlanMutation = Exclude<EngineMutation, { kind: "move" }>;
/** A press's move, asked of its forecast through {@link movesAtLanding}. */
export type PressMove = Extract<EngineMutation, { kind: "move" }>;

export interface ScreeningPlan {
  relay?: true;
  /**
   * The ladder and the decide, in dispatch order — never a `move`: the type refuses one. A
   * press's moves are asked of its forecast through {@link movesAtLanding}, so no path can move a
   * row the list keeps elsewhere. Empty with no moves means nothing to do.
   */
  mutations: PlanMutation[];
  /**
   * The prefix of {@link ScreeningPlan.mutations} that writes the rule — the SAME objects, so
   * the two cannot disagree about what was dispatched. Empty for `none`, and for `promoted` but for the
   * pressed address's own rule at a whole domain ({@link pressLadder}). The
   * caller awaits exactly these to decide what to claim; see {@link screeningToast}.
   */
  ruleMutations: PlanMutation[];
  /** Which of the five things above happened. */
  ruleState: ScreeningRuleState;
  /**
   * AT A WHOLE DOMAIN, WHAT THE PRESS WRITES WHERE THE DECIDE FINDS ITS LETTER DECIDED: another device answered for it a
   * moment before, so nobody waits there any more and the domain's rule is made as it is past the gate.
   */
  instead?: Pick<ScreeningPlan, "ruleMutations" | "ruleState">;
  /**
   * `already` over a rule ohmail inferred: the press made it the person's, so their automated
   * mail follows it from now on ({@link pressLadder}). Absent reads as false.
   */
  claimed?: boolean;
  /**
   * Whether a rule will be in force for this subject afterwards — true for every state except
   * `none`, INCLUDING `already`, because the question the copy asks is "will future mail
   * follow?" and not "did this write a row?".
   */
  rule: boolean;
  /**
   * The subject of the rule that will be in force — `domain` widens it to everyone at the
   * domain. Non-null whenever {@link ScreeningPlan.rule} is, `already` included, because the
   * question it answers is whose future mail follows and not which row was written.
   */
  ruleScope: ScreeningScope | null;
  /** The folder the press files to — the view's own. */
  wanted: Folder;
  /**
   * The rows a no-rule press may file itself, newest first: out of place by the server pass's own
   * wire test. {@link movesAtLanding} narrows them to the rows the list will show at the place.
   */
  outOfPlace: readonly EngineMessage[];
  /**
   * Messages the decide files itself — its held bag. A no-rule press's moves are counted by the
   * caller from {@link movesAtLanding}; a rule's backlog is the server pass's and never here.
   */
  moved: number;
  /**
   * How much of this subject's mail is OUT OF PLACE and therefore in scope for the rule.
   *
   * The number the sheet shows before the click. It is a statement about MATCHING MAIL and never
   * a promise of how much will move: the server pass re-evaluates each message through
   * `evaluateRules`, so a higher-priority deny rule keeps its mail where it is.
   */
  matched: number;
  /**
   * Whether the rule this leaves in force will ALSO be applied to mail already on the server.
   *
   * False for every plan that writes no rule, and for the explicit opt-out. True for `promoted`
   * too since the decide carries the answer: it re-routes the HELD mail itself, and the rule it
   * promotes owns everything of that sender's that had already left the gate.
   */
  retro: boolean;
  /** Distinct addresses whose mail this touches — the number the domain copy states. */
  senders: number;
  /**
   * Whether committing this takes the path that hands mail to auto-unsubscribe — which the sheet
   * must say before the click. A fact about the CODE, not the account: the account switch and the
   * standalone case are the caller's second condition (`autoUnsubscribeDiscloses`); this is pure
   * over a `SenderScreening`. True exactly when the DECIDE path runs AND the decision is the
   * endpoint's `no` — never for a rule this sheet writes itself (a past-the-gate rule arms NOTHING),
   * nor a plain `move` to Screened (the hourly drain acts only for a sender a person's decision
   * screened out, `senderScreenedOutByPersonSql`). The honest negative.
   */
  unsubscribes: boolean;
}

/**
 * The rule that makes the next message follow, the decide, and the rows a no-rule press may move.
 * The rule and the decide go first and the moves after ({@link movesAtLanding}), so each move
 * computes its optimistic effect against an overlay that already holds them (the overlay is
 * last-write-wins per entity) — the same ordering `screener-state.ts` documents. `makeRule`
 * defaults TRUE, because the default is where the requirement lives; `false` is the explicit
 * non-default the sheet keeps reachable, and what the BULK path passes — its confirm copy promises
 * no rule. `applyRetro` is the second answer, defaulting the same way: it decides whether the rule
 * also reaches the mail already filed, and it is expressible on every path this plans.
 */
export function planScreeningChange(
  s: SenderScreening,
  dest: ScreeningDest,
  requestedScope: ScreeningScope = "sender",
  makeRule = true,
  applyRetro = RETRO_DEFAULT_ON,
  gate: "decide" | "leave" = "decide",
): ScreeningPlan {
  const scope = s.relay ? "sender" : requestedScope;
  const wanted = FOLDER_OF_VIEW[dest];
  const subject = s.scopes[scope];
  const mutations: PlanMutation[] = [];
  const movedByDecide = new Set<string>();
  const representative = gate === "decide" && subject.waiting ? subject.representativeId : null;
  const promoted = representative !== null;

  // Before the moves: the durable half lands first, so an interrupted sequence leaves a rule with mail on its way
  // rather than moved mail with nothing remembering why.
  const { ruleMutations, ruleState, claimed, instead } = planPressRules(
    s,
    scope,
    wanted,
    applyRetro,
    promoted,
    makeRule,
  );
  mutations.push(...ruleMutations);

  if (representative) {
    const decision = DECISION_OF_DEST[dest];
    mutations.push({
      kind: "screener_decide",
      senderId: representative,
      decision,
      scope,
      // The past-mail answer travels with the decision, because the rule the decide promotes is
      // the only rule this press writes: without it a decided sender's mail that has already left
      // the gate is never reconsidered, and the sheet has no control that could ask.
      applyRetro: !s.relay && applyRetro,
      // ── THE BUTTON THE USER PRESSED, AND IT USED TO BE THE LITERAL `"ohbox"` ─────────────
      //
      // This read `...(decision === "yes" ? { dest: "ohbox" as const } : {})` — the sheet's
      // five destinations collapsed to one on the way to the wire, on the ground that the
      // endpoint could not express the others anyway and the `move`s below would finish the
      // job. They did not: `decide` reads its held rows outside its transaction and writes
      // `desired_folder` inside it, so a `move` landing in that window was stamped back.
      // Production carried four `promoted → INBOX` rules for senders admitted with **Reads**.
      dest,
    });
    // The decide owns every held message in scope, and now files it where
    // asked: since `dest` rides the decision, every held message in scope — under `scope:
    // "domain"`, the whole domain's held mail — is handled and must not be moved a second time. The
    // old guard (`WIRE_DECIDE_FOLDER[decision] === wanted`) is gone: with `dest` on the decide it
    // would be trivially true for all five. The tempting alternative — emit `move`s for the
    // domain's other held senders so the overlay paints at once — stays wrong: the moves are
    // unawaited, and one landing first takes the message out of `ohmail/Screener` so `decide`
    // cannot see it — filed with no rule and no consent record. Those rows lag one `/sync` drain,
    // visibly and briefly; the toast states the true
    // count.
    for (const m of subject.messages) {
      if (m.folder === FOLDER_OF_VIEW.screener) movedByDecide.add(m.id);
    }
  }

  /**
   * THE PAST-MAIL HALF IS THE SERVER PASS'S, NEVER THIS PRESS'S (THE-CLIENTS-FIFTY). Only the
   * pass sees a reply, a hand filing or a decided approval, so with a rule in force this press
   * moves none of the backlog itself: the pass moves exactly its own set. With NO rule (`none`)
   * the move IS the instruction, capped because each is its own request on the account's write
   * lock, newest first so the slice is the mail on screen. `outOfPlace` is also the sheet's count.
   */
  const outOfPlace = subject.messages.filter(
    (m) => retroPassWouldMove(m, wanted) && !movedByDecide.has(m.id),
  );

  // Every state that leaves a rule in force can now be asked for the backlog: `created` and
  // `retargeted` as before, `already` through the re-arm above, and `promoted` through the decide.
  // `none` writes no rule, so there is nothing to apply.
  const retro = !s.relay && applyRetro && ruleState !== "none";
  // With a rule in force the count is the walk's own set (a decided place is never its to move).
  const walked =
    ruleState === "none"
      ? outOfPlace
      : subject.messages.filter((m) => retroWalkWouldMove(m, wanted) && !movedByDecide.has(m.id));
  return {
    mutations,
    ...(s.relay ? { relay: true } : {}),
    ruleMutations,
    ruleState,
    ...(instead ? { instead } : {}),
    claimed,
    rule: !s.relay && ruleState !== "none",
    ruleScope: !s.relay && ruleState !== "none" ? scope : null,
    wanted,
    outOfPlace: ruleState === "none" ? outOfPlace : [],
    moved: movedByDecide.size,
    // What the sheet states before the click: how much of this subject's mail is out of place.
    // `movedByDecide` is included because the decide relocates it too.
    matched: walked.length + movedByDecide.size,
    senders: subject.senders,
    retro,
    // A screen-out that files a list's claims alone sends nothing (`screener-apply.ts`).
    unsubscribes:
      !s.relay &&
      promoted &&
      DECISION_OF_DEST[dest] === "no" &&
      !(scope === "sender" && s.listClaims !== undefined),
  };
}

/**
 * THE RULE HALF OF A PRESS. A WAITING subject makes no rule write: `decide` promotes one, carrying the past-mail
 * answer. Past the gate the twins decide ({@link pressLadder}, the phone's own ladder): `already` only when the twin
 * the router files by is at the destination, every twin elsewhere retargeted, one rule written when there is none.
 * At a whole domain the pressed address's own rule takes the press first, at the gate too: it outranks the domain's
 * and would keep the letters in front of the person. A subject- or body-term rule is one SLICE and never a twin. The
 * created rule's `match` and the plan's moves both come from `scope`, so a domain rule cannot ride one address's mail.
 */
function planPressRules(
  s: SenderScreening,
  scope: ScreeningScope,
  wanted: Folder,
  applyRetro: boolean,
  promoted: boolean,
  makeRule: boolean,
): Pick<ScreeningPlan, "ruleMutations" | "ruleState" | "instead"> & { claimed: boolean } {
  const on = { scope, match: ruleMatchOf(s, scope), address: s.address };
  // The ladder writes rules only; a move reaching here would be a plan the type refuses.
  const rulesOnly = (writes: readonly EngineMutation[]) =>
    writes.filter((w): w is PlanMutation => w.kind !== "move");
  if (promoted) {
    const ruleMutations = rulesOnly(pressedAddressWrites(s.rules, on, wanted, applyRetro));
    const whole = scope === "domain" ? pressOverTwins(s.rules, scope, on.match, wanted, applyRetro) : null;
    return {
      ruleMutations,
      ruleState: "promoted",
      claimed: false,
      ...(whole ? { instead: { ruleMutations: rulesOnly(whole.writes), ruleState: whole.state } } : {}),
    };
  }
  if (!makeRule || s.relay) return { ruleMutations: [], ruleState: "none", claimed: false };
  const press = pressLadder(s.rules, on, wanted, applyRetro);
  return { ruleMutations: rulesOnly(press.writes), ruleState: press.state, claimed: press.claimed };
}

/** What {@link movesAtLanding} reads of a forecast: the rows each answer lands at the place, and the seed's move. */
export type LandingForecast = Readonly<
  Record<
    PressResolution,
    {
      readonly landing: readonly string[];
      readonly seedMove?: PressMove | null;
    }
  >
>;

/**
 * THE ONE DOOR A PRESS'S MOVES LEAVE BY: the no-rule press's out-of-place rows that its forecast
 * lands at the place, newest first, capped at {@link RETRO_VISIBLE_MOVES}, and on every rule state
 * the letter the press was made on (the forecast's `seedMove`). The rest of a rule's backlog is the
 * server's walk, so nothing else moves here with a rule in force. `forecast === null` is the demo's
 * arm only: its lists are not partitioned, so every candidate lands.
 */
export function movesAtLanding(
  plan: ScreeningPlan,
  forecast: LandingForecast | null,
  resolution: PressResolution = "keep",
): PressMove[] {
  const seed = forecast?.[resolution].seedMove ?? null;
  if (plan.ruleState !== "none") return seed ? [seed] : [];
  const landing = forecast === null ? null : new Set(forecast[resolution].landing);
  const out: PressMove[] = plan.outOfPlace
    .filter((m) => landing === null || landing.has(m.id))
    .slice(0, RETRO_VISIBLE_MOVES)
    .map((m) => ({ kind: "move", messageId: m.id, folder: plan.wanted }));
  if (seed && !out.some((m) => m.messageId === seed.messageId)) out.unshift(seed);
  return out;
}

/** The answer the sheet's step gave, and the forecast it was given over. */
export interface ScreeningPress {
  resolution: PressResolution;
  /** The rules the step named, as the person saw them. */
  shown: readonly RuleDTO[];
  forecast: PressForecast;
  /** The sender conflict a domain choice widened, and the disclosure shown for that wider scope. */
  widenedFrom?: { forecast: PressForecast; unsubscribe: UnsubscribeClaim };
}

/**
 * WHICH DOOR A SHEET PRESS GOES THROUGH. A subject waiting at the gate is decided (no window: the
 * Screener's own pending state hides it); a press past the gate that makes a rule, for an address or a
 * whole domain, is held in the routing window, with Undo; a move-only press goes at once.
 */
export type ScreeningPath = "decide" | "window" | "immediate";

export function screeningPath(s: SenderScreening, scope: ScreeningScope, makeRule: boolean): ScreeningPath {
  const subject = s.scopes[scope];
  if (subject.waiting && subject.representativeId != null) return "decide";
  return makeRule ? "window" : "immediate";
}

/** The writes the answer "the press wins" adds to the ladder, as the forecast named them. */
export function resolutionExtras(press: ScreeningPress | undefined): PlanMutation[] {
  if (!press || press.resolution !== "remove") return [];
  return press.forecast.remove.writes
    .filter((w) => !press.forecast.keep.writes.includes(w))
    .filter((w): w is PlanMutation => w.kind !== "move");
}

/** The plan with those writes in it: before a decide, after the ladder, awaited as rule writes. */
export function withResolution(plan: ScreeningPlan, extras: readonly PlanMutation[]): ScreeningPlan {
  if (extras.length === 0) return plan;
  const promoted = plan.ruleState === "promoted";
  const mutations = promoted
    ? [...extras, ...plan.mutations]
    : [...plan.ruleMutations, ...extras, ...plan.mutations.filter((m) => !plan.ruleMutations.includes(m))];
  return { ...plan, mutations, ruleMutations: [...plan.ruleMutations, ...extras] };
}

/**
 * THE TWO HALVES OF A ROUTING PRESS, and the split is what makes the press reversible. The MAIL
 * half is the press's moves ({@link movesAtLanding}, or the rows a Move press names), which the
 * engine reverses off the mirror, so they go now and the reader sees their mail arrive. The
 * ROUTING half is the plan — the rule and the decide, no wire inverse between them — HELD and
 * sent unchanged when the window closes. A plan carries no move, so nothing is split by kind.
 */
export interface RoutingSplit {
  /** Dispatched at the press. The engine reverses these. */
  mail: PressMove[];
  /** Held for the window, then dispatched in the planner's own order. */
  routing: PlanMutation[];
}

export function splitRoutingPlan(plan: ScreeningPlan, moves: readonly PressMove[]): RoutingSplit {
  // A press that writes the sender's rule rewrites the route: its moves are no override of it.
  const ruled = plan.mutations.some((m) => m.kind === "rule_create" || m.kind === "rule_update");
  return {
    mail: moves.map((m) => (ruled ? { ...m, pressRule: true as const } : m)),
    routing: [...plan.mutations],
  };
}

/**
 * Which sentence the shell is allowed to say, given what the server actually answered. Here and not
 * in `AppShell` for the rule list's reason: a shell that must remember to branch on three statuses
 * can ship two — the rules surface's first cut printed "Rule revoked" over a 403 on a live account,
 * green against fixtures that never refuse. This slice makes a claim about FUTURE MAIL, exactly the
 * kind a refusal falsifies. `queued` is not folded into success: the overlay stands, but "future
 * mail files there too" is a claim about the server. The moves are not awaited or re-reported —
 * each rolls its own row back on failure. Every key takes the same three placeholders (`sender`,
 * `place`, `count`).
 */
export type ScreeningToastKey =
  | "toastRuled"
  | "toastRetargeted"
  | "toastAlreadyRuled"
  | "toastAlreadyRuledRetro"
  | "toastClaimed"
  | "toastClaimedRetro"
  | "toastRuledFuture"
  | "toastRuledMoved"
  | "toastRuleQueued"
  | "toastRuleFailing"
  | "toastRuleUnsent"
  | "toastRuleFailed"
  | "toastShare"
  | "toastMoved"
  | "toastRuleOrganizer"
  | "toastDecideRefused"
  | "toastOwnAddress";

/** The sentence of a rule press that waits on this browser's queue, by its wait (`queued-sentence.ts`). */
export function queuedRuleKey(wait: QueuedWait): ScreeningToastKey {
  return wait === "failing" ? "toastRuleFailing" : wait === "queued" ? "toastRuleQueued" : "toastRuleUnsent";
}

export function screeningToast(
  plan: ScreeningPlan,
  ruleStatus: MutationStatus | null,
  /** How many moves the press dispatched beside the plan — {@link movesAtLanding}'s, or named. */
  moved: number,
  /** Which wait a `queued` answer is (`queuedWaitOf`): "back online" only while the browser is offline. */
  wait: QueuedWait = "unsent",
): ScreeningToastKey {
  const queuedKey = queuedRuleKey(wait);
  switch (plan.ruleState) {
    case "none":
      return "toastMoved";
    case "already":
      // A press on a rule that already files there used to do nothing, and the sentence said so.
      // With the past-mail option on it re-arms that rule for the backlog, so the sentence names
      // the thing that just happened rather than only the thing that already had.
      // Over a rule ohmail inferred the press is not "already": it made the rule the person's.
      // The letter it was made on moved, and the rest stays: said so, not "already there".
      if (!plan.retro && moved > 0) return "toastRuledMoved";
      if (plan.claimed === true) return plan.retro ? "toastClaimedRetro" : "toastClaimed";
      return plan.retro ? "toastAlreadyRuledRetro" : "toastAlreadyRuled";
    /**
     * THE DECIDE SPEAKS FROM ITS OWN ANSWER. Its rule is written inside the decision's own
     * transaction, so the decision IS the outcome — and a refused one (a reader, a mailbox nothing
     * organizes: 409) moved nothing and made no rule. It used to answer "moved… files there too"
     * over that refusal; `dispatchScreeningChange` now awaits it.
     */
    case "promoted":
      if (ruleStatus === "rolled_back") return "toastDecideRefused";
      if (ruleStatus === "awaiting_organizer") return "toastRuleOrganizer";
      if (ruleStatus === "queued") return queuedKey;
      return plan.relay ? "toastShare" : "toastRuled";
    default:
      if (ruleStatus === "rolled_back") return "toastRuleFailed";
      // THE SERVER'S WAIT, NOT THIS CLIENT'S. `POST /rules` answers 202 on an account whose live
      // mailboxes another install organizes: no rule row was written here, and "Future mail from
      // them files there too" would be a claim about a rule that does not exist yet.
      if (ruleStatus === "awaiting_organizer") return "toastRuleOrganizer";
      if (ruleStatus === "queued") return queuedKey;
      /**
       * WHAT THE PLAN DID, NOT WHAT IT ASKED OF THE SERVER — and the two are different questions.
       *
       * `retro` says the rule will ALSO be applied to mail already on the server. A Move press
       * never asks for that and still moves the mail it was made on, so keying the sentence on
       * `retro` alone told somebody "mail already here stays where it is" about the very message
       * that had just moved. The discriminator is therefore the plan's own moves. Below the three
       * status arms, so this is only ever read of an ANSWER that applied.
       */
      if (!plan.retro && moved > 0) return "toastRuledMoved";
      // THE BACKLOG DECLINED IS ITS OWN SENTENCE. With the past-mail switch off nothing moves, so
      // every count here is zero — and the `=0` arm of the sentences below reads "their mail is
      // already there", which is false of a sender whose mail the person asked us to leave alone.
      // One sentence for both `created` and `retargeted`: what differs is the row that was
      // written, what the reader needs is the outcome, and the outcome is the same.
      if (!plan.retro) return "toastRuledFuture";
      return plan.ruleState === "retargeted" ? "toastRetargeted" : "toastRuled";
  }
}

/**
 * The WORST of several outcomes, because a plan can retarget more than one rule and a claim is
 * only as true as its weakest half. Ordered rolled_back < awaiting_organizer < queued <
 * confirmed: one refusal makes the whole sentence false, and either wait makes it not-yet-true.
 * `awaiting_organizer` outranks `queued` because it is the more specific statement — the request
 * is on the server and nothing this client does will advance it, where a queued mutation is this
 * client's own retry and the next drive may land it.
 */
export function worstStatus(results: readonly { status: MutationStatus }[]): MutationStatus | null {
  if (results.length === 0) return null;
  /* A verb a newer press for the same thing replaced says nothing: it is neither done nor refused,
     and a set made only of those is `superseded` — the reader says no sentence at all. */
  const spoken = results.filter((r) => r.status !== "superseded");
  if (spoken.length === 0) return "superseded";
  results = spoken;
  if (results.some((r) => r.status === "rolled_back")) return "rolled_back";
  if (results.some((r) => r.status === "awaiting_organizer")) return "awaiting_organizer";
  if (results.some((r) => r.status === "queued")) return "queued";
  return "confirmed";
}

/**
 * Dispatch the plan and answer with the sentence that is true. Here rather than inline in `AppShell`
 * because a shell is not testable, and this repository's recurring defect is a correct module under an
 * untested wiring (`tag_assign`'s finished picker over a throwing adapter; the rules surface's toast on
 * click) — so the awaiting, the fire-and-forget and the choice of sentence are ONE function with a
 * `mutate` seam, driven by `test/sender-screening.test.ts` with a refusing adapter. Exactly once, and
 * only the rule is awaited: `ruleMutations` is an identity-shared prefix of `mutations`, and the
 * `includes` filter keeps the rule from being dispatched twice under two Idempotency-Keys — on a route
 * that does not honour the key, two rules. The moves roll their own rows back.
 */
export async function dispatchScreeningChange(
  plan: ScreeningPlan,
  /** The press's moves, dispatched after the rules and the decide — {@link movesAtLanding}'s. */
  pressMoves: readonly PressMove[],
  mutate: (
    m: EngineMutation,
  ) => Promise<{ status: MutationStatus; error?: { code: string | null }; serverFailed?: true }>,
  /** The letters the press files, moved or already there (a card's Ohbox letters need no move). */
  filed: number = pressMoves.length,
  /** A card's moves wait for the rule's or the decide's answer, and go only when it stands. */
  gated = false,
): Promise<ScreeningToastKey | null> {
  const rules = plan.ruleMutations.map((m) => mutate(m));
  /* …AND THE DECIDE, in the plan's own order: a refused decision is the answer the sentence owes.
     A refused move rolls its own row back and is not the sentence's status, but the answer waits
     for every move to settle: the caller reads the list back, and an unsettled move is still
     painted at the place it was sent to. */
  const decides: Array<
    Promise<{ status: MutationStatus; error?: { code: string | null }; serverFailed?: true }>
  > = [];
  for (const m of plan.mutations) {
    if (plan.ruleMutations.includes(m)) continue;
    decides.push(mutate(m));
  }
  const early = gated ? [] : pressMoves.map((m) => mutate(m));
  let answers = await Promise.all([...rules, ...decides]);
  const { instead } = plan;
  if (instead && answers.some((a) => a.status === "rolled_back" && a.error?.code === "not_found")) {
    plan = { ...plan, ...instead };
    answers = [
      ...(await Promise.all(rules)),
      ...(await Promise.all(instead.ruleMutations.map((m) => mutate(m)))),
    ];
  }
  const worst = worstStatus(answers);
  const late =
    gated && worst !== "rolled_back" && worst !== "superseded" ? pressMoves.map((m) => mutate(m)) : [];
  await Promise.allSettled([...early, ...late]);
  // Our own address, where nothing moved: a press that moved mail keeps the sentence saying so.
  if (early.length + late.length === 0 && refusedAsOwnAddress(answers)) return "toastOwnAddress";
  // Replaced by a newer press about this sender: that press says the sentence, this one none.
  if (worst === "superseded") return null;
  return screeningToast(plan, worst, filed, queuedWaitOf(answers, browserOffline()));
}

/**
 * The rules that hold a sender's mail at `folder`. The consent cutline presents a decided sender's mail at the RULE'S
 * destination, so a sender with an enabled rule pointing at `ohmail/Quarantine` has INBOX and Screener mail LISTED in
 * Spam while it physically sits elsewhere: a release of bare `move`s either rolls back locally or is re-presented by
 * the rule (measured live, 2026-08-19). Term-free only (the ladder's doctrine): a subject- or body-narrowed rule is one
 * SLICE, deliberately built. Both kinds: which of them a press may rewrite is {@link releaseRules}' question.
 */
export function holdingRules(reader: EntityReader, address: string, folder: Folder): RuleDTO[] {
  return rulesList(reader).filter(
    (r) =>
      r.enabled &&
      r.destination === canonicalDestination(folder) &&
      (r.subjectContains ?? "").trim() === "" &&
      (r.bodyContains ?? "").trim() === "" &&
      ruleMatchesSender(r, address),
  );
}

/**
 * What a press about ONE sender writes, and it never changes how anyone else is filed. The sender's own holding rules
 * are retargeted: a new allow beside one loses to it (deny over allow within a kind). A DOMAIN rule holding them
 * stays; an address rule at `wanted` is written instead, which outranks it by kind — retargeting it would release
 * everyone at the domain. `stands` is a domain rule the address rule cannot outrank (a higher priority), asked of the
 * one order rather than restated.
 */
export type ReleaseRules =
  | { kind: "retarget" | "none"; mutations: EngineMutation[] }
  | { kind: "address" | "stands"; mutations: EngineMutation[]; domain: string };

export function releaseRules(
  reader: EntityReader,
  address: string,
  from: Folder,
  wanted: Folder,
): ReleaseRules {
  const holding = holdingRules(reader, address, from);
  // Undo restores the named letters and the rule. Earlier placements must survive the organizer's next pass.
  const namedOnly =
    from === FOLDER_OF_VIEW.screened ||
    (from === FOLDER_OF_VIEW.spam &&
      (wanted === FOLDER_OF_VIEW.reads ||
        wanted === FOLDER_OF_VIEW.receipts ||
        wanted === FOLDER_OF_VIEW.screened));
  const own = holding.filter((r) => r.kind === "sender");
  if (own.length > 0) {
    // ONE WRITE PER KEY: the server converges a key onto the row a PATCH names, so a PATCH per twin
    // would name a row the first one deleted and read the release as refused.
    return {
      kind: "retarget",
      mutations: oneRowPerKey(own).map((r) => ({
        kind: "rule_update",
        ruleId: r.id,
        destination: wanted,
        ...(namedOnly ? { applyRetro: false } : {}),
      })),
    };
  }
  const wide = holding.filter((r) => r.kind !== "sender");
  if (wide.length === 0) return { kind: "none", mutations: [] };
  const domain = ruleMatchKey(wide[0]!.match);
  const match = senderKey(address);
  const mine: RuleDTO = {
    ...wide[0]!,
    id: "",
    kind: "sender",
    match,
    destination: wanted,
    priority: 0,
    provenance: "manual",
  };
  // THE LOCAL RULES, by construction: the order asked of two rules this press would itself write.
  if (decidedDestination(consentIndex([...wide, mine]), match) !== wanted) {
    return { kind: "stands", mutations: [], domain };
  }
  // Already written (a re-plan, or the mirror behind the press): a second rule would decide nothing new.
  const standing = rulesList(reader).some(
    (r) =>
      r.enabled &&
      r.kind === "sender" &&
      r.destination === wanted &&
      (r.subjectContains ?? "").trim() === "" &&
      (r.bodyContains ?? "").trim() === "" &&
      ruleMatchesSender(r, address),
  );
  return {
    kind: "address",
    mutations: standing
      ? []
      : [{ kind: "rule_create", ruleKind: "sender", match, destination: wanted, applyRetro: !namedOnly }],
    domain,
  };
}

/**
 * WHAT A HELD RELEASE WRITES WHEN ITS WINDOW CLOSES, re-read from the mirror then and never
 * replayed from the press. Back to Waiting deletes the sender's own holding rules and writes
 * nothing under a domain rule, as the press refuses; the other releases take {@link releaseRules}.
 */
export function releaseCommit(reader: EntityReader, intent: ReleaseIntent): EngineMutation[] {
  const from = intent.from as Folder;
  if (intent.dest === "screener") {
    const holding = holdingRules(reader, intent.address, from);
    if (holding.some((r) => r.kind !== "sender")) return [];
    if (holding.length === 0)
      return [
        {
          kind: "rule_create",
          ruleKind: "sender",
          match: senderKey(intent.address),
          destination: FOLDER_OF_VIEW.screener,
          applyRetro: false,
        },
      ];
    // A sender rule pointing at the gate means "keep asking me". It is the existing correspondent override.
    return oneRowPerKey(holding).map((r) => ({
      kind: "rule_update",
      ruleId: r.id,
      destination: FOLDER_OF_VIEW.screener,
      applyRetro: false,
      release: { messageIds: [...intent.messageIds], from, to: FOLDER_OF_VIEW.screener },
    }));
  }
  const rules = releaseRules(reader, intent.address, from, FOLDER_OF_VIEW[intent.dest]);
  return rules.kind === "stands" ? [] : rules.mutations;
}

/**
 * WHAT THIS BUILD DOES ABOUT UNSUBSCRIBING ON SCREEN-OUT — one rule, two readings, so the promise
 * and the control can never come apart. `discloses` is what the sheet and the toasts say BEFORE a
 * press; `control` is whether the Settings switch that turns it off is drawn. Both hang on there
 * being a consent row to ask (`standalone` is "nothing to reach", and the desktop's own door hands
 * one in), because a promise nobody can withdraw is worse than no promise. `known` gates the
 * control alone: the switch rests ON, so drawing it before the row has answered would show it on
 * to somebody who turned it off. `confirms` gates the promise alone: with no mailbox whose
 * provider's word is read (`autoUnsubscribeConfirms`) nothing is sent by itself, and the switch
 * still decides for a mailbox added later.
 */
export function autoUnsubscribeDoor(o: {
  demo: boolean;
  known: boolean;
  on: boolean;
  standalone: boolean;
  confirms: boolean;
}): { discloses: boolean; control: boolean } {
  const reaches = !o.standalone;
  return { discloses: o.on && reaches && o.confirms, control: !o.demo && o.known && reaches };
}
