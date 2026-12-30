/**
 * Which address is answering — one rule, four surfaces (the old default was the newest message's mailbox: a
 * coin toss re-flipped on every arrival, with no From line on screen). A fresh compose defaults to the OLDEST
 * CONNECTED mailbox, derived every time, nothing stored (the explicit pick is remembered per draft). A compose
 * addressed to a domain the account sends from takes that address and says so; own addresses are read past. A
 * reply keeps the arrival mailbox and says so; a substitution is stated, never refused. A forward is a reply
 * here; a reopened draft is a pick. The value is a mailbox id, never an address. Sendable is `!== "disabled"`
 * (mirrors the server: `error` is an IMAP verdict, SMTP is a different transport); the default still prefers
 * `connected`. Pure: the view renders from these functions and `AppShell` builds the mutation from them.
 */

import { cleanDisplayName, wentToItsPeople } from "@trafficflow/core/mailbox-address";
import { opensWithForwardPrefix } from "@trafficflow/core/reply-subject";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { defaultFrom, isOwnOutbound, messageIdKey, threadOf, type EntityReader, type FromOption } from "@ohmail/client-engine";
import { parseRecipients } from "./compose.js";

/* The options and the default are shared with the phone's composer. */
export { defaultFrom, optionsFromFacts, type FromOption } from "@ohmail/client-engine";

/** The subset of the mirror's `"mailbox"` entity this module reads. */
interface MirrorShape {
  id: string;
  address: string;
}

/**
 * The mirror's `"mailbox"` entities → the options, in mirror order — the demo (`/sync` never
 * emits a mailbox entity; only the FixturesAdapter seeds these rows). `status` is
 * deliberately not read: the fixture shape carries a capitalised display label, not the lifecycle
 * union, so filtering on it would drop every demo mailbox and leave the demo with no From line —
 * the exact silence this gap is about; a seeded mailbox is one somebody put there on purpose.
 * Mirror order rather than `createdAt` because these rows have no such field; the fixture order is
 * authored, so "the first one" is a decision, not a scan artefact.
 */
export function optionsFromMirror(entities: readonly MirrorShape[]): FromOption[] {
  return entities
    .filter((m) => typeof m.id === "string" && m.id.length > 0 && typeof m.address === "string")
    // `maxMessageBytes: null` — a mirror row carries no server announcement, so the compose
    // surface states the product constant here, exactly as it did before the field existed.
    .map((m) => ({ id: m.id, address: m.address, sendable: true, connected: true, maxMessageBytes: null }));
}

/** What a From line shows and what the mutation carries. One object, so they cannot disagree. */
export interface ResolvedFrom {
  /**
   * The id the send must carry, or `null` when the options cannot name one.
   *
   * `null` is "we cannot see this account's mailboxes" (the demo without fixtures, a Cloud tab
   * whose first poll has not landed) — NOT "there are none". The desktop is NOT one of them: its
   * window supplies the same probe on both doors. The caller falls back to the
   * mirror-derived id for the wire and renders no From line, which is what the surface did
   * before this change and is still the honest answer when nothing can be named.
   */
  mailboxId: string | null;
  /** The address to render, or `null` when nothing can be named. */
  address: string | null;
  /** What the selector may offer. Sendable only — a disabled mailbox is never a choice. */
  choices: FromOption[];
  /** True when {@link ResolvedFrom.mailboxId} is NOT the mailbox that was asked for. */
  substituted: boolean;
  /** The address that was asked for and refused, when it can be named. Copy uses it. */
  substitutedFrom: string | null;
  /**
   * What the CHOSEN mailbox's submission server said it will accept, in bytes, or `null`.
   *
   * On this object rather than looked up from `choices` for the reason the whole object exists:
   * the screen and the wire must agree. The From line, the mutation's `mailboxId` and the
   * attachment ceiling the form states are three consequences of ONE resolution, and a surface
   * that re-derived the third from a mailbox id could state a ceiling belonging to a different
   * address than the one it is sending from.
   */
  maxMessageBytes: number | null;
  /**
   * True when the sender was MOVED OFF the derived default because a
   * recipient stands on this mailbox's own domain
   * ({@link domainMatchedFrom}); the surface must say so. It is a change
   * that happened while the user was looking at another field — the only
   * reason it needs a line: false whenever the resolution is what it would
   * have been anyway, including when the matched mailbox IS the default (a
   * notice about a switch nobody made is the same untruth as a switch
   * nobody was told about). Always false on a reply.
   */
  domainMatched: boolean;
}

