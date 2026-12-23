import type {
  EngineMessage,
  Folder,
  MailboxProfileEntity,
  MessageBodyRecord,
  RuleEntity as RuleDTO,
  ScreenerSuggestionEntity,
} from "@ohmail/wire";
import { counterpartyEvidence } from "@trafficflow/core/sender-headers";
import { canonicalDestination } from "@trafficflow/core/destinations";
import { bodyTermOf, compareRules, effectForDestination, ruleMatchKey } from "@trafficflow/core/rule-order";
import {
  cutlineFor as resolveCutline, cutlineOfMailbox as resolveMailboxCutline, decisionForSender, indexConsentRules, orderedConsentRule, partitionMail, placeMessage, readSenderActivity,
  type ConsentIndex, type ConsentOptions, type ConsentPartition, type MailboxScreening, type MessagePlacement,
  type SenderActivity,
} from "@trafficflow/core/consent-placement";
export { ruleTerms } from "@trafficflow/core/consent-placement";
export type { ConsentCounts, ConsentIndex, ConsentOptions, ConsentPartition, MailboxScreening, MessagePlacement, SenderActivity }
  from "@trafficflow/core/consent-placement";
import type { EntityReader } from "./store.js";
import { ownAddressKeys } from "./own-address.js";
import { domainOfAddress } from "./providers.js";
import {
  isOwnSent, messagesByDateDesc, queueCoverage, rulesList,
  screenerWaitingOf, senderKey, writtenTo,
} from "./selectors.js";
import {
  MAILBOX_PROFILE_TYPE, RETIRED_DECIDED_TYPE, SENT_IN_HISTORY_TYPE,
} from "./types.js";

/** The router's key for a rule's `match`, for the press modules, which import no rule order. */
export { ruleMatchKey };
/** The domain half of an address, defined in the provider table, which imports nothing; the rule modules take it here. */
export { domainOfAddress };

/* Consent, the cutline, and History. Two rules decide where a message is
   PRESENTED: (1) consent comes from the user's own actions — sitting in the
   INBOX is not consent, a decision's record is a rule; (2) decisions rule
   the future — the past moves only on explicit request. For mail in the two
   undecided residences (INBOX, Screener folder): active mail AT THE GATE
   presents at the gate, admitting rule or none; a ruled sender's mail stays
   where the mailbox has it, a DENY rule's on the screened-out shelf; unruled + active
   → Screener; unruled + dormant → History. Explicit placements elsewhere
   are never second-guessed. History has no badge — under a baseline it can
   hold unread backlog, and that is what it is FOR ("Archive" is a verb). */

/**
 * How recently a sender must have written to still be worth a decision. Days.
 *
 * A default, not a constant: every function here takes the window as an argument, and an
 * account may carry its own. It is stated once so that changing the product default moves
 * every account that never touched it.
 */
export const DEFAULT_DORMANCY_DAYS = 60;

/** Whose window an entry is, and the holder's name — read by {@link screeningDegrade} alone. */
export interface ScreeningSource {
  source?: "own" | "organizer" | "unread" | "unstated";
  holderName?: string | null;
}

export function outranks(a: RuleDTO, b: RuleDTO): boolean {
  return compareRules(orderedConsentRule(a), orderedConsentRule(b)) < 0;
}

export function consentIndex(
  rules: readonly RuleDTO[], profiles: readonly MailboxProfileEntity[] = [],
): ConsentIndex {
  const byMailbox = new Map<string, ConsentIndex>();
  for (const p of profiles) byMailbox.set(p.mailboxId, consentIndex(p.rules));
  return indexConsentRules(rules, byMailbox, (a, b) => outranks(a, b));
}

/**
 * The organizer's arrangement of every mailbox this install only reads, off the mirror. An entity
 * that does not carry a rule list is no document, and its mailbox falls back to the local rules;
 * destinations are read at their current spelling, as {@link rulesList} reads the local ones.
 */
export function mailboxProfiles(reader: EntityReader): MailboxProfileEntity[] {
  const out: MailboxProfileEntity[] = [];
  for (const p of reader.list<MailboxProfileEntity>(MAILBOX_PROFILE_TYPE)) {
    if (typeof p?.mailboxId !== "string" || !Array.isArray(p.rules)) continue;
    out.push({ ...p, rules: p.rules.map((r) => ({ ...r, destination: canonicalDestination(r.destination) as Folder })) });
  }
  return out;
}