const NOTHING: ResolvedFrom = {
  mailboxId: null,
  address: null,
  choices: [],
  substituted: false,
  substitutedFrom: null,
  maxMessageBytes: null,
  domainMatched: false,
};

function resting(options: readonly FromOption[], chosen: FromOption | null): ResolvedFrom {
  return {
    mailboxId: chosen?.id ?? null,
    address: chosen?.address ?? null,
    choices: options.filter((o) => o.sendable),
    substituted: false,
    substitutedFrom: null,
    maxMessageBytes: chosen?.maxMessageBytes ?? null,
    domainMatched: false,
  };
}

/**
 * An address folded to the one form this module compares in: trimmed and lowercased, whole. The
 * same normalisation as the server's `awayNormalizeAddress`, written out rather than imported
 * (`app-logic` depends on no server package); one function because three places ask whether an
 * address belongs to the account, and three inline folds drift. Folding the LOCAL PART departs from
 * the RFC, which lets a provider tell `Dana@` from `dana@` — the costs differ: folding too much
 * only declines an auto-switch; folding too little moves the sender of a message the user addressed
 * to themselves, the case this rule exists to leave alone.
 */
export function foldAddress(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * The same address with its `+`-tag removed — the key the own-address question is asked with.
 * `me+notes@acme.example` is `me@` wearing a filing label, and the whole-address comparison read it
 * as a stranger on the account's own domain and moved the sender. A `+` tag is a convention, not a
 * guarantee, so this is a GUESS made only where a wrong guess is cheap: it changes exactly one case
 * — a recipient whose base IS one of the account's own — and the cost of wrong is a declined
 * auto-switch. {@link foldAddress} deliberately does NOT do this: the reply helpers filter
 * recipients out of an envelope, where a wrong guess drops somebody from a reply — the expensive
 * direction. Reply all alone asks it, of a letter that names the reader no other way.
 * A local part beginning with `+` is left whole: no base in front of the tag.
 */
function ownAddressKey(address: string): string {
  const folded = foldAddress(address);
  const at = folded.lastIndexOf("@");
  if (at <= 0) return folded;
  const plus = folded.indexOf("+");
  return plus > 0 && plus < at ? folded.slice(0, plus) + folded.slice(at) : folded;
}

/**
 * Every address the account itself holds, folded — including the ones it cannot send from. The
 * options ARE the account's mailboxes; `optionsFromFacts` maps `GET /mailboxes` whole and a
 * disabled mailbox arrives carrying `sendable: false` rather than being dropped: an address you can
 * no longer send from is still yours, and a message to it is still a message to yourself — the same
 * set, and reason, as the away responder's own-address suppression. No aliases because the product
 * has none; when a mailbox holds several this is the one place they join. Keyed by {@link
 * ownAddressKey}, so the membership test uses the same key.
 */
function ownAddressSet(options: readonly FromOption[]): Set<string> {
  return new Set(options.map((o) => ownAddressKey(o.address)));
}

/**
 * The domain of an address, case-folded — in the WIRE FORM it is stored in, always.
 *
 * `lastIndexOf`, not `indexOf`: an address that reached here has already been through
 * `isEmailAddress`, but a mailbox fact comes from the server and this must not read a local part
 * as a domain if one ever carries an `@`.
 */
function domainOf(address: string): string | null {
  const at = address.lastIndexOf("@");
  if (at < 0) return null;
  const domain = address.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

/**
 * The address the recipient's domain names — or `null`, most of the time (two businesses' addresses
 * share one fresh-compose default, so mail to the other business left from the wrong company). One
 * answer or none: the whole recipient set must point at exactly ONE sendable own mailbox — two own
 * domains, or two own mailboxes on one domain, leave the default alone. Sendable is `!==
 * "disabled"`; a match that has to be undone is worse than none. Wire forms compared (both sides
 * punycode). Your own addresses are not recipients here — read past per RECIPIENT, so a mixed set
 * is decided by the strangers alone; the own set includes disabled mailboxes ({@link
 * ownAddressSet}) and is asked with {@link ownAddressKey}.
 */
export function domainMatchedFrom(
  options: readonly FromOption[],
  recipients: readonly string[],
): FromOption | null {
  const mine = ownAddressSet(options);
  let hit: FromOption | null = null;
  for (const recipient of recipients) {
    if (mine.has(ownAddressKey(recipient))) continue;
    const domain = domainOf(recipient);
    if (domain === null) continue;
    for (const option of options) {
      if (!option.sendable || domainOf(option.address) !== domain) continue;
      if (hit !== null && hit.id !== option.id) return null;
      hit = option;
    }
  }
  return hit;
}

/**
 * Fresh compose — the user's pick if it is still a real choice, else the derived default. A stored
 * pick is REVALIDATED, not trusted: the mailbox it names can be disconnected, and replaying it
 * collects a 409. The fallback is silent for an id this account does not hold, and SAID for a
 * mailbox it holds that can no longer send (`substituted`; a reopened draft has a sender). The
 * recipient gets a vote only while nobody has picked: the gate is `picked === null` — the FIELD's
 * state — so once set, no later To edit moves the sender; a reopened draft arrives set from its
 * row, deliberately not re-derived (a pre-rule draft keeps its stale sender — the smaller, visible
 * error). Nothing here writes `fromMailboxId`: the match is re-derived per render, so deleting the
 * recipient un-switches. To line only — a bystander's Cc domain must not decide who is writing.
 */
export function resolveComposeFrom(
  options: readonly FromOption[],
  picked: string | null,
  recipientLine = "",
): ResolvedFrom {
  if (options.length === 0) return NOTHING;
  const kept = picked === null ? null : options.find((o) => o.id === picked && o.sendable) ?? null;
  if (kept) return resting(options, kept);
  const derived = defaultFrom(options);
  if (picked !== null) {
    /* A KNOWN pick that cannot send — a reopened draft of a removed mailbox, which the removal
       keeps. The same address on another row is the same identity, taken silently;
       anything else is a substitution and is said. An unknown id stays the silent fallback. */
    const refused = options.find((o) => o.id === picked) ?? null;
    if (refused === null) return resting(options, derived);
    const same = options.find((o) => o.sendable && foldAddress(o.address) === foldAddress(refused.address));
    if (same) return resting(options, same);
    if (derived === null) return resting(options, null);
    return { ...resting(options, derived), substituted: true, substitutedFrom: refused.address };
  }
  const matched = domainMatchedFrom(
    options,
    parseRecipients(recipientLine).addresses.map((a) => a.address),
  );
  if (matched === null || matched.id === derived?.id) return resting(options, matched ?? derived);
  return { ...resting(options, matched), domainMatched: true };
}

/**
 * Reply / forward — the mailbox the message arrived in, and the substitution said out loud. `inherited` is
 * `parent.mailboxId`, what `Engine.enrich` already puts on the wire; this makes it visible and handles the one
 * case where it is unavailable. A reply has a right answer — the address the sender wrote to — so sending from
 * a different one is announced (`substituted`), unlike the compose fallback. It never blocks: a disabled parent
 * mailbox with a sendable default still sends (the server's 409 is the backstop). A mailbox absent from the
 * options counts as substituted — the caller must pass `[]`, never a partial list, when it cannot see. An
 * explicit pick is a statement, not a substitution: it stands with `substituted` FALSE; a pick that no longer
 * names a sendable option is dropped and the inherited derivation runs verbatim.
 */
export function resolveReplyFrom(
  options: readonly FromOption[],
  inherited: string | null,
  override: string | null = null,
): ResolvedFrom {
  if (options.length === 0) return NOTHING;
  if (override !== null) {
    const picked = options.find((o) => o.id === override && o.sendable) ?? null;
    if (picked) return resting(options, picked);
  }
  const own = inherited === null ? null : options.find((o) => o.id === inherited) ?? null;
  if (own?.sendable) return resting(options, own);
  const chosen = defaultFrom(options);
  return {
    mailboxId: chosen?.id ?? null,
    address: chosen?.address ?? null,
    choices: options.filter((o) => o.sendable),
    // Nothing to substitute WITH is not a substitution — it is a send that cannot happen, and
    // the server says so in words. Claiming one here would name an address we are not using.
    substituted: chosen !== null && inherited !== null,
    substitutedFrom: chosen !== null && inherited !== null ? own?.address ?? null : null,
    // The SUBSTITUTE's ceiling, not the inherited mailbox's: this reply leaves from `chosen`, so
    // the number a surface states has to be the one that will actually be enforced.
    maxMessageBytes: chosen?.maxMessageBytes ?? null,
    // NEVER on a reply. Its sender is the mailbox the message ARRIVED IN — a fact about the
    // conversation — so who the answer is addressed to has no say in it, and this function is
    // handed no recipients to change its mind with.
    domainMatched: false,
  };
}

/** The people one letter names: what an audience is read from. */
export interface LetterPeople {
  from: EmailAddress;
  to: readonly EmailAddress[];
  cc?: readonly EmailAddress[];
  /** Whom the author asks to answer (`Reply-To`); empty or absent: the author. */
  replyTo?: readonly EmailAddress[];
  /** Everybody who wrote it, where there are several. */
  authors?: readonly EmailAddress[];
  /** Where it lies, which tells a letter one sent from one that only bears one's own address. */
  folder?: EngineMessage["folder"];
  mailboxId?: EngineMessage["mailboxId"];
  local?: EngineMessage["local"];
  /** What its mail service said of the address it claims to come from. */
  authVerdict?: EngineMessage["authVerdict"];
}

/** Whether a letter lies where the account's own sent ones do; `null` where its place is not told. */
const isSentCopy = ({ folder, mailboxId, local }: LetterPeople): boolean | null =>
  folder === undefined || mailboxId === undefined ? null : isOwnOutbound({ folder, mailboxId, local });

/**
 * The mailbox's own address as the mirror holds it, for the window in which the account's addresses have not answered
 * (`GET /mailboxes` has not come back). `null` where no row is at hand or the server does not count it as own — the
 * same reading the consent partition's own-address fold makes of the mirror's `mailbox` rows.
 */
export function mailboxAddressOf(
  reader: EntityReader | null | undefined,
  mailboxId: string | undefined,
): string | null {
  if (reader == null || mailboxId == null) return null;
  const row = reader.get<{ address?: unknown; addressIsOwn?: unknown }>("mailbox", mailboxId);
  return row != null && row.addressIsOwn !== false && typeof row.address === "string" && row.address !== ""
    ? row.address
    : null;
}

/**
 * One's own addresses, and the one a letter in the Sent folder left from: it says so itself where the mailboxes have
 * not answered yet and where the address has since been removed from the account. While the account's own addresses
 * have not answered at all, the mailbox the letter lies in says one of its own — read from the mirror, passed by the
 * callers — so a letter claiming that address is answered like one of one's own, not like a stranger's.
 */
function ownOver(
  letter: LetterPeople,
  ownAddresses: readonly string[],
  mailboxAddress: string | null = null,
): ReadonlySet<string> {
  const loaded = ownAddresses.length > 0 || mailboxAddress === null ? ownAddresses : [mailboxAddress];
  const own = isSentCopy(letter) === true ? [...loaded, letter.from.address] : loaded;
  return new Set(own.map(foldAddress));
}

/**
 * WHOM A LETTER ASKS TO ANSWER: its Reply-To, else everybody who wrote it. The reader's own addresses are nobody to
 * answer, so a Reply-To that names only them says nothing and the author stands.
 */
function askedToAnswer(letter: LetterPeople, mine: ReadonlySet<string>): readonly EmailAddress[] {
  const reachable = (people: readonly EmailAddress[] | undefined) =>
    (people ?? []).filter((p) => p.address !== "" && !mine.has(foldAddress(p.address)));
  const asked = reachable(letter.replyTo);
  if (asked.length > 0) return asked;
  const wrote = reachable(letter.authors);
  return wrote.length > 0 ? wrote : [letter.from];
}

/**
 * Who a reply is addressed to: whom the letter asks to answer (its Reply-To, else its authors), UNLESS you wrote it.
 * A form on one's own site that writes from one's own address to one's own address alone is answered to the person who
 * filled it in; as soon as somebody else stands among the recipients, they are the ones answered — Reply-To never
 * takes the answer from them. A domain verdict cannot tell which mailbox wrote, and decides nothing here. While the
 * account's own addresses have not answered, the mailbox the letter lies in (`mailboxAddress`, read from the mirror)
 * stands in for them. Returns `null` where the answer goes to the From alone (`Engine.enrich` keeps owning that default).
 */
export function replyRecipients(
  parent: LetterPeople,
  ownAddresses: readonly string[],
  mailboxAddress: string | null = null,
): EmailAddress[] | null {
  const mine = ownOver(parent, ownAddresses, mailboxAddress);
  const asked = askedToAnswer(parent, mine);
  if (mine.has(foldAddress(parent.from.address))) {
    const others = (parent.to ?? []).filter((r) => r.address !== "" && !mine.has(foldAddress(r.address)));
    return others.length > 0 ? others : [...asked];
  }
  const plain = asked.length === 1 && foldAddress(asked[0]!.address) === foldAddress(parent.from.address);
  return plain ? null : [...asked];
}

/** How many letters of one's own in a row are followed back to the one they answer. */
const OWN_LETTERS_MAX = 20;

/**
 * THE LETTER ONE'S OWN ANSWERED. An own letter names only whom that one letter went to, so Reply all on it takes the
 * people of the letter it answered as well: the one its reference names, past further letters of one's own. Everybody
 * the own letter went to has to stand on it. A forward carries a reference too, and the people of what was forwarded
 * are not the conversation it began. `null` for a letter somebody else wrote and wherever any of this is not known.
 */
export function answeredBefore(
  reader: EntityReader,
  parent: Pick<EngineMessage, "id" | "from" | "to" | "cc" | "sentBcc" | "answersId" | "subject"> & LetterPeople,
  ownAddresses: readonly string[],
  mailboxAddress: string | null = null,
): LetterPeople | null {
  const mine = ownOver(parent, ownAddresses, mailboxAddress);
  if (!mine.has(foldAddress(parent.from.address)) || opensWithForwardPrefix(parent.subject ?? "")) return null;
  const wentTo = [...(parent.to ?? []), ...(parent.cc ?? []), ...(parent.sentBcc ?? [])];
  const byId = new Map(
    threadOf(reader, parent.id).flatMap((m) => (m.messageIdHeader ? [[messageIdKey(m.messageIdHeader), m] as const] : [])),
  );
  let named = parent.answersId;
  for (let i = 0; i < OWN_LETTERS_MAX && named !== undefined; i++) {
    const letter = byId.get(named);
    if (letter === undefined) return null;
    if (!mine.has(foldAddress(letter.from.address))) return wentToItsPeople(wentTo, letter, mine) ? letter : null;
    named = letter.answersId;
  }
  return null;
}

/** The reply-all envelope: who stands on the To line, and who rides Cc. */
export interface ReplyAllRecipients {
  to: EmailAddress[];
  cc: EmailAddress[];
}

/**
 * Who a reply to all is addressed to — or `null` when "all" is nobody beyond the plain reply. The `null` is the
 * visibility rule: a surface offers Reply all exactly when this returns an envelope, and the send path asks the SAME
 * call. Envelope: the plain reply's own people lead To, then every other To recipient minus the reader; the parent's Cc
 * keeps its line minus the reader; nobody twice. A letter with a Reply-To leaves its From out unless a line names it:
 * the author asked for answers elsewhere, and the other mail apps read it so. A letter of one's own also takes the
 * people of the letter it answered (`answered`, from {@link answeredBefore}). No `ownAddresses`: offered from two
 * DISTINCT recipients, withheld at one. Distinct people, not header slots: `to + cc` once counted one address on both
 * lines as two, offering Reply all on a 1:1 message.
 */
export function replyAllRecipients(
  parent: LetterPeople,
  ownAddresses: readonly string[],
  answered: LetterPeople | null = null,
  mailboxAddress: string | null = null,
): ReplyAllRecipients | null {
  const mine = ownOver(parent, ownAddresses, mailboxAddress);
  const cc = parent.cc ?? [];
  /** An older letter can lack the whole To line; treat it as empty, as above for Cc. */
  const listed = parent.to ?? [];
  const plain = replyRecipients(parent, ownAddresses, mailboxAddress) ?? [parent.from];
  // A letter that names no address of the reader's as it is reached them under a `+` tag of one: that tag is the reader.
  const byTag = ![parent.from, ...listed, ...cc].some((r) => mine.has(foldAddress(r.address)));
  /** One appearance per address across BOTH lines, the plain reply's people and the reader excluded. */
  const seen = new Set(plain.map((p) => foldAddress(p.address)));
  const others = (list: readonly EmailAddress[]): EmailAddress[] =>
    list.filter((r) => {
      const a = foldAddress(r.address);
      if (a === "" || mine.has(a) || (byTag && mine.has(ownAddressKey(a))) || seen.has(a)) return false;
      seen.add(a);
      return true;
    });
  const toOthers = others(listed);
  const ccOthers = others(cc);
  const toBefore = answered ? others([...askedToAnswer(answered, mine), ...(answered.to ?? [])]) : [];
  const ccBefore = answered ? others(answered.cc ?? []) : [];
  if (toOthers.length + ccOthers.length + toBefore.length + ccBefore.length === 0) return null;
  // Reader unknown: one listed PERSON is (almost always) the reader — see the header. Folded
  // across both lines, so one address in To and Cc counts once instead of filling the quota.
  if (mine.size === 0 && new Set([...listed, ...cc].map((r) => foldAddress(r.address))).size < 2) return null;
  // A note to oneself has nobody of its own to lead the line; whoever it answered does.
  const lead = plain.filter((p) => !mine.has(foldAddress(p.address)));
  const to = [...lead, ...toOthers, ...toBefore];
  const copied = [...ccOthers, ...ccBefore];
  // Written to oneself with others only in copy: the answer is for them, and nobody writes to themselves.
  return to.length > 0 ? { to, cc: copied } : { to: copied, cc: [] };
}

/* ── the editable reply envelope ───────────────────────────────────────────────────────── */

/**
 * WHAT THE USER TYPED OVER THE COMPUTED AUDIENCE — three wire strings, or `null` for a head
 * nobody has opened.
 *
 * `null` is load-bearing: it means "the computed envelope applies", and the computed path
 * below is byte-for-byte what `sendReply` always built — so a reply whose recipients were
 * never touched sends exactly what it sent before this field existed. The strings are the
 * same comma-separated wire shape `ComposeFields.to` holds, edited by the same chip field.
 */
export interface ReplyEnvelopeEdit {
  to: string;
  cc: string;
  bcc: string;
}

/** The reply envelope as it would go on the wire, plus the entries that refused to parse. */
export interface ReplyEnvelopePlan {
  /** `null` ⇒ the field stays off the mutation and `Engine.enrich` keeps owning the default. */
  to: EmailAddress[] | null;
  cc: EmailAddress[] | null;
  bcc: EmailAddress[] | null;
  invalid: { to: string[]; cc: string[]; bcc: string[] };
}

/**
 * One envelope for a reply — the computed audience, or the user's edit of it. `composePlan`'s
 * discipline: the Write editor (`packages/app/src/write`) judges the lock with this and `AppShell.sendReply` builds the wire from
 * it, so the head, the button and the envelope cannot be three opinions. Untouched (`edit ===
 * null`): exactly the derivation `sendReply` always made — `replyAllRecipients`, `replyRecipients`
 * where the answer does not go to the From alone, else `null` so `Engine.enrich` keeps deriving `[parent.from]`;
 * `bcc` is NEVER derived — a blind recipient exists only when somebody typed one. Edited: parsed
 * with the compose form's own parser and rule. A typo in any row empties the whole envelope, so
 * `canSend` refuses the send.
 */
export function replyEnvelopePlan(
  parent: LetterPeople | null,
  ownAddresses: readonly string[],
  replyAll: boolean,
  edit: ReplyEnvelopeEdit | null,
  answered: LetterPeople | null = null,
  mailboxAddress: string | null = null,
): ReplyEnvelopePlan {
  const none = { to: [], cc: [], bcc: [] };
  if (edit === null) {
    const all =
      replyAll && parent ? replyAllRecipients(parent, ownAddresses, answered, mailboxAddress) : null;
    const to = all ? all.to : parent ? replyRecipients(parent, ownAddresses, mailboxAddress) : null;
    return { to, cc: all && all.cc.length > 0 ? all.cc : null, bcc: null, invalid: none };
  }
  const to = parseRecipients(edit.to);
  const cc = parseRecipients(edit.cc);
  const bcc = parseRecipients(edit.bcc);
  const anyInvalid = to.invalid.length + cc.invalid.length + bcc.invalid.length > 0;
  return {
    to: anyInvalid ? [] : to.addresses,
    cc: anyInvalid || cc.addresses.length === 0 ? null : cc.addresses,
    bcc: anyInvalid || bcc.addresses.length === 0 ? null : bcc.addresses,
    invalid: { to: to.invalid, cc: cc.invalid, bcc: bcc.invalid },
  };
}

/**
 * The plan's recipient fields exactly as the mutation carries them. One spread, used by BOTH
 * the lock (the Write editor → `canSend`) and the wire (`AppShell.sendReply`) — a key present in
 * one and absent in the other is how a button and an envelope drift apart.
 */
export function replyEnvelopeOnWire(
  plan: ReplyEnvelopePlan,
): { to?: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[] } {
  return {
    ...(plan.to !== null ? { to: plan.to } : {}),
    ...(plan.cc !== null ? { cc: plan.cc } : {}),
    ...(plan.bcc !== null ? { bcc: plan.bcc } : {}),
  };
}

/** Quote display names that would otherwise change the boundaries of a chip. */
export function formatRecipientLine(list: readonly EmailAddress[]): string {
  return list
    .map(({ name: raw, address }) => {
      if (!raw || /[\r\n]/.test(raw)) return address;
      const name = cleanDisplayName(raw);
      if (!name) return address;
      const display = /[<>,;"\\]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : name;
      return `${display} <${address}>`;
    })
    .join(", ");
}

/**
 * The same line, ENDING IN A SEPARATOR — the prefill for a field whose entries are settled.
 *
 * `splitRecipients` reads the final segment of the value as the tail still being typed, so a
 * prefill that stops at the last address renders that address as raw text in the input — no ×,
 * typing appends to it — while everything before it is a chip. A stored recipient is settled,
 * not half-typed, so every surface that seeds a recipient field from ADDRESSES (a reopened
 * draft, the reply head opening for edit, the contact popover's Write) ends the string with
 * `", "`; `parseRecipients` ignores the empty segment, so nothing on the wire changes.
 */
export function formatRecipientChips(list: readonly EmailAddress[]): string {
  const line = formatRecipientLine(list);
  return line === "" ? "" : `${line}, `;
}