export function decidedDestination(whole: ConsentIndex, address: string, mailboxId?: string): Folder | null {
  return decisionForSender(whole, address, mailboxId, (a, b) => outranks(a, b));
}

/** Where a message's text is held on a client: its ready `message_body` record. */
export type BodyTextReader = Pick<EntityReader, "get">;

const bodyNamesCache = new WeakMap<EntityReader, { at: string; names: ReadonlySet<string> }>();

/**
 * IS THIS SENDER NAMED BY A RULE WITH A BODY TERM — the one case in which a body is an input to
 * the partition. `sender:<address>` and `domain:<domain>` keys over the local rules and every
 * organizer's document, memoized on those two stamps. The engine asks it at each body write, so a
 * body that can re-place a message moves the window's derived stamp and no other body does.
 */
export function namedByBodyTerm(reader: EntityReader, address: string): boolean {
  const names = bodyTermNames(reader);
  if (names.size === 0) return false;
  const key = senderKey(address);
  const domain = domainOfAddress(key);
  return names.has(`sender:${key}`) || (domain !== null && names.has(`domain:${domain}`));
}

/**
 * The body-term keys, rebuilt only when the rule or document stamp moved. The engine warms it at
 * every publish ({@link warmBodyTermNames}), so the rebuild lands on the publish that moved a rule
 * — which re-derives the partition anyway — and a body publish reads a warm set, scanning nothing.
 */
function bodyTermNames(reader: EntityReader): ReadonlySet<string> {
  const at = `${reader.stampOf("rule")}:${reader.stampOf(MAILBOX_PROFILE_TYPE)}`;
  let hit = bodyNamesCache.get(reader);
  if (hit === undefined || hit.at !== at) {
    const names = new Set<string>();
    const rules = [...rulesList(reader), ...mailboxProfiles(reader).flatMap((p) => p.rules)];
    for (const r of rules) {
      if (r.enabled && bodyTermOf(r) !== null && (r.kind === "sender" || r.kind === "domain")) {
        names.add(`${r.kind}:${ruleMatchKey(r.match)}`);
      }
    }
    hit = { at, names };
    bodyNamesCache.set(reader, hit);
  }
  return hit.names;
}

/** Rebuild {@link bodyTermNames} now if a stamp moved — the engine's call at each publish. */
export function warmBodyTermNames(reader: EntityReader): void {
  bodyTermNames(reader);
}

/** The router's haystack as this client holds it. */
function heldText(bodies: BodyTextReader | null, id: string): string | null {
  const rec = bodies?.get<MessageBodyRecord>("message_body", id);
  return rec !== undefined && rec.state === "ready" && rec.withheld == null ? rec.text : null;
}

export function messagePlacement(index: ConsentIndex, m: EngineMessage, bodies: BodyTextReader | null): MessagePlacement {
  return placeMessage(index, m, (id) => heldText(bodies, id));
}

/** {@link messagePlacement}'s rule alone, for a reader that does not ask about an unread body. */
export function placedRule(index: ConsentIndex, m: EngineMessage, bodies: BodyTextReader | null): RuleDTO | null {
  return messagePlacement(index, m, bodies).rule;
}

/**
 * Where the organizer FILES this message; with no rule, a standing DENIAL is carried out and a
 * standing admission places nothing (`null`). An `undecided` placement projects nothing either:
 * the row stays at the wire's folder until the organizer, which holds the text, has filed it.
 */
function placedDestination(index: ConsentIndex, m: EngineMessage, bodies: BodyTextReader | null): Folder | null {
  const placed = messagePlacement(index, m, bodies);
  if (placed.undecided !== null) return null;
  if (placed.rule !== null) return placed.rule.destination;
  const standing = decidedDestination(index, m.from.address, m.mailboxId);
  return standing !== null && effectForDestination(standing) === "deny" ? standing : null;
}

/**
 * THE INSTANT THE CUTLINE DATES A MESSAGE BY — the `Date:` header, else the arrival.
 *
 * `Date:` is sender-written and nullable, so any stranger can send mail this answered `null` for,
 * and the sender then retired: mail filed at the gate a minute earlier presented under History —
 * "hasn't written in a while" about mail that had just arrived. {@link EngineMessage.arrivedAt}
 * is the moment the mailbox recorded it, the same fact the server's `cutlineInstant` coalesces to.
 * `null` only when the row carries neither, which no server this engine talks to can produce.
 */
/**
 * IS THIS LETTER'S SENDER NOT WAITING? What the store has answered decides ({@link queueCoverage}): a sender it
 * lists waits, one it is silent about does not. Mail the store keeps OUTSIDE the gate is never held, so a sender
 * no page lists is not waiting over it. A held letter nobody has answered for yet is not known: a letter of
 * the person's own to its sender, in this mirror, says that they know each other and shows it; without one it
 * stays at the gate until the store speaks. Subjects the server is still filing stay with the Screener's
 * decided rows.
 */
function storeSaysNotWaiting(reader: EntityReader): (m: EngineMessage, key: string) => boolean {
  const store = screenerWaitingOf(reader);
  let written: ReadonlySet<string> | null = null;
  const known = (key: string): boolean => (written ??= writtenTo(reader)).has(key);
  if (store === null) return (m, key) => m.folder === "ohmail/Screener" && known(key);
  const { listed, coversHeldLetter } = queueCoverage(reader, store);
  const deciding = new Set(store.page.inFlight.map((d) => `${d.scope}:${d.match}`));
  return (m, key) => {
    if (listed.has(key) || deciding.has(`sender:${key}`)) return false;
    const at = key.lastIndexOf("@");
    if (at >= 0 && deciding.has(`domain:${key.slice(at + 1)}`)) return false;
    return m.folder !== "ohmail/Screener" || coversHeldLetter(m.id, key) || known(key);
  };
}

/**
 * THE SENDERS THIS COPY HOLDS AT THE GATE, while the queue page says it was read ahead of this copy
 * (`copyBehind`: a mirror still taking in the account). Such a page stops listing a sender decided
 * on another device long before the rule reaches this copy, so its silence about a sender held here
 * is not an answer; empty when the page says nothing of the kind.
 */
function heldAheadOfTheCopy(reader: EntityReader, messages: readonly EngineMessage[]): ReadonlySet<string> {
  if (screenerWaitingOf(reader)?.page.copyBehind !== true) return NO_SENDERS;
  const out = new Set<string>();
  for (const m of messages) if (m.folder === "ohmail/Screener") out.add(senderKey(m.from.address));
  return out;
}
const NO_SENDERS: ReadonlySet<string> = new Set();

/**
 * THE MAILBOXES THE STORE'S QUEUE PAGE LEAVES OUT (`ScreenerWaitingPageDTO.gone`: removed with the
 * copy kept, or erased). Their mail asks nothing: no page lists their senders, so the page's silence
 * is no answer about it. Empty with no page, or a page from a server older than the field.
 */
function goneMailboxes(reader: EntityReader): ReadonlySet<string> {
  const gone = screenerWaitingOf(reader)?.page.gone;
  return gone === undefined || gone.length === 0 ? NO_SENDERS : new Set(gone);
}

/**
 * `GET /consent`'s `screeningByMailbox`, entry by entry — one reader for the web, the desktop and
 * the phone. An entry this build cannot read is dropped, so its mailbox is admitted; no map is `null`.
 */
export function readScreeningByMailbox(raw: unknown): Readonly<Record<string, MailboxScreening & ScreeningSource>> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, MailboxScreening & ScreeningSource> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "object" || v === null) continue;
    const e = v as Record<string, unknown>;
    if (typeof e.dormancyDays !== "number" || !Number.isFinite(e.dormancyDays)) continue;
    if (e.baselineAt !== null && typeof e.baselineAt !== "string") continue;
    const source = e.source === "own" || e.source === "organizer" || e.source === "unread" || e.source === "unstated"
      ? e.source : undefined;
    const holder = typeof e.holder === "object" && e.holder !== null ? (e.holder as { name?: unknown }).name : null;
    out[id] = {
      baselineAt: e.baselineAt as string | null, dormancyDays: e.dormancyDays,
      scope: e.scope === "all_time" ? "all_time" : "window",
      ...(source === undefined ? {} : { source }),
      holderName: typeof holder === "string" && holder.length > 0 ? holder : null,
    };
  }
  return out;
}

/**
 * THE WIDEST WINDOW IN THE MAP, for the mirror's prune ({@link OhmailEngine.setCutline}): the prune is
 * mirror-wide, so it keeps what ANY mailbox's organizer still screens by — `all_time` anywhere is
 * `all_time`. `null` for no map; the caller then states the account's own fields, as before.
 */
export function widestWindowOf(
  byMailbox: Readonly<Record<string, MailboxScreening>> | null | undefined,
): { dormancyDays: number | null; scope: "window" | "all_time" } | null {
  if (byMailbox == null) return null;
  const all = Object.values(byMailbox);
  if (all.some((w) => w.scope === "all_time")) return { dormancyDays: null, scope: "all_time" };
  const days = all.map((w) => w.dormancyDays).filter((d) => Number.isFinite(d));
  return { dormancyDays: days.length === 0 ? null : Math.max(...days), scope: "window" };
}

/**
 * WHAT A READER SAYS ABOUT ITS COUNT: `null` while every mailbox is screened by a stated window;
 * otherwise the folder-whole state and whose window is missing — `unstated` (an older organizer)
 * before `unread` (not read yet), then by mailbox id, so one sentence names the affected mailbox.
 */
export function screeningDegrade(
  byMailbox: Readonly<Record<string, ScreeningSource>> | null | undefined,
): { state: "unread" | "unstated"; mailboxId: string; holderName: string | null } | null {
  if (byMailbox == null) return null;
  const ids = Object.keys(byMailbox).sort();
  for (const state of ["unstated", "unread"] as const) {
    const id = ids.find((k) => byMailbox[k]!.source === state);
    if (id !== undefined) return { state, mailboxId: id, holderName: byMailbox[id]!.holderName ?? null };
  }
  return null;
}

export function cutlineFor(opts: ConsentOptions): ReturnType<typeof resolveCutline> {
  const now = opts.now ?? new Date();
  return resolveCutline({ ...opts, now });
}

export function cutlineOfMailbox(opts: ConsentOptions): ReturnType<typeof resolveMailboxCutline> {
  const now = opts.now ?? new Date();
  return resolveMailboxCutline({ ...opts, now });
}

export function senderActivity(
  messages: readonly EngineMessage[], opts: ConsentOptions = {}, own: ReadonlySet<string> = new Set(),
  index: ConsentIndex | null = null, cutOf?: ReturnType<typeof cutlineOfMailbox>,
): Map<string, SenderActivity> {
  return readSenderActivity(messages, opts, own, index,
    (m) => index !== null && decidedDestination(index, m.from.address, m.mailboxId) !== null,
    cutOf ?? cutlineOfMailbox(opts));
}

/**
 * THE PARTITION. One pass over the mirror, then one pass over the threads.
 */
export function consentPartition(reader: EntityReader, opts: ConsentOptions = {}): ConsentPartition {
  const messages = reader.list<EngineMessage>("message");
  const index = consentIndex(rulesList(reader), mailboxProfiles(reader));
  const own = ownAddressKeys(reader, opts);
  /* A REMOVED MAILBOX ASKS NOTHING: the queue is read as if its mail did not exist, so every
     reckoning of who waits runs over the rest (`live`), and its own letters take the arm below. */
  const gone = goneMailboxes(reader);
  const live = gone.size === 0 ? messages : messages.filter((m) => !gone.has(m.mailboxId));
  const notWaiting = storeSaysNotWaiting(reader);
  const heldAhead = heldAheadOfTheCopy(reader, live);
  /* The user's own folders, when "Use folders" is on (FOLDERS-SPEC.md
   * §16.5). Two gates, both must say yes: the caller's
   * {@link ConsentOptions.foldersEnabled} (the account's consent answer —
   * the authority) and the mirror's `folder` entities (the data) — a mirror
   * can hold stale entities, and inferring authority from them would keep
   * the lens on over an interface that says folders are off. Keys are
   * `mailboxId|path` (spec §17): two mailboxes may both keep a `Projects`,
   * and a disabled mailbox's mail falls through rather than being vetoed by
   * a same-named folder elsewhere; an entity with no `mailboxId` keeps the
   * name-only reach. Junk and Trash never appear — never ingested. */
  const userFolders = new Set<string>();
  if (opts.foldersEnabled === true) {
    for (const f of reader.list<{ name?: unknown; mailboxId?: unknown }>("folder")) {
      if (typeof f.name !== "string" || f.name.length === 0) continue;
      userFolders.add(
        typeof f.mailboxId === "string" && f.mailboxId.length > 0
          ? `${f.mailboxId}|${f.name}`
          : f.name,
      );
    }
  }
  /** Is this message's folder one of its OWN mailbox's live user folders? */
  const inUserFolder = (m: EngineMessage): boolean =>
    userFolders.has(`${m.mailboxId}|${m.folder}`) || userFolders.has(m.folder);
  const cutOf = cutlineOfMailbox(opts);
  const routingReviews = new Set(reader.list<ScreenerSuggestionEntity>("screener_suggestion")
    .filter((suggestion) => suggestion.review).map((suggestion) => suggestion.messageId));
  return partitionMail({
    messages, live, index, opts, own, gone, heldAhead, routingReviews, inUserFolder, isOwnSent, notWaiting,
    decision: (m) => decidedDestination(index, m.from.address, m.mailboxId),
    userFolderDecision: (m) => decidedDestination(index, m.from.address, m.mailboxId),
    placement: (m) => placedDestination(index, m, reader),
    senderActivity: (rows) => senderActivity(rows, opts, own, index, cutOf),
    cutOf,
    newestFirst: () => messagesByDateDesc(reader),
    threadEvidence: (rows) => counterpartyEvidence(rows),
  });
}

/**
 * A read-only view of the mirror in which every message sits where it is PRESENTED. This exists so the pile selectors
 * keep working untouched: they group by folder, and after this projection grouping by folder is grouping by place.
 * History mail is absent from the `message` list entirely — it belongs to no pile, and {@link
 * ConsentPartition.history} is where it is read from instead. The rewritten rows keep their real folder in
 * `physicalFolder`, so a projected message can always still say where it actually is on the server. Nothing else
 * about the row changes. NEVER use this reader to open a message, to search, or behind a mutation. A mutation reads
 * the current folder to work out what it is moving from, and this reader would answer with a presentation rather than
 * a location. Pass the mirror's own reader to all three.
 */
export function presentationReader(reader: EntityReader, partition: ConsentPartition): EntityReader {
  const project = (m: EngineMessage): EngineMessage | null => {
    const place = partition.placeOf.get(m.id);
    if (place === undefined) return m;
    if (place === null) return null;
    if (place === m.folder) return m;
    return { ...m, folder: place, physicalFolder: m.folder };
  };

  return {
    version: () => reader.version(),
    /* FORWARDED, and the projection adds nothing of its own: it re-places messages the
       partition already decided about, so it is stale exactly when its base reader is. A
       wrapper that dropped these would fall back to nothing — the shell would key its
       derivations on a stamp that never moves. `reader-stamp-forwarding.test.ts` refuses a
       wrapper that answers a stamp its base does not. */
    stampOf: (type) => reader.stampOf(type),
    stampExcept: (ignore) => reader.stampExcept(ignore),
    get<T = unknown>(type: string, id: string): T | undefined {
      const v = reader.get<T>(type, id);
      if (type !== "message" || v === undefined) return v;
      return (project(v as unknown as EngineMessage) ?? undefined) as T | undefined;
    },
    list<T = unknown>(type: string): T[] {
      // The partition's own answer, never stored — see `RETIRED_DECIDED_TYPE`.
      if (type === RETIRED_DECIDED_TYPE) return [...partition.retiredDecided].map((key) => ({ key }) as T);
      if (type === SENT_IN_HISTORY_TYPE) return [...partition.sentInHistory].map((id) => ({ id }) as T);
      if (type !== "message") return reader.list<T>(type);
      /**
       * ITERATE THE BASE READER'S SHARED DATE ORDER, not its raw list. `list()`'s order is
       * unspecified, so any order is legal here — and `project` never touches a date, so the
       * projected rows come out already newest-first. `messagesByDateDesc` OVER THIS PROJECTION
       * then sorts an already-sorted array, which is one O(n) verification pass instead of a
       * whole-mirror sort — and the projection is rebuilt every version (its object identity
       * cannot carry the cache), so without this it paid the full sort on every bump.
       */
      const rows = messagesByDateDesc(reader);
      const out: T[] = [];
      for (const r of rows) {
        const p = project(r);
        if (p) out.push(p as unknown as T);
      }
      return out;
    },
    entries<T = unknown>(type: string): Array<{ id: string; entity: T; seq: number }> {
      const rows = reader.entries<T>(type);
      if (type !== "message") return rows;
      const out: Array<{ id: string; entity: T; seq: number }> = [];
      for (const r of rows) {
        const p = project(r.entity as unknown as EngineMessage);
        if (p) out.push({ id: r.id, entity: p as unknown as T, seq: r.seq });
      }
      return out;
    },
  };
}

/** History's contents. Newest first, read or unread. */
export function historyView(partition: ConsentPartition): readonly EngineMessage[] {
  return partition.history;
}

/** Where a message actually is on the mail server, whatever place it is being presented in. */
export function physicalFolderOf(m: EngineMessage): string {
  return m.physicalFolder ?? m.folder;
}
