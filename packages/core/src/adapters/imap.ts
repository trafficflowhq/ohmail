import { cleanDisplayName } from "../mailbox-address.js";
import { createHash, randomUUID } from "node:crypto";
import { Transform, type Readable, type Writable } from "node:stream";
import {
  ImapFlow, type FetchMessageObject, type FetchOptions, type FetchQueryObject, type ImapFlowOptions,
  type ListResponse, type MailboxObject, type SequenceString, type StatusObject,
} from "imapflow";
import nodemailer, { type Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import type Mail from "nodemailer/lib/mailer/index.js";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";

/**
 * The longest subject ingest will keep, and it CLAMPS rather than refuses. A `Subject:` is
 * sender-chosen with no RFC 5322 ceiling (the 998 octets bound a line, and headers fold), and it
 * reaches a column, a snippet, the search index and every list DTO. It clamps because the mailbox
 * is the master and this is inbound — refusing would lose delivered mail to defend a number;
 * outbound refuses instead, since the caller composed the value. The clamp is also what keeps
 * `DRAFT_SUBJECT_MAX_CHARS` (8 192) safe: a reply inherits the subject plus `Re: `, and without
 * an ingest ceiling a sender could make their own message unrepliable. 2 000 is far above
 * anything real and far below a cost.
 */
export const INGEST_SUBJECT_MAX_CHARS = 2000;

/** A received subject, clamped. See {@link INGEST_SUBJECT_MAX_CHARS}. */
export function ingestSubject(v: string | null | undefined): string {
  return cut(v ?? "", INGEST_SUBJECT_MAX_CHARS);
}

// Clamping must not split an emoji pair: when the cut falls between the two
// halves, drop both so the result ends on a complete character.
function cut(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const high = value.charCodeAt(limit - 1);
  const low = value.charCodeAt(limit);
  const splitsPair = high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
  return value.slice(0, splitsPair ? limit - 1 : limit);
}

/**
 * The longest display name ingest will keep — the subject's rule, one field along. A plain Reply
 * copies the parent's `from`, name included, into the draft's recipient, and
 * `RECIPIENT_NAME_MAX_CHARS` bounds a name on the way out — so a sender using a longer display
 * name would make their own message unrepliable through the ordinary UI, with the refusal naming
 * a limit on a value the user never typed. Clamp what arrives, refuse what is authored. The
 * number restates `RECIPIENT_NAME_MAX_CHARS` rather than importing it because `packages/core`
 * does not depend on `packages/services`; the census pins the two together.
 */
export const INGEST_DISPLAY_NAME_MAX_CHARS = 100;

/** A received display name, clamped. `null` stays `null` — absent is not the same as empty. */
export function ingestDisplayName(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return cut(cleanDisplayName(v), INGEST_DISPLAY_NAME_MAX_CHARS);
}
// The connection class `SMTPTransport.verify()` drives internally. Imported directly for the one
// thing `verify()` cannot do — see {@link verifySmtpLogin}.
import SMTPConnection from "nodemailer/lib/smtp-connection/index.js";
// The XOAUTH2 authenticator `SMTPConnection.login` requires for a bearer-token AUTH. Imported
// directly for the same reason as the connection class above: `SMTPTransport` builds one internally
// and exports no handle on it. See {@link loginAuth}.
import XOAuth2 from "nodemailer/lib/xoauth2/index.js";
// `../mail.js`, not `../index.js`: the IMAP adapter needs the mail half only, and the default
// barrel would pull the classifier and drafter prompts into every artifact that opens a mailbox.
import {
  messageFingerprint, messageFingerprintV2, normalizeMessageId, normalizeMime, isStorableMessageId,
  fingerprintDedupKey, isFingerprintDedupKey, legacyDedupKey, runtimeDedupKey, verifiesLegacyIdentity,
  type Change, type NativeLocator, type AdapterPort, type NormalizedMessage,
  // The folder-scan port this class also satisfies. It arrives from the same mail-half entry as
  // the other two ports, which is the point of moving it there: the adapter states what it
  // offers without naming the migration that consumes it.
  type FolderScanner,
  // The one spelling of this adapter's "not at that locator any more" code. It lives on a leaf so
  // the service layer can recognise the refusal without importing this file (and `imapflow` with
  // it); `MessageGoneError` is built from it here so the class and the predicate cannot drift.
  MESSAGE_GONE_CODE,
  type MimeStructure, type AttachmentMeta,
} from "../mail.js";
import { structureOf } from "./imap-structure.js";
import { enumerateSections, isFileNode, locateSections, nonFileSections, transferDecoded } from "../mime-sections.js";
import { googleAppPassword } from "./google-auth.js";
import { HISTORY_TURN_MS, HISTORY_DAILY_BYTES, HISTORY_DAY_MS, MAX_PROVIDER_WAIT_MS, HistoryMembership, HistoryPace, historyExpiry, historyPace, historyPolicy, membershipWindow, providerRefusal, type ImapHistoryState, type ImapHistoryStore } from "./imap-history.js";
import {
  WATCHED_FOLDERS, OHMAIL_FOLDERS, DEFAULT_NET_TIMEOUTS, DEFAULT_SENT_SCAN_MESSAGES, SENT_HEAD_FIELDS,
  DEFAULT_SYNC_BATCH_MAX_MESSAGES, DEFAULT_SYNC_BATCH_MAX_BYTES, DEFAULT_SYNC_BATCH_MAX_FLAGS,
  passiveFolderExclusion, inOhmailNamespace,
  imapTlsFloor, smtpTlsFloor, loopbackDialPin, LOCALHOST_DIAL_ADDRESS,
  type ImapConfig, type ImapAdapterOpts, type ImapCapabilities, type MailboxAdapter, type SentHead, type TlsPin,
  newImapTurnDiagnostics, type ImapCursor, type ChangeBatch, type ChangeBudget, type ImapTurnDiagnostics, type PersistedFolderCursor, type FolderCursor,
  type BudgetStop, type MessageSite,
  type KnownEntry,
  type OutboundMessage, type SendOptions, type SendResult, type FetchedPart, type FetchPartOptions, type StreamedPart,
  type FetchRawOptions, type NetTimeouts, type FetchByUidOptions, type TargetedFetch,
  type ImapAuth, type ImapOAuthAuth, type ResolvedImapAuth,
  FILING_BATCH_MAX, type MoveManyResult,
  WriteDeclinedError, type WriteDoor, type MailboxWriteKind,
  type FolderSweepFence, type FolderSweepResult, type FolderDeleteOutcome,
  PASSIVE_EXCLUDED_SPECIAL_USE, type SpecialFolders,
  type FolderKeysAnswer, type UidsHeldAnswer, type MessageIdsGoneAnswer,
  type LetterAsk, type LetterVerdict, type FindLettersAnswer,
} from "./imap-types.js";
// The News pile's resolver (0.22): the adapter is the one place canonical names meet the live
// tree, so `toServerPath` routes both spellings onto the folder the mailbox actually has.
import {
  NEWS_FOLDER, LEGACY_NEWS_FOLDER, SENT_SHAPED_PATHS, canonicalDestination, pileFolder,
} from "../types.js";
import { refusedAtEndOfData, SendNotSubmitted, SentCopyAppendFailed, submissionNeverOffered } from "../send.js";
// The SSRF gate's other half. `pinned-fetch.ts` owns it because a pin and a gate are one
// mechanism (its header says so); this file is the mail-leg consumer — see `ImapConfig.pin`.
import { pinnedLookup } from "../net/pinned-lookup.js";
import {
  AmbiguousMetaFolderError, LeaseUnavailableError, META_FOLDER,
  type OrganizerFolderAccess,
  makeLeaseIo, makeLeasePeekIo, makeRequestReaderIo, makeRequestOrganizerIo, personalNamespacesOf,
  greetsAsDavMail, resolveOhmailFolder,
  type LeaseImapClient, type LeaseIo, type LeasePeekIo, type MetaNamespaceSource,
  type RequestReaderIo, type RequestOrganizerIo,
} from "./organizer-lease.js";
import { makeProfileIo, type ProfileImapClient, type ProfileIo } from "./organizer-profile.js";
import { decideFolderRole, type FolderRole, type RoleContext, type RoleFolder } from "./folder-roles.js";
// The HARD per-message ceiling `normalizeMime` enforces after a download — imported so
// `fetchCapped` can enforce the same number BEFORE the download, from RFC822.SIZE alone.
import { MAX_RAW_MESSAGE_BYTES, withCalendarMethod } from "../mime.js";
import { mailDate } from "../mail-date.js";
// THE CEILINGS ON SERVER-CHOSEN VALUES. `imap-bounds.ts` carries the whole argument — the short
// version is that the user picks their own mail server and the worker process is shared, so every
// count, size and wait this file accepts from that server is a lever on other people's mail.
import {
  ImapBoundExceeded, ImapDeadline, boundedCollect, boundedFetch, boundListResponse, boundSearchResult,
  boundEnvelopeAddresses, bodyOverrunCeiling, minOf, slicedFetch,
  IMAP_ENUM_MAX_UIDS, IMAP_SEARCH_MAX_UIDS, IMAP_CANDIDATE_BODY_PROBES_MAX,
  IMAP_FLAG_SCAN_MAX_ROWS, IMAP_SAMPLE_MAX_ROWS, SENT_HEAD_MAX_BYTES, SENT_HEADS_FIRST_PAGE, SENT_HEADS_MAX_BYTES, SENT_HEADS_PAGE,
  IMAP_READ_DEADLINE_MS, IMAP_CYCLE_DEADLINE_MS,
} from "./imap-bounds.js";
import type { MetaIdentity } from "./meta-memo.js";
import { FOLDER_SWEEP_MS, FolderSkip, folderKeysOf } from "./folder-skip.js";
// THE EPOCH REPRESENTATION. A UIDVALIDITY is a named epoch or nothing; `0`, an absent field and
// `String(undefined)` are all the same state, and this module is the only place that says so.
import {
  epochOf, epochOfRef, epochVerdict, sameEpoch, uidRefsAtEpoch, UNKNOWN_EPOCH, type UidRef,
} from "../epoch.js";

// Re-export the adapter types + folder constants so consumers can import them from this entrypoint.
export * from "./imap-types.js";
export { MAX_PROVIDER_WAIT_MS, providerRefusal } from "./imap-history.js";
// …and the epoch door, so the worker and the API compare epochs through the same three answers
// this file does rather than each spelling `!== "0"` its own way.
export * from "../epoch.js";
// …and the server-value ceilings, so a consumer bounding its own IMAP read reaches for the same
// numbers rather than inventing a second set.
export * from "./imap-bounds.js";
// The shared credential→auth builder lives beside the adapter and is reached through the same
// entrypoint every dialer already imports, so no site has to reinvent the `authType` branch.
export * from "./imap-auth.js";
// …and Google's sign-in refusal hint and its App Password rule, pure, for the probe and both engines.
export * from "./google-auth.js";

/** ref === `${uidvalidity}:${uid}` */
export function makeRef(uidValidity: bigint | number | string, uid: number): string { return `${uidValidity}:${uid}`; }
export function parseRef(ref: string): { uidValidity: string; uid: number } {
  const [v, u] = ref.split(":");
  return { uidValidity: v ?? "0", uid: Number(u) };
}

/**
 * The Junk window's page bound — newest 50 headers per read.
 * {@link ImapAdapter.listFolderPage} clamps every caller to it, so a Junk folder holding years
 * of mail still answers one bounded page whatever a request asks for.
 */
export const FOLDER_PAGE_MAX = 50;

/** One header row of a {@link ImapAdapter.listFolderPage} answer. Facts only, never a `Change`. */
export interface FolderPageItem {
  uid: number;
  /** The message's SEQUENCE number at read time — the pagination watermark, epoch-scoped. */
  seq: number;
  subject: string;
  from: { name: string | null; address: string };
  /** Sender's Date header, INTERNALDATE as the fallback; `null` when neither parses. */
  date: string | null;
  messageIdHeader: string | null;
  seen: boolean;
}

/** A bounded, newest-first header page of one folder. See {@link ImapAdapter.listFolderPage}. */
export interface FolderPage {
  /** The folder's UIDVALIDITY at read time — a caller's cursor is void when this changes. */
  uidValidity: string;
  /** How many messages the folder holds in total (the page is at most {@link FOLDER_PAGE_MAX}). */
  total: number;
  items: FolderPageItem[];
  /**
   * Pass back as `beforeSeq` (with this answer's `uidValidity` as `expectUidValidity`) for the
   * next-older page; `null` when this page reached the folder's oldest message.
   */
  nextBeforeSeq: number | null;
}

/**
 * A bounded search answer over one folder — the Junk window's search-append half
 * ({@link ImapAdapter.searchFolderPage}). Newest matches first, at most {@link FOLDER_PAGE_MAX}.
 */
export interface FolderSearchPage {
  /** The folder's UIDVALIDITY at read time — every row's epoch. */
  uidValidity: string;
  items: FolderPageItem[];
  /** The server matched MORE than the page carried — the answer is the newest slice of the hits. */
  truncated: boolean;
  /** Resume below this message while the folder is still at the same epoch. */
  next?: UidRef;
}

/**
 * ONE FOLDER'S STATUS, as the mailbox self-check reads it ({@link ImapAdapter.folderStatus}).
 * `absent`: the server refused and its LIST names no such folder. `refused`: any other refusal on
 * a live connection. `short`: an answer missing MESSAGES or UIDVALIDITY, which compares nothing.
 * `dropped`: the connection was gone before or during the ask. A missed deadline throws instead.
 */
export type FolderStatusAnswer =
  | { k: "status"; messages: number; uidValidity: string; uidNext: number | null }
  | { k: "absent" } | { k: "refused" } | { k: "short" } | { k: "dropped" };

/**
 * The slice of imapflow's `StatusObject` the passive skip reads — see
 * {@link ImapAdapter.unchangedPassive}. Named locally so a test fake can supply the four fields
 * without constructing the library's whole response shape.
 */
export type QuietFolder = { uidValidity: string; uidNext: number; messages: number; highestModseq: string };
export interface QuietSnapshot {
  at: number;
  events: number;
  selectedInbox?: boolean;
  connection: number;
  folders: ReadonlyMap<string, QuietFolder>;
  meta?: QuietFolder;
}
export function sameQuietFolder(previous: QuietFolder, current: QuietFolder) {
  return previous.highestModseq !== "0" && previous.uidNext !== 0
    && sameEpoch(epochOf(previous.uidValidity), epochOf(current.uidValidity))
    && previous.messages === current.messages && previous.uidNext === current.uidNext
    && previous.highestModseq === current.highestModseq;
}

export function sameQuietFolders(before: QuietSnapshot["folders"], after: QuietSnapshot["folders"]) {
  if (!before.has("INBOX") || before.size !== after.size) return false;
  for (const [name, previous] of before) {
    const current = after.get(name);
    if (!current || !sameQuietFolder(previous, current)) return false;
  }
  return true;
}

type FolderStatus = Pick<StatusObject, "messages" | "uidNext" | "highestModseq" | "uidValidity">;

/** The SERVER's role flag on a LIST entry, for the passive rule — never imapflow's name guess. */
function serverRoleFlag(flags: ReadonlySet<string> | undefined): string | null {
  for (const f of flags ?? []) if (PASSIVE_EXCLUDED_SPECIAL_USE.has(String(f).toLowerCase())) return String(f);
  return null;
}

/** The read flag under any server spelling: \SEEN, \seen, \Seen — the fast path is the canonical one. */
function hasSeenFlag(flags: ReadonlySet<string> | undefined): boolean {
  if (flags?.has("\\Seen")) return true;
  for (const f of flags ?? []) if (String(f).toLowerCase() === "\\seen") return true;
  return false;
}


/**
 * THE ANNOUNCEMENTS OF A SERVER THAT FILES EVERY SMTP SUBMISSION INTO SENT ITSELF. Gmail's IMAP
 * says `X-GM-EXT-1` and saves each message its SMTP accepted under Sent Mail, so an APPEND after
 * the submission is a second copy in every client reading the folder. Read from the capability,
 * never the host name: a Google Workspace domain is Gmail under any name. Outlook.com and
 * Microsoft 365 file submissions too and announce nothing that says so: they accept third-party
 * IMAP and SMTP only through Microsoft OAuth, so a Microsoft OAuth mailbox is read as one.
 */
export const FILES_SUBMISSIONS_CAPABILITIES: readonly string[] = ["X-GM-EXT-1"];

/**
 * How a send looks for such a server's own copy: immediately, then after each wait, all inside one
 * wall clock that also bounds every command of the look. A copy not found inside it is never
 * replaced by an APPEND: the send records no Sent locator and the Sent-folder pass writes the row.
 */
export const SERVER_SENT_COPY_LOOK_WAITS_MS: readonly number[] = [250, 500, 1_000, 1_250];
export const SERVER_SENT_COPY_FIND_MS = 5_000;

const toMs = (d: unknown): number | null => {
  if (d == null) return null;
  const ms = typeof d === "number" ? d : mailDate(d)?.getTime() ?? Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * How old is this message — the one number the backfill orders by. Not INTERNALDATE alone: a
 * migration tool that APPENDs without one stamps every message with the import time, and a
 * constant key orders nothing — the backfill falls back to UID order, the defect. Not the `Date:`
 * header alone: it is sender-written, and trusting it hands the head of every backfill to whoever
 * stamps `Date: 2099`. The rule: a message cannot be newer than the moment the server received it
 * — the sender's date when earlier than the server's, otherwise the server's; no `Date:` falls
 * through to INTERNALDATE; neither present sorts as 0, oldest, never a throw.
 */
export function arrivalKey(internalDate: unknown, headerDate: unknown): number {
  const internal = toMs(internalDate);
  const header = toMs(headerDate);
  if (internal === null) return header ?? 0;
  if (header === null) return internal;
  return header < internal ? header : internal;
}

/**
 * The backfill's selection order: newest arrival first, UID descending to break ties. Pure and
 * exported so the rule is testable without a server. The tiebreak is not cosmetic: on
 * second-granular dates, and on the flattened migration {@link arrivalKey} describes where every
 * key is identical, it is the only discriminator left — and falling back to UID descending is
 * exactly the prior behaviour, so the worst case of this change is the behaviour before it.
 */
export function orderCandidates(uids: readonly number[], dates: ReadonlyMap<number, number>): number[] {
  return [...uids].sort((a, b) => (dates.get(b) ?? 0) - (dates.get(a) ?? 0) || b - a);
}

/**
 * UIDs as IMAP sequence sets, in the order given: consecutive UIDs collapse to `a:b`, each set
 * holds at most `maxRuns` ranges and `maxUids` UIDs. A first import's unknown set is the whole
 * folder: as comma lists 25 000 UIDs were fifty commands, packed they are two.
 */
export function uidSetChunks(
  uids: readonly number[], maxRuns: number, maxUids: number,
): Array<{ set: string; uids: number[] }> {
  const out: Array<{ set: string; uids: number[] }> = [];
  let runs: Array<[number, number]> = [];
  let members: number[] = [];
  const flush = (): void => {
    if (members.length === 0) return;
    out.push({ set: runs.map(([lo, hi]) => (lo === hi ? `${lo}` : `${lo}:${hi}`)).join(","), uids: members });
    runs = [];
    members = [];
  };
  for (const u of uids) {
    const last = runs[runs.length - 1];
    const extendsLast = last !== undefined && (u === last[0] - 1 || u === last[1] + 1);
    if (members.length >= maxUids || (!extendsLast && runs.length >= maxRuns)) flush();
    const run = runs[runs.length - 1];
    if (run !== undefined && u === run[0] - 1) run[0] = u;
    else if (run !== undefined && u === run[1] + 1) run[1] = u;
    else runs.push([u, u]);
    members.push(u);
  }
  flush();
  return out;
}

/**
 * The complete `ImapFlow` option set for a config — the whole thing, not just the TLS part. One
 * place where a `secure: false` from the onboarding request body becomes a socket, and it cannot
 * be reached without the TLS floor: {@link imapTlsFloor} is spread in here, not at the call site,
 * so reverting to an inline option literal is caught by the TLS-floor guard with a server
 * transcript containing the plaintext password. Exported because the guards assert the whole
 * assembled set, and `packages/services` owes an onboarding-time refusal that should reject what
 * the adapter would refuse anyway.
 */
export function imapFlowOptions(
  config: Omit<ImapConfig, "auth"> & { auth: ResolvedImapAuth },
  opts: Pick<ImapAdapterOpts, "logger"> = {},
): ImapFlowOptions {
  const t: NetTimeouts = { ...DEFAULT_NET_TIMEOUTS, ...(config.timeouts ?? {}) };
  const floor = imapTlsFloor(config.host, config.secure, config.allowInsecure === true, config.tlsPin).options;
  // `localhost` is exempt from the floor by name, so it is dialled at 127.0.0.1 whatever is pinned.
  const pin = loopbackDialPin(config.host) ?? dialPin(config.pin);
  return {
    // `config.auth` is the RESOLVED wire form: `{ user, pass }` or `{ user, accessToken }`. This
    // function stays pure/sync — the OAuth CALLBACK is awaited by `connect()` BEFORE it reaches here,
    // so the TLS-floor guards can keep asserting the whole assembled option set. imapflow reads
    // `auth.accessToken` and issues XOAUTH2 with no password on the wire.
    host: config.host, port: config.port,
    ...floor,
    /**
     * The pin, merged into the floor and never replacing it (see {@link ImapConfig.pin}). `tls`
     * is the one option bag imapflow forwards to `tls.connect`/`net.connect`, so a `lookup` here
     * reaches the socket on both the implicit-TLS and STARTTLS rungs; a top-level `lookup` would
     * be read by neither. The spread is `{ ...floor.tls, lookup }`, so every key of {@link
     * TLS_FLOOR} survives — a pin that quietly dropped `rejectUnauthorized` would be a worse hole
     * than the one it closes. `host` and `servername` are untouched: certificate validation still
     * runs against the name, only the dialled address is fixed.
     */
    ...(pin ? { tls: { ...floor.tls, lookup: pinnedLookup(pin) } } : {}),
    // A Google App Password pasted in its four groups is dialled joined (`googleAppPassword`).
    auth: googleDialAuth(config.host, config.auth), qresync: true, logger: opts.logger ? undefined : false,
    /* THE ONLY WAY TO SEE THE SERVER TALK WITHOUT WAITING FOR A COMMAND TO FINISH.
       `on("response")` fires only for TAGGED responses (`imap-flow.js:704-718`), i.e. command
       completion, so a 45-second FETCH emits nothing until its last line; `emitLogs` emits one
       entry per server line, which is what {@link ImapAdapter.lastServerActivityAt} counts.
       Independent of `logger`: the emit sits outside the `logger !== false` branch
       (`imap-flow.js:4045-4069`), so this adds an event and no output. */
    emitLogs: true,
    connectionTimeout: t.connectionMs, greetingTimeout: t.greetingMs, socketTimeout: t.socketMs,
    /**
     * Never negotiate compression. The client offers COMPRESS whenever the server advertises it,
     * and compression needs a whole library: the desktop has one, a phone's engine does not and
     * its stand-in throws — so the option's absence would turn a server that happens to advertise
     * DEFLATE into a mailbox that cannot be opened. The saving was never worth it: mail arrives
     * once, the body budget bounds a fetch, and the bandwidth saved is small next to the memory a
     * second stream costs on a device.
     */
    disableCompression: true,
  };
}

/**
 * A config's pin, normalised: the addresses to dial, or `undefined` for "dial by name".
 *
 * An EMPTY array is `undefined` and not "connect to nothing". The pin narrows a dial that the
 * SSRF gate has already permitted; it is not a second refusal mechanism, and a caller that
 * threaded an empty list would otherwise turn a permitted probe into an unexplainable connect
 * failure at the socket layer, far from the check that produced it.
 */
function dialPin(pin: readonly string[] | undefined): readonly string[] | undefined {
  return pin !== undefined && pin.length > 0 ? pin : undefined;
}

/**
 * The wire auth for a host: a password auth on a Google host goes through {@link googleAppPassword},
 * every other auth is returned as it came, the same object. One dial, one spelling: never both.
 */
function googleDialAuth<A extends { user: string; pass?: string } | { user: string; accessToken: string }>(host: string, auth: A): A {
  if (!("pass" in auth) || typeof auth.pass !== "string") return auth;
  const pass = googleAppPassword(host, auth.pass);
  return pass === auth.pass ? auth : { ...auth, pass };
}

/** Is this the OAuth2 (callback-carrying) auth member? */
export function isOAuthAuth(auth: ImapAuth): auth is ImapOAuthAuth {
  return "fetchAccessToken" in auth;
}

/**
 * Await the OAuth callback into a literal token, or pass a password through untouched.
 *
 * This is the ONE await between a stored config and a socket. A password config returns byte-for-byte
 * what it was handed — the union defaults to the historical path with nothing added — so an existing
 * mailbox reaches `imapFlowOptions` exactly as before. An OAuth config resolves a FRESH token on every
 * call, which is what makes a re-dial after a dead socket pick up a new token with no reconnect
 * machinery of its own.
 */
export async function resolveImapAuth(auth: ImapAuth): Promise<ResolvedImapAuth> {
  if (isOAuthAuth(auth)) {
    return { user: auth.user, accessToken: await auth.fetchAccessToken() };
  }
  return auth;
}

/**
 * The complete nodemailer transport option set for a config's SMTP block — see {@link
 * imapFlowOptions}. The submission leg's pin is a different mechanism from the IMAP leg's:
 * `lookup` is useless because nodemailer resolves the name itself before connecting
 * (`shared.resolveHostname` replaces `opts.host`), which is the second lookup the pin exists to
 * remove. So the DIAL HOST becomes the cleared address (`resolveHostname` short-circuits on an
 * IP) while `servername` carries the NAME, so both TLS rungs validate the certificate against
 * what the user typed. One address is dialled where IMAP pins the whole set — nodemailer's host
 * is a scalar; every address was cleared, so the choice is arbitrary, not weaker.
 */
export function smtpTransportOptions(config: ImapConfig): SMTPTransport.Options {
  const smtp = config.smtp;
  if (!smtp) throw new Error("smtpTransportOptions(): ImapConfig.smtp is not configured");
  const t: NetTimeouts = { ...DEFAULT_NET_TIMEOUTS, ...(config.timeouts ?? {}) };
  const loop = loopbackDialPin(smtp.host);
  const pin = loop ?? dialPin(smtp.pin);
  const named = loop?.[0] === LOCALHOST_DIAL_ADDRESS;
  return {
    host: pin ? pin[0]! : smtp.host, port: smtp.port,
    ...smtpTlsFloor(smtp.host, smtp.secure, smtp.allowInsecure === true, smtp.tlsPin).options,
    // The pinned `localhost` keeps its name for the certificate, as the floor's own pin does.
    ...(named ? { servername: "localhost" } : {}),
    auth: smtp.auth ? googleDialAuth(smtp.host, smtp.auth) : smtp.auth,
    connectionTimeout: t.connectionMs, greetingTimeout: t.greetingMs, socketTimeout: t.socketMs,
    // A send passes bytes, so no field may name a file or URL (nodemailer-transport-access-census).
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/**
 * WHAT A COMPLETED SMTP LOGIN PROVED — beyond the fact that it completed.
 *
 * One field today: the server's own `SIZE` announcement from the EHLO it just ran. `null` is
 * "the server said nothing we can use", and it covers three genuinely different servers —
 * one that never advertised `SIZE`, one that advertised the bare keyword with no number, and
 * one that advertised `SIZE 0`, which RFC 1870 §6 defines as "no fixed maximum". All three are
 * the same answer to the only question a caller asks (*"is there a ceiling I must stay under?"*),
 * and collapsing them here is what stops a caller inventing `0` as a ceiling nothing can clear.
 */
export interface SmtpLoginProof {
  /** The advertised `SIZE` ceiling in bytes, or `null` when the server declared none. */
  maxMessageBytes: number | null;
}

/**
 * Dial an SMTP submission endpoint and authenticate, without sending — the connect-time proof the
 * SMTP probe needs. Runs the full sequence (connect, EHLO, mandatory STARTTLS where `secure` is
 * false, AUTH) against the option set from {@link smtpTransportOptions}, so what it proves is
 * byte-identical to a later send. It transcribes `SMTPTransport.verify()` arm for arm rather than
 * calling it because the EHLO carries the server's `SIZE`, which `verify()` parses into a local
 * connection and discards. The private `_maxAllowedSize` read survives its disappearance:
 * anything not a positive number reads as `null` — no ceiling learned — which callers treat as
 * the strict fallback, never as unbounded. Nothing here logs; the config carries a password.
 */
/**
 * Whether to ask a submission server for its `SIZE` at all. `mailboxes.smtp_max_size_bytes` is
 * the RFC 1870 `SIZE`, written at mailbox create and SMTP re-dial, so an older mailbox announces
 * nothing and reads as the strict product constant. This is the decision half of the back-fill.
 * Four bounds: one dial per mailbox per process, `attempted` marked BEFORE the dial so a failure
 * counts; an oauth transport is dialled with a TOKEN via the send's own freshness callback, never
 * the stored refresh token — no token, no dial (`token_unavailable`); never throws and never
 * repeats the server's words ({@link SmtpSizeFailure}); silence is not a ceiling — no `SIZE`, a
 * bare keyword and `SIZE 0` all record nothing.
 */

/**
 * The authentication a probe dial presents — a static password, or a bearer access token. A union
 * rather than one optional-field shape so no site can hand a token to the password seat by
 * forgetting a branch. The oauth member carries a TOKEN and never a refresh token: the refresh
 * token stays behind {@link ImapOAuthAuth.fetchAccessToken}, which {@link learnSmtpMaxSize}
 * awaits exactly as `ImapAdapter.send` awaits it per message.
 */
export type SmtpSizeDialAuth =
  | { user: string; pass: string }
  | { user: string; accessToken: string };

/** The dial this decision may perform, injectable so the rule is testable without a server. */
export type SmtpSizeDial = (smtp: {
  host: string;
  port: number;
  secure: boolean;
  auth: SmtpSizeDialAuth;
  /** The stored SMTP plaintext consent, so the ceiling is read the way a send would dial. */
  allowInsecure?: boolean;
  /** The stored trusted certificate, for the same reason. */
  tlsPin?: TlsPin;
}) => Promise<SmtpLoginProof>;

export type SmtpSizeOutcome =
  /** The column already holds an announcement. No dial was made. */
  | { outcome: "known"; maxMessageBytes: number }
  /** Nothing to dial with, or nothing to learn. No dial was made. */
  | { outcome: "skipped"; reason: "no_smtp_credentials" | "already_attempted" }
  /** Dialled, and the server announced a usable ceiling. The caller records it. */
  | { outcome: "learned"; maxMessageBytes: number }
  /** Dialled, and the server announced nothing usable. Nothing to record. */
  | { outcome: "silent" }
  /** The dial failed. Reported, never thrown — as a CLOSED CODE, never as the server's words. */
  | { outcome: "failed"; code: SmtpSizeFailure };

/**
 * Why a failure is a code and not a message — a privacy boundary. nodemailer's error text embeds
 * the SMTP server's own response line, which on an AUTH failure routinely contains the username
 * and can contain an echoed credential or arbitrary provider text. Callers log `reason` as an
 * allowlisted field, and the value scrubber only redacts strings that label themselves as secrets
 * — so a raw message here would be a path from a third party's socket to a log drain. The closed
 * set derives from nodemailer's `code`, never its prose.
 */
export type SmtpSizeFailure =
  /** The server refused the credentials (nodemailer `EAUTH`). */
  | "auth_refused"
  /**
   * Never got a usable connection: timeout, DNS, refused socket — or this deployment's own host
   * policy refusing the submission address before a socket existed. Not a sixth member for that
   * last one: `mailboxes.smtp_size_probe_code` carries a CHECK constraint over this exact set
   * (`mailboxes_smtp_size_probe_code_closed`, mail 0063), so widening the union is a migration.
   */
  | "unreachable"
  /** The connection was made and TLS would not come up on the floor this product requires. */
  | "tls_refused"
  /**
   * An oauth mailbox, and no access token could be obtained — so no dial was made. One member for
   * every reason, deliberately: distinguishing a dead refresh token from a down endpoint here
   * would carry a provider's error text one step closer to a log line. The distinction lives
   * where it belongs — the token client raises named classes (`OAuthReauthRequiredError`,
   * `OAuthProviderUnavailableError`, `OAuthConfigError`) and the sync path classifies on them. A
   * back-fill probe needs one bit: no token, nothing to learn today.
   */
  | "token_unavailable"
  /** Anything else. Deliberately opaque — see the note above. */
  | "unknown";

/**
 * Classify a dial failure from the ERROR'S CODE, never from its message.
 *
 * nodemailer sets `code` on the errors this path can produce (`EAUTH`, `ETIMEDOUT`,
 * `ECONNECTION`, `ESOCKET`, `EDNS`, `ETLS`). An error with no code — including the plain
 * `Connection closed` this module raises itself — is `unknown`, which is the honest answer and
 * the one that leaks nothing.
 */
export function classifySmtpSizeFailure(err: unknown): SmtpSizeFailure {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code !== "string") return "unknown";
  switch (code) {
    case "EAUTH": return "auth_refused";
    case "ETIMEDOUT": case "ETIMEOUT": case "ECONNECTION": case "ESOCKET": case "EDNS": case "ENOTFOUND":
      return "unreachable";
    /* A dial door's refusal, by its closed code: the organizer's tokens and the API door's wire codes,
       strings because both doors live in hosts core cannot import. No connection was made, which is
       what `unreachable` says; without these arms a policy refusal read `unknown`. */
    case "MAILBOX_HOST_REFUSED": case "MAILBOX_PLAINTEXT_REFUSED": case "MAILBOX_PORT_REFUSED":
    case "mailbox_host_refused": case "mailbox_port_refused":
      return "unreachable";
    case "ETLS": return "tls_refused";
    default: return "unknown";
  }
}

/** The minimal shape of a decrypted SMTP credential this rule reads. */
export interface SmtpSizeCreds {
  host: string;
  port: number;
  secure: boolean;
  /** The assembled auth — `{ user, pass }` for a password row, a token callback for oauth2. */
  auth: unknown;
  /** The `smtp` row's own `meta.insecureConsent`, as the send path reads it. */
  allowInsecure?: boolean;
  /** The `smtp` row's own `meta.tlsPin`, as the send path reads it. */
  tlsPin?: TlsPin;
}

/** The static password auth, or `null` for anything else (an oauth token callback included). */
function staticSmtpAuth(smtp: SmtpSizeCreds): { user: string; pass: string } | null {
  const auth = smtp.auth as { user?: unknown; pass?: unknown } | null | undefined;
  return typeof auth?.user === "string" && typeof auth?.pass === "string"
    ? { user: auth.user, pass: auth.pass }
    : null;
}

/**
 * The oauth auth — a user plus the freshness callback — or `null` for anything else. Structural,
 * like {@link staticSmtpAuth}, because `SmtpSizeCreds.auth` is deliberately `unknown`: three
 * hosts assemble the credential themselves, and a nominal type would only be as strong as the
 * weakest cast. The two predicates are mutually exclusive on the shapes {@link buildImapAuth}
 * produces, and the password branch is tested first at the call site — it fails towards the
 * password the caller explicitly stored, never towards a secret it did not.
 */
function oauthSmtpAuth(smtp: SmtpSizeCreds): { user: string; fetchAccessToken: () => Promise<string> } | null {
  const auth = smtp.auth as { user?: unknown; fetchAccessToken?: unknown } | null | undefined;
  return typeof auth?.user === "string" && typeof auth?.fetchAccessToken === "function"
    ? { user: auth.user, fetchAccessToken: auth.fetchAccessToken as () => Promise<string> }
    : null;
}

export async function learnSmtpMaxSize(input: {
  mailboxId: string;
  /** The stored `smtp_max_size_bytes`, or `null` when this mailbox has never announced one. */
  announced: number | null;
  /** The decrypted SMTP credential, absent when the mailbox has no `smtp` row. */
  smtp: SmtpSizeCreds | undefined;
  /** Mailbox ids this process has already tried. Mutated here — see the once-per-process bound. */
  attempted: Set<string>;
  dial: SmtpSizeDial;
}): Promise<SmtpSizeOutcome> {
  const { mailboxId, announced, smtp, attempted, dial } = input;

  // A stored announcement is the answer. Re-dialling to confirm it would spend a provider login
  // per pass to learn what the column already says.
  if (typeof announced === "number" && Number.isFinite(announced) && announced > 0) {
    return { outcome: "known", maxMessageBytes: announced };
  }
  if (attempted.has(mailboxId)) return { outcome: "skipped", reason: "already_attempted" };
  if (!smtp) return { outcome: "skipped", reason: "no_smtp_credentials" };

  // Which authentication this mailbox's send would present. Password FIRST — the order is the
  // safety property: a shape that somehow carried both dials the password the caller stored,
  // never routing an unchosen secret into an AUTH command. The oauth arm used to be absent, and
  // its absence was not neutral: an oauth mailbox could never be probed and kept the strict
  // constant for ever. It cannot dial the stored secret — that is a REFRESH TOKEN — so the access
  // token comes through THE SAME callback the send uses: one token path, one cache, one
  // rotation-persist. A probe minting its own token would be a second one, and a second one is a
  // second thing to get wrong.
  const auth = staticSmtpAuth(smtp);
  const oauth = auth ? null : oauthSmtpAuth(smtp);
  if (!auth && !oauth) return { outcome: "skipped", reason: "no_smtp_credentials" };

  // BEFORE the dial, so a failure counts. See the once-per-process bound in the header.
  attempted.add(mailboxId);

  try {
    // NO TOKEN, NO DIAL — and it is reported as a failure with a closed code rather than thrown.
    // `fetchAccessToken` rejects for three reasons that are all somebody else's to fix (a dead
    // refresh token, a token endpoint that will not answer, a deployment with no client secret),
    // and every one of them must cost this mailbox its ceiling and nothing else. The rejection's
    // MESSAGE is dropped here: it is the token endpoint's own words, and `SmtpSizeFailure` states
    // why third-party prose may not travel to a caller that logs.
    let dialAuth: SmtpSizeDialAuth;
    if (auth) {
      dialAuth = auth;
    } else {
      let accessToken: string;
      try {
        accessToken = await oauth!.fetchAccessToken();
      } catch {
        return { outcome: "failed", code: "token_unavailable" };
      }
      // An empty token is not a token. Presenting one would send `AUTH XOAUTH2` with an empty
      // bearer, which a provider answers with an auth failure — a misleading classification for a
      // condition that never left this process.
      if (typeof accessToken !== "string" || accessToken.trim() === "") {
        return { outcome: "failed", code: "token_unavailable" };
      }
      dialAuth = { user: oauth!.user, accessToken };
    }
    const proof = await dial({
      host: smtp.host, port: smtp.port, secure: smtp.secure, auth: dialAuth,
      ...(smtp.allowInsecure === true ? { allowInsecure: true } : {}),
      ...(smtp.tlsPin ? { tlsPin: smtp.tlsPin } : {}),
    });
    const bytes = proof.maxMessageBytes;
    // The same admissibility test the column's readers apply, restated rather than trusted: this
    // is the last point at which a `0` or a `NaN` could become a stored ceiling.
    return typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0
      ? { outcome: "learned", maxMessageBytes: bytes }
      : { outcome: "silent" };
  } catch (err) {
    // A CODE, never the server's words. See {@link SmtpSizeFailure}.
    return { outcome: "failed", code: classifySmtpSizeFailure(err) };
  }
}

/**
 * What `SMTPConnection.login` is handed — password credentials, or an XOAUTH2 authenticator. The
 * shape is `getAuth()`'s own OAUTH2 branch, arm for arm, transcribed for the reason {@link
 * verifySmtpLogin} transcribes `verify()`: the EHLO's `SIZE` only exists on a connection this
 * module owns. nodemailer's own `XOAuth2` and not a hand-rolled SASL string: constructing it with
 * an `accessToken` and nothing else is exactly what a send does, so the bytes on the wire match a
 * later send's. The retry is safe by construction — with no `refreshToken`, `clientId` or
 * `serviceClient`, `generateToken` refuses locally, no request reaches any token endpoint, and
 * the refusal surfaces as `EAUTH` → `auth_refused`: the honest answer.
 */
function loginAuth(auth: SmtpSizeDialAuth, host: string): Parameters<SMTPConnection["login"]>[0] {
  if ("pass" in auth) return { user: auth.user, pass: googleAppPassword(host, auth.pass) };
  const oauth2 = new XOAuth2({ user: auth.user, accessToken: auth.accessToken });
  return {
    type: "OAUTH2", user: auth.user, method: "XOAUTH2", oauth2,
    // `login`'s published types describe `oauth2` as XOAuth2.OPTIONS, while the runtime requires the
    // AUTHENTICATOR (it calls `oauth2.getToken`). The cast names that gap rather than working around
    // it: `getAuth` passes an instance here too.
  } as unknown as Parameters<SMTPConnection["login"]>[0];
}

export async function verifySmtpLogin(
  smtp: {
    host: string; port: number; secure: boolean; auth: SmtpSizeDialAuth;
    /** The submission host's cleared addresses — see {@link ImapConfig.pin}. The add-time probe and
     * both SIZE passes set it from the deployment's guard; under the self-host policy it is absent
     * and the dial is by name. */
    pin?: readonly string[];
    /** The probe's consent dial only — see {@link smtpTlsFloor}. */
    allowInsecure?: boolean;
    /** The probe's pinned dial of a server on this computer — see {@link TlsPin}. */
    tlsPin?: TlsPin;
  },
  timeouts?: Partial<NetTimeouts>,
): Promise<SmtpLoginProof> {
  const password = "pass" in smtp.auth ? smtp.auth : null;
  const options = smtpTransportOptions({
    // The top-level fields are an `ImapConfig`'s IMAP half and `smtpTransportOptions` reads NONE of
    // them but `timeouts`; the submission coordinates are the `smtp` block. They are still filled
    // honestly rather than with placeholders, because a future reader will assume they are read.
    host: smtp.host, port: smtp.port, secure: smtp.secure,
    auth: password ?? {
      user: smtp.auth.user,
      fetchAccessToken: async (): Promise<string> => (smtp.auth as { accessToken: string }).accessToken,
    },
    // NO STATIC AUTH FOR THE OAUTH ARM, and that is `makeSendAdapter`'s shape verbatim: a bearer
    // token is not transport state, so it is presented at the AUTH step below and nowhere else.
    smtp: {
      host: smtp.host, port: smtp.port, secure: smtp.secure,
      ...(password ? { auth: password } : {}),
      // The pin travels on the SUBMISSION block, because that is the block `smtpTransportOptions`
      // dials from. The top-level fields above are the IMAP half and it reads none of them.
      ...(smtp.pin ? { pin: smtp.pin } : {}),
      ...(smtp.allowInsecure === true ? { allowInsecure: true } : {}),
      ...(smtp.tlsPin ? { tlsPin: smtp.tlsPin } : {}),
    },
    ...(timeouts ? { timeouts } : {}),
  });
  const connection = new SMTPConnection(options as ConstructorParameters<typeof SMTPConnection>[0]);
  return new Promise<SmtpLoginProof>((resolve, reject) => {
    let returned = false;
    const settleErr = (err: Error): void => {
      if (returned) return;
      returned = true;
      connection.close();
      reject(err);
    };
    const settleOk = (): void => {
      if (returned) return;
      returned = true;
      // Read BEFORE `quit()`: the connection is torn down asynchronously and this is the one
      // instant at which both "the login completed" and "the EHLO is still on the object" hold.
      const raw = (connection as unknown as { _maxAllowedSize?: unknown })._maxAllowedSize;
      const maxMessageBytes = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
      connection.quit();
      resolve({ maxMessageBytes });
    };
    connection.once("error", settleErr);
    connection.once("end", () => settleErr(new Error("Connection closed")));
    connection.connect(() => {
      if (returned) return;
      // `allowsAuth` is nodemailer's own "the server advertised AUTH". A server that offers none
      // is verified by having connected, exactly as `verify()` treats it — logging in anyway
      // would refuse a submission endpoint that works.
      const allowsAuth = (connection as unknown as { allowsAuth?: boolean }).allowsAuth !== false;
      if (!allowsAuth) return settleOk();
      connection.login(loginAuth(smtp.auth, smtp.host), (err) => {
        if (err) return settleErr(err);
        settleOk();
      });
    });
  });
}

/**
 * The connection ended — imapflow's `close` event, as something a caller can act on. A
 * synthesised class rather than the raw event (which carries no argument) and rather than
 * imapflow's `NoConnection` (what the NEXT command throws — keying policy on it is keying on a
 * driver's internals). `name` and `code` are the whole payload: `log.ts` reduces any `err` to
 * exactly those two, so `errorClass="ImapConnectionClosedError" errorCode="EIMAPCLOSED"` is the
 * complete, greppable record — distinguishable from the `errorCode="ETIMEOUT"` a genuine socket
 * failure produces.
 */
export class ImapConnectionClosedError extends Error {
  readonly code = "EIMAPCLOSED";
  constructor(because = "the IMAP connection closed") {
    super(because);
    this.name = "ImapConnectionClosedError";
  }
}

/** The codes a command fails with when the connection itself is gone, not the folder or the command. */
const LOST_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "NoConnection", "EIMAPCLOSED", "ETIMEOUT", "ETIMEDOUT", "ECONNRESET", "EPIPE",
]);

/**
 * The message is not at this locator any more — expunged, moved by another client, or addressed
 * under a UIDVALIDITY epoch the folder has since left (see `ImapAdapter#assertLocatorEpoch`).
 *
 * `code` and `name` are carried for the same reason every sibling error here carries them: a
 * consumer outside `@trafficflow/core` must be able to recognise this WITHOUT importing the
 * adapter, which would drag imapflow into the service layer and break the `openAdapter` seam.
 * `instanceof` remains correct inside core and the worker, which do import it.
 */
export class MessageGoneError extends Error {
  /**
   * ONE spelling, shared with the duck-typed predicate every consumer outside this package uses —
   * see `gone.ts#MESSAGE_GONE_CODE`. A second literal here would be a predicate that quietly stops
   * matching, which on this seam reads exactly like "a gone locator never happens".
   */
  readonly code = MESSAGE_GONE_CODE;
  /**
   * `absent`: the server answered for this locator's own epoch and holds no such UID. False is the
   * other reading, an epoch that moved on (the message may be there under a new UID). Only an
   * absence lets the reconciler close a filing whose only copy it names.
   */
  constructor(
    public locator: NativeLocator, readonly absent: boolean = false,
    /**
     * The epoch the folder states NOW, when the refusal is the stale reading: the reconciler looks
     * for this message's instance under it before it gives the filing a bounded end.
     */
    readonly liveEpoch: string | null = null,
  ) {
    super(`message not at source locator ${locator.folder}#${locator.ref}`);
    this.name = "MessageGoneError";
  }
}

/**
 * A read came back empty and the server's UID SEARCH could not say the message is gone (refused, or
 * the message is there): imapflow answers a FETCH throttled past its retries with nothing and no
 * error. "Not now", under the code every caller already reads as a throttle; never a gone message.
 */
export class ReadNotAnsweredError extends Error {
  readonly code = "ETHROTTLE";
  constructor(public locator: NativeLocator) {
    super(`the mail server gave no answer for ${locator.folder}#${locator.ref}`);
    this.name = "ReadNotAnsweredError";
  }
}

/**
 * The server would not take a MOVE or COPY, and the letter is still at its source: nothing moved.
 * imapflow catches a tagged NO and resolves `false` (and an unsent command `undefined`), so the
 * adapter re-probes the source and says so here instead of reading the answer as a move. A `false`
 * is the server's refusal (`responseStatus` NO, as {@link isRefusedCommand} reads it); imapflow
 * keeps the response code to itself. `not_sent` is our own state, not the server's word.
 */
export class MoveRefusedError extends Error {
  readonly code = "EMOVEREFUSED";
  readonly responseStatus: "NO" | undefined;
  constructor(public locator: NativeLocator, public toFolder: string, readonly answer: "refused" | "not_sent") {
    super(`the server did not move ${locator.folder}#${locator.ref} to ${toFolder} (${answer}); the letter is still there`);
    this.name = "MoveRefusedError";
    this.responseStatus = answer === "refused" ? "NO" : undefined;
  }
}

/**
 * A `\Seen` STORE left and its answer was lost: imapflow resolved `false` on a connection that is no
 * longer usable. The STORE may have landed, so what we last observed of the flag is in doubt.
 */
export class StoreUnansweredError extends Error {
  readonly code = "ESTOREUNANSWERED";
  constructor(public locator: NativeLocator) {
    super(`the flag STORE on ${locator.folder}#${locator.ref} got no answer; it may have landed`);
    this.name = "StoreUnansweredError";
  }
}

/**
 * The server answered a `\Seen` STORE and did not apply it: imapflow resolved `false` on a
 * connection that is still usable (a tagged NO or BAD).
 */
export class StoreRefusedError extends Error {
  readonly code = "ESTOREREFUSED";
  readonly responseStatus = "NO" as const;
  constructor(public locator: NativeLocator) {
    super(`the server refused the flag STORE on ${locator.folder}#${locator.ref}`);
    this.name = "StoreRefusedError";
  }
}

/**
 * The destination folder of a MOVE or COPY is not on the server, and nothing was written. imapflow
 * swallows a `NO [TRYCREATE]` and its lock reads `mailboxMissing`, so the adapter names it here.
 * A `responseStatus` NO, so a caller asking {@link isRefusedCommand} still reads a refusal.
 */
export class DestinationMissingError extends Error {
  readonly code = "EMOVEDESTMISSING";
  readonly responseStatus = "NO" as const;
  constructor(public toFolder: string) {
    super(`the folder ${toFolder} is not on the mail server; nothing was written`);
    this.name = "DestinationMissingError";
  }
}

/** Did a filing find its destination folder gone? The code, so a copy across bundles still answers. */
export function isDestinationMissing(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "EMOVEDESTMISSING";
}

/** ImapFlow sets this marker when a fresh LIST by path after the refused SELECT finds no folder. */
function lockListConfirmedMissing(err: unknown): boolean {
  const reply = err as { responseStatus?: unknown; mailboxMissing?: unknown } | null;
  return reply?.responseStatus === "NO" && reply.mailboxMissing === true;
}

/** A refused SELECT of a folder the server says is not there: the code, or imapflow's NO and LIST check. */
function lockSaysMissing(err: unknown): boolean {
  const reply = err as { serverResponseCode?: unknown } | null;
  const code = typeof reply?.serverResponseCode === "string" ? reply.serverResponseCode.toUpperCase() : "";
  return code === "NONEXISTENT" || code === "TRYCREATE" || lockListConfirmedMissing(err);
}

/**
 * One folder's PERSISTED cursor as this build can use it, or `null` when the stored shape is
 * foreign — written by another build, hand-edited, or truncated JSON. Every field is checked
 * because the type is a claim about what SHOULD be there and this value comes off disk.
 *
 * A rejected cursor is not repaired field by field: a half-read cursor is a cursor nobody can
 * reason about, and re-reading the folder from cold is bounded, correct and self-clearing.
 */
function usableFolderCursor(v: unknown): FolderCursor | null {
  if (typeof v !== "object" || v === null) return null;
  const c = v as Partial<FolderCursor>;
  if (typeof c.uidValidity !== "string" || typeof c.highestModseq !== "string") return null;
  if (typeof c.uidNext !== "number" || !Number.isFinite(c.uidNext) || c.uidNext < 0) return null;
  if (c.scanNextUid !== undefined && !Number.isSafeInteger(c.scanNextUid)) return null;
  if (c.scanResetAfter !== undefined && (typeof c.scanResetAfter !== "string" || !/^\d{1,20}:\d{1,10}$/.test(c.scanResetAfter))) return null;
  if (!Array.isArray(c.known)) return null;
  if (!c.known.every((k) => typeof k === "object" && k !== null && typeof k.uid === "number")) {
    return null;
  }
  return c as FolderCursor;
}

/**
 * The server did not say which UIDVALIDITY epoch the selected folder is at — so no ref can be
 * proved to name the message it was written for, and every locator-addressed command is refused.
 * RFC 3501 requires `[UIDVALIDITY n]` on a successful SELECT and forbids zero, so both are the
 * same fact: the epoch is unknown. Deliberately not {@link MessageGoneError} — one of its
 * readings is terminal, and a silent-epoch mailbox would hand that reading a message that is
 * still there. The mailbox's condition, not the message's; `classifyIngestFault` reads its `code`
 * as infrastructure like `EIMAPBOUND`.
 */
export class EpochUnknownError extends Error {
  readonly code = "EIMAPEPOCHUNKNOWN";
  constructor(public locator: NativeLocator) {
    super(
      `the mail server did not report a UIDVALIDITY for ${locator.folder}, so the reference `
      + `${locator.ref} cannot be proved to name this message and the command was refused`,
    );
    this.name = "EpochUnknownError";
  }
}

/** The raw bytes one partial FETCH of a part asks for: imapflow's default, stated so the floor below holds. */
const PART_CHUNK_BYTES = 64 * 1024;
/**
 * The fewest decoded bytes a CUT part read can have delivered. A read is cut only after a full
 * {@link PART_CHUNK_BYTES} chunk, and no decoding on this path (quoted-printable at 3:1 under a UTF-32
 * charset at 4:1) shrinks one below 5461 bytes, so a shorter read ended on its own short chunk.
 */
const CUT_PART_READ_FLOOR = 4 * 1024;

/**
 * A part exceeded the byte ceiling {@link ImapAdapter.fetchPart} was given, and the download was
 * abandoned mid-stream. `bytesSoFar` is what had accumulated when the ceiling tripped —
 * deliberately not the part's real size, which nobody has, because we stopped reading; show the
 * stored metadata size instead. THE CONNECTION IS DEAD after this error: abandoning `dl.content`
 * leaves imapflow's parser mid-literal, so the next command reads the tail as its own reply. A
 * caller must close the adapter — which is why `AttachmentsService.fetchBytes` may pass a ceiling
 * (per-request connection, closed in `finally`) and `downloadAll` must not.
 */
export class AttachmentTooLargeError extends Error {
  readonly code = "EATTACHTOOLARGE";
  constructor(public locator: NativeLocator, public limitBytes: number, public bytesSoFar: number) {
    super(`attachment part at ${locator.folder}#${locator.ref} exceeds the ${limitBytes} byte ceiling`);
    this.name = "AttachmentTooLargeError";
  }
}
/**
 * A whole message exceeded the ceiling {@link ImapAdapter.fetchRaw} was given, so nothing was
 * returned — see {@link MailboxAdapter.fetchRaw} for why a short read is not an option.
 * `sizeBytes` is the server's own `RFC822.SIZE`, a real number: the ceiling is enforced by
 * declining to keep the bytes, not by abandoning the transfer. THE CONNECTION IS STILL USABLE —
 * the whole difference from {@link AttachmentTooLargeError}: nothing was abandoned mid-literal,
 * the loop stopped at a chunk boundary with the socket idle.
 */

export class RawMessageTooLargeError extends Error {
  readonly code = "ERAWTOOLARGE";
  constructor(public locator: NativeLocator, public limitBytes: number, public sizeBytes: number) {
    super(`message at ${locator.folder}#${locator.ref} is ${sizeBytes} bytes, over the ${limitBytes} byte ceiling`);
    this.name = "RawMessageTooLargeError";
  }
}

export class MoveVerifyError extends Error {
  constructor(public locator: NativeLocator, public toFolder: string) { super(`could not learn new UID after move ${locator.folder}#${locator.ref} → ${toFolder}`); }
}

/**
 * The source and the destination are ONE folder on the server (`toServerPath` of each): the two News
 * spellings, or one name twice. Refused before any lock or command, because the destination look
 * would find the message itself and the expunge would delete the only copy. Nothing was written.
 */
export class SameFolderMoveError extends Error {
  readonly code = "EMOVESAMEFOLDER";
  constructor(public locator: NativeLocator, public toFolder: string) {
    super(`${locator.folder}#${locator.ref} is already in ${toFolder} on the server; nothing was moved`);
    this.name = "SameFolderMoveError";
  }
}

/**
 * The copy landed and the SOURCE did not go, so the move is half done and the mailbox holds the
 * message twice. Deliberately not {@link MoveVerifyError}, which means the new UID could not be
 * learned: this one knows exactly where the copy is and refuses to report a move as complete while
 * the original is still there — `packages/organizer/src/sync.ts` states the rule, "a move is complete when
 * the source is GONE". The caller must not commit the returned locator; the next reconcile pass
 * retries the whole move, and the destination pre-check makes that retry ADOPT the copy already
 * made instead of adding another.
 */
export class MoveIncompleteError extends Error {
  readonly code = "EMOVEINCOMPLETE";
  constructor(
    public locator: NativeLocator, public toFolder: string,
    public because: "refused" | "survived",
  ) {
    super(
      `the copy of ${locator.folder}#${locator.ref} reached ${toFolder} but the source was not `
      + `expunged (${because}), so the message is in both folders`,
    );
    this.name = "MoveIncompleteError";
  }
}

/**
 * The default ceiling {@link ImapAdapter.fetchRaw} refuses above.
 *
 * 8 MiB, which is above every message in the corpora this has been measured on and well below
 * the size at which holding a mailbox lock becomes a sync outage. It is a per-call option
 * because the right answer depends on who owns the connection, and a default because the caller
 * that forgets to pass one must still get a bounded read.
 */
export const DEFAULT_FETCH_RAW_MAX_BYTES = 8 * 1024 * 1024;

/**
 * `internalDate` is the server's own receive time, carried through to {@link Change.internalDate}
 * so the pipeline's screening cutoff has a date the SENDER did not choose. Optional because a
 * server may answer the fetch without one; absent reaches the pipeline as absent and it falls back
 * to the header date. It is deliberately NOT folded into `arrivalKey`'s ordering value on the way
 * through — that one takes the EARLIER of the two dates, which is right for sorting and wrong for
 * deciding whether a message is genuinely old.
 */
interface InternalCreate {
  folder: string; uidValidity: bigint; uid: number; raw: Buffer; seen: boolean; messageId: string | null; rfc822Size?: number;
  internalDate?: Date;
  exchangeHistory?: true;
  /** Refused on size: `raw` is the header block alone — see {@link Change.oversizeBytes}. */
  oversizeBytes?: number;
  /** The server's BODYSTRUCTURE from the same FETCH as `raw` — see {@link Change.structure}. */
  structure?: MimeStructure;
  fingerprintV2?: string;
  useFingerprintV2?: boolean;
  attachments?: AttachmentMeta[];
}

/** Messages above this size use the header/structure slim path only when their Message-ID is new. */
export const SLIM_IMPORT_THRESHOLD_BYTES = 1024 * 1024;
export const IMPORT_INLINE_IMAGE_MAX_BYTES = 128 * 1024;
/** Daily byte allowance for metered history imports. */
export const IMPORT_BANDWIDTH_BUDGET_BYTES = HISTORY_DAILY_BYTES;

function contentIdOf(node: MimeStructure): string | null {
  return node.id?.replace(/[<>]/g, "").trim() || null;
}

function slimAttachments(structure: MimeStructure, html: string, parts: ReadonlyMap<string, Buffer>): AttachmentMeta[] {
  const sections = enumerateSections(structure) ?? [];
  const nestedMessage = (section: string): boolean => sections.some((entry) =>
    entry.kind === "rfc822" && section.startsWith(`${entry.section}.`));
  return sections.flatMap(({ section, node, kind }) => {
    if (nestedMessage(section)) return [];
    const type = node.type.toLowerCase();
    const cid = contentIdOf(node);
    if (kind !== "leaf" && type !== "message/rfc822") return [];
    if (!isFileNode(node) && type !== "text/calendar"
      && !(type.startsWith("image/") && cid !== null)) return [];
    const bytes = parts.get(section);
    const decoded = bytes === undefined ? undefined : Buffer.from(transferDecoded(bytes, node.encoding) ?? bytes);
    const filename = node.disposition?.params.filename ?? node.params.name ?? null;
    const inline = Boolean(cid && html.includes(`cid:${cid}`))
      || (node.disposition?.type.toLowerCase() === "inline" && filename === null);
    return [{
      filename: filename?.trim() || null,
      contentType: withCalendarMethod(type, node.params.method),
      ...(bytes === undefined && (isFileNode(node) || type.startsWith("image/")) ? { bytesOnDemand: true as const } : {}),
      sizeBytes: decoded?.length ?? (node.encoding?.toLowerCase() === "base64" ? Math.round((node.size ?? 0) * 0.75) : node.size ?? 0),
      partId: section,
      contentId: cid,
      inline,
      contentSha256: decoded === undefined ? null : createHash("sha256").update(decoded).digest("hex"),
    }];
  });
}

/** A letter's own parts by type, a calendar part's with its method, and none of a letter it forwards; null unless all are stated. */
function partTypesOf(structure: MimeStructure | undefined): string[] | null {
  const sections = structure === undefined ? null : enumerateSections(structure);
  if (sections === null) return null;
  const forwarded = sections.filter((s) => s.kind === "rfc822").map((s) => `${s.section}.`);
  return sections.filter((s) => !forwarded.some((at) => s.section.startsWith(at)))
    .map(({ node }) => withCalendarMethod(node.type, node.params.method));
}

function decodeTextPart(raw: Buffer, node: MimeStructure): string {
  const transferred = transferDecoded(raw, node.encoding) ?? raw;
  const charset = node.params.charset ?? "utf-8";
  try { return new TextDecoder(charset).decode(transferred); }
  catch { return new TextDecoder("utf-8", { fatal: false }).decode(transferred); }
}

function parameterText(params: Readonly<Record<string, string>>): string {
  return Object.entries(params).map(([key, value]) => `; ${key}="${value.replace(/"/g, "\\\"")}"`).join("");
}

function partHeaders(node: MimeStructure): string {
  const lines = [`Content-Type: ${node.type}${parameterText(node.params)}`];
  if (node.encoding) lines.push(`Content-Transfer-Encoding: ${node.encoding}`);
  if (node.id) lines.push(`Content-ID: <${node.id.replace(/[<>]/g, "")}>`);
  if (node.disposition) lines.push(`Content-Disposition: ${node.disposition.type}${parameterText(node.disposition.params)}`);
  return lines.join("\r\n");
}

function slimSource(headers: Buffer | undefined, structure: MimeStructure, parts: ReadonlyMap<string, Buffer>): Buffer {
  // Trim on the ASCII whitespace of the Latin-1 VIEW only: byte 0xa0 is a no-break space to Unicode,
  // but here it is the last byte of a UTF-8 character and must survive.
  const text = (headers ?? Buffer.alloc(0)).toString("latin1");
  let end = text.length;
  while (end > 0) {
    const c = text.charCodeAt(end - 1);
    if (c !== 13 && c !== 10 && c !== 32 && c !== 9) break;
    end -= 1;
  }
  const head = text.slice(0, end);
  const render = (node: MimeStructure, section: string, includeHeaders: boolean): string => {
    const type = node.type.toLowerCase();
    if (type.startsWith("multipart/") && node.children.length > 0) {
      const boundary = node.params.boundary ?? `ohmail-${section.replace(/\./g, "-")}`;
      const children = node.children.map((child, index) => {
        const childSection = section === "" ? String(index + 1) : `${section}.${index + 1}`;
        return `--${boundary}\r\n${render(child, childSection, true)}\r\n`;
      }).join("");
      const body = `${children}--${boundary}--`;
      return includeHeaders ? `${partHeaders(node)}\r\n\r\n${body}` : body;
    }
    const body = parts.get(section);
    const bodyText = body === undefined ? "" : body.toString("latin1");
    return includeHeaders ? `${partHeaders(node)}\r\n\r\n${bodyText}` : bodyText;
  };
  const rootType = structure.type.toLowerCase();
  const body = rootType.startsWith("multipart/") ? render(structure, "", false) : render(structure, "1", false);
  return Buffer.from(`${head}\r\n\r\n${body}\r\n`, "latin1");
}

function fingerprintV2ForSource(raw: Buffer, structure: MimeStructure): string | null {
  const located = locateSections(raw, structure);
  if (!located.ok) return null;
  const wanted = nonFileSections(structure);
  const parts = located.sections.filter((part) => wanted.has(part.section)).map((part) => {
    const { section, node, start, end } = part;
    // Some servers leave the final line ending outside the single text part in BODY[1].
    // Match the stored wire size only for that exact discrepancy and only for a root text body.
    const outsidePart = node === structure && node.type.startsWith("text/")
      && node.size === end - start - 2 && raw[end - 2] === 13 && raw[end - 1] === 10;
    return { section, contentType: node.type, raw: raw.subarray(start, outsidePart ? end - 2 : end) };
  });
  const separator = raw.indexOf("\r\n\r\n");
  const lfSeparator = separator < 0 ? raw.indexOf("\n\n") : -1;
  const header = separator >= 0
    ? raw.subarray(0, separator + 4)
    : lfSeparator >= 0 ? raw.subarray(0, lfSeparator + 2) : null;
  if (header === null) return null;
  return messageFingerprintV2({ headersRaw: header, structure, parts });
}

/**
 * THE ONE BODY FETCH WITHOUT A BODYSTRUCTURE, and why it exists: every other `source` fetch asks
 * for the tree in the same command, and a server that cannot serialize one for a message (iCloud
 * already withholds rows over an ENVELOPE it cannot produce) would then withhold that message from
 * both fetches, turning live mail into `unanswered` or `gone_from_server`. Asked only for UIDs
 * both fetches withheld; its creates carry no structure and every file keeps mailparser's id.
 */
const STRUCTURE_FREE_LAST_RESORT = { uid: true, flags: true, source: true, internalDate: true } as const;
function historySourceLimit(size: number): number {
  return Math.min(MAX_RAW_MESSAGE_BYTES, messageOverrunCeiling(size)) + 1;
}
function sizedHistoryLastResort(maxLength: number): FetchQueryObject {
  return { ...STRUCTURE_FREE_LAST_RESORT, source: { start: 0, maxLength } };
}
const UNSIZED_HISTORY_LIMIT = MAX_RAW_MESSAGE_BYTES + 1;
const UNSIZED_HISTORY_LAST_RESORT = {
  ...STRUCTURE_FREE_LAST_RESORT, source: { start: 0, maxLength: UNSIZED_HISTORY_LIMIT },
} as const;

/** A whole-message read can also prove the identity of a previously slimmed letter. */
function wholeSourceFields(raw: Buffer, bodyStructure: unknown, declaredSize = 0): Pick<InternalCreate, "structure" | "fingerprintV2"> {
  const structure = structureOf(bodyStructure);
  if (structure === undefined) return {};
  if (Math.max(raw.length, declaredSize) <= SLIM_IMPORT_THRESHOLD_BYTES) return { structure };
  const fingerprintV2 = fingerprintV2ForSource(raw, structure);
  return fingerprintV2 === null ? { structure } : { structure, fingerprintV2 };
}
interface TrialHistoryFolder {
  epoch: string;
  uidNext: number;
  exists: number;
  uids: number[];
  ordered?: number[];
}

interface TrialHistoryLetter {
  folder: string;
  uid: number;
  at: number;
}

interface ImportWindowMetadata {
  uidValidity: string;
  dates: Map<number, number>;
  sizes: Map<number, number>;
  messageIds: Map<number, string>;
}
interface InternalDelete { folder: string; uidValidity: bigint; uid: number; messageId: string | null; }

interface FetchBudget {
  messages: number;
  bytes: number;
  allowLargeFirst?: boolean;
  strictBytes?: boolean;
}

/** One folder's capped fetch — see {@link ImapAdapter.fetchCapped}. */
interface CappedFetch {
  fetched: InternalCreate[]; truncated: boolean; unanswered: number[];
  /** Why a letter in `unanswered` failed alone, when it did (see {@link readFailureKind}). */
  failures?: ReadonlyMap<number, string>;
  /** Isolation left letters only suspected; the refusal that started it, see {@link ImapAdapter.isolateRefused}. */
  refusedFirst?: unknown;
  oversize: Array<{ uid: number; size: number }>;
  /** The PASS budget was already spent when this folder was asked; nothing here was fetched. */
  budgetSpent: boolean;
  /** One message's own bytes crossed its cap: `fetched` is what arrived before it. */
  overrun?: ImapBoundExceeded;
}

/**
 * The `Message-ID` of a raw message (RFC 5322), read from the HEADER BLOCK ONLY — for messages
 * whose envelope the server will not produce (the recovery fetch in {@link
 * ImapAdapter.fetchCapped}). Three details that change the answer: the header block only, because
 * scanning the whole message would match a `Message-ID:` quoted in a forwarded body and hand back
 * the wrong identity for `correlateMoves` to pair a delete against; unfolded first, because RFC
 * 5322 §2.2.3 wraps long headers onto continuation lines; `latin1`, not `utf8`, because header
 * bytes above 0x7F are not valid UTF-8 and a Message-ID is ASCII — a byte-preserving decode
 * cannot corrupt the scan.
 */
export function messageIdFromRaw(raw: Buffer): string | null {
  if (raw.length === 0) return null;
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  const end = crlf >= 0 && (lf < 0 || crlf < lf) ? crlf : (lf >= 0 ? lf : raw.length);
  const head = raw.subarray(0, end).toString("latin1");
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const m = /^message-id:[ \t]*(.+)$/im.exec(unfolded);
  return m ? normalizeMessageId(m[1].trim()) : null;
}

/**
 * The NO texts that say the mailbox does not exist, for a server that sends no RFC 5530 code.
 * Measured: Dovecot answers `NO Mailbox doesn't exist: <name>`, GreenMail `NO STATUS failed. No
 * such mailbox`. A phrasing outside this set keeps the folder's rows, which is the safe direction.
 */
const NONEXISTENT_TEXT =
  /\b(?:doesn['\u2019]?t exist|does not exist|no such (?:mailbox|folder)|unknown mailbox|(?:mailbox|folder) not found)\b/i;

/** Bytes one UID may answer for its Message-ID header field: a folded field, far above real. */
const MESSAGE_ID_FIELD_MAX_BYTES = 8 * 1024;

/**
 * A Message-ID as a PRESENCE key: brackets and space stripped, case folded. A key that matches
 * too much keeps a row; one that matches too little would take a letter the server still holds,
 * so presence errs wide.
 */
const messageIdKey = (id: string): string => id.trim().replace(/^<|>$/g, "").toLowerCase();

/**
 * imapflow's "Command failed": the server answered a command with a tagged NO or BAD. A refused
 * LOGIN is one too and carries `authenticationFailed`, so a caller names that first.
 */
export function isRefusedCommand(err: unknown): boolean {
  const status = (err as { responseStatus?: unknown } | null)?.responseStatus;
  return status === "NO" || status === "BAD";
}

/** A provider-wide refusal that calls for backoff, including RFC 5530 responses. */
export function isProviderRefusal(err: unknown): boolean {
  return providerRefusal(err) !== undefined;
}

/** A tagged refusal to a FETCH that we sent, without any of the server's response text. */
export function imapFetchRefusal(err: unknown): "NO" | "BAD" | null {
  for (let hops = 0; err != null && hops < 8; hops++) {
    const { responseStatus, executedCommand, cause } = err as {
      responseStatus?: unknown; executedCommand?: unknown; cause?: unknown;
    };
    if ((responseStatus === "NO" || responseStatus === "BAD")
      && typeof executedCommand === "string" && /^\S+ (?:UID )?FETCH\b/i.test(executedCommand)) {
      return responseStatus;
    }
    err = cause;
  }
  return null;
}

/**
 * A short fixed code for why a folder read failed, for the incomplete-folder log line. It is
 * built from the error's class, status and code only, never from the server's text.
 */
export function readFailureKind(err: unknown): string {
  if (err instanceof ImapBoundExceeded) return `bound_${err.bound}`;
  if (isProviderRefusal(err)) return "provider_refusal";
  const refusal = imapFetchRefusal(err);
  if (refusal) return `fetch_${refusal.toLowerCase()}`;
  const status = (err as { responseStatus?: unknown } | null)?.responseStatus;
  if (status === "NO" || status === "BAD") return `command_${status.toLowerCase()}`;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Za-z_]{1,40}$/.test(code)) return `code_${code}`;
  const name = err instanceof Error ? err.name : "";
  return /^[A-Za-z]{1,40}$/.test(name) ? `error_${name}` : "error";
}

/** Single letters a server may refuse in one capped fetch before the rest waits for the next pass. */
const IMAP_REFUSED_LETTERS_PER_FETCH = 16;

/**
 * Refused letters in a row, with no letter answered after them, after which the refusal is treated
 * as the session's and not one letter's: isolation stops and nothing from that run is written off.
 */
const IMAP_REFUSED_LETTERS_IN_A_ROW = 3;

/** Suspected letters asked alone again per folder and pass. */
const IMAP_SUSPECTS_ASKED_PER_FETCH = 3;

/** Refused and suspected letters remembered per folder; the oldest entry goes first. */
const IMAP_REFUSED_LETTERS_REMEMBERED = 256;

/**
 * Did a STATUS by name get the server's own statement that the mailbox does not exist? Two
 * readings, both required: imapflow's `NotFound` (a NO, then a LIST of that exact name that
 * answered empty), and the NO itself carrying `[NONEXISTENT]`, or no code and a text in
 * {@link NONEXISTENT_TEXT}. Any other code (`NOPERM`, `UNAVAILABLE`, …) or text is not that.
 */
export function statesMailboxNonexistent(err: unknown): boolean {
  const e = err as { code?: unknown; response?: unknown } | null;
  return e?.code === "NotFound" && saysMailboxNonexistent(e.response);
}

function saysMailboxNonexistent(err: unknown): boolean {
  const e = err as { responseStatus?: unknown; serverResponseCode?: unknown; response?: unknown } | null;
  if (e?.responseStatus !== "NO") return false;
  const parsed = e.response as { attributes?: Array<{ type?: unknown; value?: unknown; section?: Array<{ value?: unknown }> }> } | undefined;
  const attrs = Array.isArray(parsed?.attributes) ? parsed.attributes : [];
  const code = attrs[0]?.section?.[0]?.value ?? e.serverResponseCode;
  if (typeof code === "string") return code.trim().toUpperCase() === "NONEXISTENT";
  const text = attrs.filter((a) => a.type === "TEXT" && typeof a.value === "string").map((a) => a.value).join(" ");
  return NONEXISTENT_TEXT.test(text);
}

/**
 * How much header block a message over the MIME ceiling may bring: the partial fetch's length. A
 * block that fills it may be cut, so it is refused and the message keeps its `mime_too_large` row
 * instead of a row with half its headers.
 */
export const OVERSIZE_HEAD_MAX_BYTES = 256 * 1024;

/**
 * THE PER-MESSAGE CAP on what one body may stream. Against a stated RFC822.SIZE it is the overrun
 * factor's ({@link bodyOverrunCeiling}); a server that states none (absent, or 0) is capped at the
 * MIME ceiling instead, so ordinary large mail from it is stored rather than set aside.
 */
export function messageOverrunCeiling(declared: number | undefined): number {
  return typeof declared === "number" && Number.isFinite(declared) && declared > 0
    ? bodyOverrunCeiling(declared)
    : MAX_RAW_MESSAGE_BYTES;
}

/**
 * The header section as a message with an empty body, or null when it may have been cut. Cut at
 * the first blank line; a server that omits the blank line (GreenMail does) gets one appended —
 * below the cap the section arrived whole either way.
 */
function wholeHeadBlock(raw: Buffer): Buffer | null {
  if (raw.length === 0 || raw.length >= OVERSIZE_HEAD_MAX_BYTES) return null;
  const crlf = raw.indexOf("\r\n\r\n");
  if (crlf >= 0) return raw.subarray(0, crlf + 4);
  const lf = raw.indexOf("\n\n");
  if (lf >= 0) return raw.subarray(0, lf + 2);
  return Buffer.concat([raw, Buffer.from(raw[raw.length - 1] === 0x0a ? "\r\n" : "\r\n\r\n")]);
}

/** Pair a disappearance and arrival only when the Message-ID has one candidate on each side. */
export function correlateMoves(creates: InternalCreate[], deletes: InternalDelete[]): {
  moves: Change[]; creates: InternalCreate[]; deletes: InternalDelete[];
} {
  const delByMsg = new Map<string, InternalDelete | null>();
  for (const d of deletes) {
    if (d.messageId) delByMsg.set(d.messageId, delByMsg.has(d.messageId) ? null : d);
  }
  // A reused header cannot identify which UID moved. Keep the disappearances so the
  // organizer can match arrivals by content after recording the UIDs that went away.
  const arrivals = new Set<string>();
  for (const c of creates) {
    if (!c.messageId || !delByMsg.get(c.messageId)) continue;
    if (arrivals.has(c.messageId)) delByMsg.set(c.messageId, null);
    else arrivals.add(c.messageId);
  }
  const used = new Set<InternalDelete>();
  const moves: Change[] = [];
  const pureCreates: InternalCreate[] = [];
  for (const c of creates) {
    const d = c.messageId ? delByMsg.get(c.messageId) : undefined;
    if (d && !used.has(d)) {
      used.add(d);
      moves.push({
        type: "move", locator: {
          folder: c.folder, ref: makeRef(c.uidValidity, c.uid),
          ...(c.rfc822Size !== undefined ? { rfc822Size: c.rfc822Size } : {}),
        }, raw: c.raw, seen: c.seen,
        ...(c.oversizeBytes !== undefined ? { oversizeBytes: c.oversizeBytes } : {}),
        // The tree rides with the source here too: a move whose message the store does not hold is
        // planned as new, and without it its files would keep mailparser's ids for no reason.
        ...(c.structure !== undefined ? { structure: c.structure } : {}),
        ...(c.attachments !== undefined ? { attachments: c.attachments } : {}),
        ...(c.fingerprintV2 !== undefined ? { fingerprintV2: c.fingerprintV2 } : {}),
        ...(c.useFingerprintV2 === true ? { useFingerprintV2: true } : {}),
      });
    } else {
      pureCreates.push(c);
    }
  }
  const pureDeletes = deletes.filter((d) => !used.has(d));
  return { moves, creates: pureCreates, deletes: pureDeletes };
}

/**
 * Where a bounded flag drain has got to, per folder — in memory, deliberately. Creates resume for
 * free (an ingested UID joins the known-set); flags do not — the server re-reports the identical
 * set for the identical `changedSince`, so take-first-N with no resume point hands back the same
 * N for ever. Not persisted, and that is the safe direction: the folder cursor is held at its
 * previous modseq for the whole drain, so a process dying mid-drain re-reports from the start and
 * re-applies idempotent changes (`applyExternalFlag` answers `changed: false`). Losing this map
 * costs repeated work; it can never lose a flag.
 */
interface FlagDrain {
  /** The UID the next pass starts at. */
  resumeUid: number;
  /** The modseq the whole drain is reading against — held until it finishes. */
  sinceModseq: string;
  /**
   * The modseq the cursor may advance to once the drain COMPLETES, captured when it started.
   *
   * Not the modseq observed on the final pass: a flag changed on a LOW uid halfway through a
   * multi-pass drain sits below the resume point and is never read by it, so advancing past it
   * would drop that change permanently. Advancing only to where the drain began leaves it to be
   * re-reported on the next cycle.
   */
  advanceTo: string;
}

/**
 * `folders` with `lead` moved to the front, and every other position preserved. A lead that is
 * not in the list — a folder renamed or deleted since the stop — leaves the order alone, which is
 * the one safe reading of a name the server no longer has.
 */
function leadWith(folders: readonly string[], lead: string | undefined): string[] {
  const at = lead === undefined ? -1 : folders.indexOf(lead);
  return at <= 0 ? [...folders] : [folders[at]!, ...folders.filter((f) => f !== lead)];
}

/**
 * DAVMAIL ADVERTISES UIDPLUS AND NEVER ANSWERS `UID EXPUNGE` (its 7.0.0 `uid` branch handles FETCH,
 * SEARCH, STORE, COPY and MOVE only), so every `messageDelete(…, { uid: true })` waited out the socket
 * timeout and lost the connection. On a DavMail-greeted connection a removal in `ohmail/_meta`, where
 * every message is a record of ours, is `UID STORE \Deleted` and a plain EXPUNGE (UIDPLUS withheld
 * for the call). In every other folder — `ohmail/Screener` and its siblings hold a person's mail —
 * it is the STORE alone: a plain EXPUNGE would also take what another client flagged and left.
 */
export function withholdUidExpunge(client: unknown): boolean {
  const c = client as {
    capabilities?: Map<string, unknown>;
    mailbox?: { path?: unknown; delimiter?: unknown } | false | null;
    messageDelete?: (range: unknown, options?: unknown) => Promise<unknown>;
    messageFlagsAdd?: (range: unknown, flags: string[], options?: unknown) => Promise<unknown>;
  };
  if (!greetsAsDavMail(client)) return false;
  if (typeof c.messageDelete !== "function" || typeof c.messageFlagsAdd !== "function") return false;
  const original = c.messageDelete.bind(client);
  const flag = c.messageFlagsAdd.bind(client);
  c.messageDelete = async (range: unknown, options?: unknown): Promise<unknown> => {
    if (!isMetaFolder(c.mailbox)) return await flag(range, ["\\Deleted"], options);
    const had = c.capabilities?.get("UIDPLUS");
    c.capabilities?.delete("UIDPLUS");
    try {
      return await original(range, options);
    } finally {
      if (had !== undefined) c.capabilities?.set("UIDPLUS", had);
    }
  };
  return true;
}

/** Is the SELECTED folder `ohmail/_meta`, the one folder whose every message is ohmail's own record? */
function isMetaFolder(mailbox: { path?: unknown; delimiter?: unknown } | false | null | undefined): boolean {
  if (!mailbox || typeof mailbox.path !== "string") return false;
  const d = typeof mailbox.delimiter === "string" && mailbox.delimiter.length === 1 ? mailbox.delimiter : "/";
  return mailbox.path === `ohmail${d}_meta`;
}

/**
 * A folder name as the server spelt it, decoded as imapflow decodes LIST paths: modified UTF-7
 * (RFC 3501 section 5.1.3) unless the session runs UTF-8 names. The write report below and the
 * worker's folder watch both decode through this, so they compare one alphabet.
 */
export function decodeMailboxName(name: string, utf8: boolean): string {
  if (utf8 || !name.includes("&")) return name;
  return name.replace(/&([^-]*)-/g, (_whole, encoded: string) => {
    if (encoded === "") return "&";
    const bytes = Buffer.from(encoded.replace(/,/g, "/"), "base64");
    let out = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    return out;
  });
}

/**
 * Whether a session's folder names travel as UTF-8: the two enabled extensions for which imapflow
 * skips UTF-7, or a rev2-only capability set — imapflow's own isRev2Active rule, key casing and all.
 */
export function sessionUsesUtf8Names(client: unknown): boolean {
  const c = client as {
    enabled?: Iterable<unknown>;
    capabilities?: { has?: (name: string) => boolean };
  };
  const caps = c.capabilities;
  if (typeof caps?.has === "function" && caps.has("IMAP4rev2") && !caps.has("IMAP4rev1")) return true;
  const enabled = c.enabled;
  if (!enabled || typeof (enabled as { [Symbol.iterator]?: unknown })[Symbol.iterator] !== "function") return false;
  for (const value of enabled) if (typeof value === "string" && /^(?:utf8=accept|imap4rev2)$/i.test(value)) return true;
  return false;
}

const FOLDER_WRITES = new Set([
  "APPEND", "MOVE", "COPY", "STORE", "EXPUNGE", "UID MOVE", "UID COPY", "UID STORE", "UID EXPUNGE",
]);

/**
 * Report every folder a write on this connection changes, once per command, as it is sent: the
 * APPEND target, the MOVE or COPY destination, and the selected folder of STORE, MOVE and EXPUNGE.
 * See {@link ImapAdapterOpts.onFolderWrite}. A report that throws never stops the command.
 */
export function reportFolderWrites(client: unknown, report: (path: string) => void): void {
  const driver = client as {
    currentRequest?: { command?: unknown; tag?: unknown; attributes?: unknown } | false;
    mailbox?: { path?: unknown } | false | null;
    write?: (data: unknown) => unknown;
  };
  const write = driver.write;
  if (typeof write !== "function") return;
  let last: unknown;
  driver.write = function (this: typeof driver, data: unknown) {
    const request = this.currentRequest;
    if (request && request.tag !== last && typeof request.command === "string") {
      last = request.tag;
      const verb = request.command.toUpperCase();
      if (FOLDER_WRITES.has(verb)) {
        try {
          const utf8 = sessionUsesUtf8Names(this);
          const args = Array.isArray(request.attributes) ? request.attributes as Array<{ value?: unknown }> : [];
          const named = (arg: { value?: unknown } | undefined) =>
            typeof arg?.value === "string" ? decodeMailboxName(arg.value, utf8) : undefined;
          const target = verb === "APPEND" ? named(args[0])
            : verb.endsWith("MOVE") || verb.endsWith("COPY") ? named(args[args.length - 1]) : undefined;
          if (target !== undefined) report(target);
          const selected = this.mailbox && typeof this.mailbox.path === "string" ? this.mailbox.path : undefined;
          if (verb !== "APPEND" && !verb.endsWith("COPY") && selected !== undefined) report(selected);
        } catch { /* the report is advisory */ }
      }
    }
    return write.call(this, data);
  };
}

/**
 * The longest a folder may go unread while its SELECT keys stay equal — {@link ImapAdapter.provedQuiet}.
 * Equal UIDVALIDITY, UIDNEXT and EXISTS prove no arrival and no expunge (RFC 3501: an append takes a
 * UID at or above UIDNEXT, so an expunge hidden by an append still moves UIDNEXT); HIGHESTMODSEQ
 * proves no flag change on a CONDSTORE server; without CONDSTORE the flag read still runs every
 * pass. The bound covers a server that keeps its keys still while its mail moves.
 */
export const IMAP_QUIET_FULL_READ_MS = 15 * 60_000;

/** What a full read found when it found nothing — the keys a later SELECT must repeat to skip it. */
interface QuietRead {
  uidValidity: string; uidNext: number; exists: number;
  /** The server's HIGHESTMODSEQ, or `null` on a server without CONDSTORE. */
  modseq: string | null;
  /** The cursor this read published — a caller that did not store it is not skipped. */
  cursor: PersistedFolderCursor;
  /** {@link knownPrint} of what the caller handed over: a changed known-set or set-aside reads again. */
  print: string;
  atMs: number;
}

/** An order-free print of a folder's known-set and set-aside rows: count, sum and xor of a mixed hash. */
function knownPrint(known: readonly KnownEntry[], aside: readonly MessageSite[]): string {
  let sum = 0;
  let xor = 0;
  const mix = (a: number, b: number): void => {
    const h = Math.imul((a ^ Math.imul(b, 0x9e3779b1)) >>> 0, 0x85ebca6b) >>> 0;
    sum = (sum + h) >>> 0;
    xor = (xor ^ Math.imul(h ^ (h >>> 13), 0xc2b2ae35)) >>> 0;
  };
  for (const k of known) mix(k.uid, k.seen === true ? 1 : k.seen === false ? 2 : 3);
  for (const a of aside) mix(a.uid, 4 + (Number(a.uidValidity) % 0x7fff));
  return `${known.length}:${aside.length}:${sum}:${xor}`;
}

/** ImapFlow otherwise serializes UID arrays as one decimal token per message. Pack adjacent
 * UIDs just before the wire, preserving the exact membership of each bounded body request. */
function packBodyFetchUids(client: ImapFlow): void {
  const fetch = client.fetch.bind(client);
  client.fetch = (range, query, options) => {
    if (options?.uid && Array.isArray(range) && range.length > 1 && (query.source || query.bodyStructure || query.bodyParts)) {
      const [packed] = uidSetChunks(range, range.length, range.length);
      return fetch(packed!.set, query, options);
    }
    return fetch(range, query, options);
  };
}

/** Every row stream of this connection pulled in slices of the event loop (`slicedFetch`). */
function sliceRowStreams(client: ImapFlow): void {
  if (typeof client.fetch !== "function") return;
  client.fetch = slicedFetch(client.fetch.bind(client)) as ImapFlow["fetch"];
}

/**
 * A plain VANISHED lowers the open mailbox's count, one per UID, as an EXPUNGE does (RFC 7162
 * §3.2.10). imapflow 1.7.8 lowers it only for EXPUNGE, so on a QRESYNC server the next arrival's
 * EXISTS equalled the stale count and was dropped: no `exists`, no doorbell. VANISHED (EARLIER) is
 * not counted. imapflow 2.2.8 counts it itself; drop this with that upgrade (the canary in
 * imap-vanished-count.test.ts goes red on it).
 */
export function countPlainVanished(client: unknown): boolean {
  const c = client as {
    on?: (event: string, fn: (payload: unknown) => void) => unknown;
    mailbox?: { path?: unknown; exists?: unknown } | false | null;
  };
  if (typeof c.on !== "function") return false;
  c.on("expunge", (payload: unknown) => {
    const p = payload as { path?: unknown; vanished?: unknown; earlier?: unknown } | null;
    const mb = c.mailbox;
    if (!p || p.vanished !== true || p.earlier === true) return;
    if (!mb || p.path !== mb.path || typeof mb.exists !== "number" || mb.exists <= 0) return;
    mb.exists -= 1;
  });
  return true;
}

const IMAP_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const IMAP_DATE_TIME = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})[ \t]+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?[ \t]*(?:([+-])(\d{2}):?(\d{2})|UTC|GMT|Z)\s*$/i;

/**
 * An RFC 3501 date-time (`dd-Mon-yyyy HH:MM:SS ±HHMM`) as an instant, read by hand. imapflow reads
 * INTERNALDATE with `new Date(value)` and keeps the raw string when the runtime refuses it, as the
 * phone's engine does; every letter a phone stored then had no arrival time. A valid Date passes.
 * Some servers put a colon inside the zone offset (`±HH:MM`); one optional colon is allowed there.
 * Some servers add fractional seconds after the seconds; an optional fraction of up to nine digits
 * is allowed there and counts as milliseconds (digits past the third are cut).
 * Some servers space the zone away from the clock: any run of spaces or tabs separates the clock
 * from any zone, and a numeric offset, `UTC`, `GMT` or a trailing `Z` all read the same way.
 * Some runtimes leave the day and the local hour unpadded, as one digit; both read as one or two.
 */
export function imapDateTime(v: unknown): Date | null {
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v : null;
  if (typeof v !== "string") return null;
  const m = IMAP_DATE_TIME.exec(v);
  if (m === null) return null;
  const month = IMAP_MONTHS.indexOf(m[2]!.toLowerCase());
  const [day, year, hh, mm, ss] = [m[1], m[3], m[4], m[5], m[6]].map(Number) as [
    number, number, number, number, number,
  ];
  // A word zone (UTC, GMT, Z) carries no numeric offset: it reads as +0000.
  const zh = Number(m[9] ?? 0);
  const zm = Number(m[10] ?? 0);
  if (month < 0 || day < 1 || hh > 23 || mm > 59 || ss > 60 || zh > 23 || zm > 59) return null;
  const ms = Number((m[7] ?? "").slice(0, 3).padEnd(3, "0"));
  const local = Date.UTC(year, month, day, hh, mm, Math.min(ss, 59), ms);
  if (new Date(local).getUTCDate() !== day) return null; // 31-Feb is no date
  return new Date(local - (m[8] === "-" ? -1 : 1) * (zh * 60 + zm) * 60_000);
}

/** Every INTERNALDATE this connection hands back as a Date, where imapflow left the server's string. */
export function readServerDates(client: ImapFlow): void {
  const fix = <T>(m: T): T => {
    const box = m as { internalDate?: unknown } | null;
    if (box !== null && typeof box === "object" && typeof box.internalDate === "string") {
      const at = imapDateTime(box.internalDate);
      if (at !== null) box.internalDate = at;
    }
    return m;
  };
  if (typeof client.fetch === "function") {
    const fetch = client.fetch.bind(client);
    client.fetch = (async function* (...args: Parameters<ImapFlow["fetch"]>) {
      for await (const m of fetch(...args)) yield fix(m);
    }) as unknown as ImapFlow["fetch"];
  }
  if (typeof client.fetchOne === "function") {
    const fetchOne = client.fetchOne.bind(client);
    client.fetchOne = (async (...args: Parameters<ImapFlow["fetchOne"]>) => {
      const m = await fetchOne(...args);
      return m === false ? m : fix(m);
    }) as ImapFlow["fetchOne"];
  }
}

/**
 * `fetchOne` ANSWERS FOR THE MESSAGE IT ASKED ABOUT, NEVER WITH WHATEVER ARRIVED FIRST.
 *
 * imapflow's FETCH command collects every untagged FETCH that arrives while it runs, and its
 * `fetchOne` answers with the first one. A server may send, during any command, the flag changes
 * another session made in the selected mailbox (RFC 3501 §5.2) — the sync worker setting \Seen on a
 * message somebody just opened is one — and a server that sends that update AHEAD of the reply hid
 * the reply: `download` read "no chunk" and ended a part there without an error, and a tree read
 * answered nothing. On 2026-10-19 a forwarded 268 662-byte PDF, read while the worker set \Seen on
 * it, missed its sha256 and the forward was refused. Dovecot and GreenMail send the update after the
 * reply (measured); iCloud, by that forward's timing, before it.
 *
 * Every `fetchOne` on this connection — the chunks imapflow's `download` asks for, the tree, the
 * existence and fingerprint reads — now collects the command's answers and keeps the asked
 * message's own, merged ({@link answerFor}). A range or `*` keeps imapflow's own choice, and a
 * driver that stopped handing `onUntaggedFetch` through to the FETCH (nothing collected) keeps its
 * own answer: neither is worse than before.
 */
export function answerForTheAskedMessage(client: ImapFlow): void {
  if (typeof client.fetchOne !== "function") return;
  const fetchOne = client.fetchOne.bind(client);
  client.fetchOne = (async (seq: SequenceString, query: FetchQueryObject, options?: FetchOptions) => {
    const answers: FetchMessageObject[] = [];
    const own = await fetchOne(seq, query, {
      ...(options ?? {}),
      // imapflow's fetch command streams each untagged FETCH here instead of into its list.
      onUntaggedFetch: (message: FetchMessageObject, done: (err?: Error) => void): void => { answers.push(message); done(); },
    } as FetchOptions);
    return answers.length === 0 ? own : answerFor(answers, seq, query, options?.uid === true);
  }) as ImapFlow["fetchOne"];
}

/** What a FETCH query asks the server to carry back, as the answer's own field names. */
const ASKED_ITEMS: ReadonlyArray<keyof FetchQueryObject & keyof FetchMessageObject> = [
  "bodyParts", "source", "bodyStructure", "envelope", "size", "internalDate", "headers", "threadId", "labels", "flags",
];

/**
 * The answer `fetchOne` gives from every untagged FETCH its command received — see
 * {@link answerForTheAskedMessage}. One message asked (a UID, or a sequence number without the `uid`
 * option): only that message's answers count, and none is `false`, as imapflow says "no such
 * message". Several: the one carrying the most of what the query asked for is the reply, and the
 * others only fill what it left out — a `Map` or `Set` (the body parts, the parts that came decoded)
 * is a union in which the reply's entries win. A range or `*` answers imapflow's way, first come.
 *
 * A UID FETCH reply must carry the UID (RFC 3501 §6.4.8, and imapflow asks for it besides). For a
 * server that leaves it out all the same, an answer that names no UID and carries content the query
 * asked for (a flag is not content: an update carries one) is the answer, alone — nothing tells two
 * such answers apart. A query that asked for no content (an existence check) gets no such reading:
 * there, an update about some other message would read as the asked one still being there.
 */
export function answerFor(
  answers: readonly FetchMessageObject[], seq: SequenceString, query: FetchQueryObject, byUid: boolean,
): FetchMessageObject | false {
  const one = typeof seq === "number" ? seq
    : typeof seq === "bigint" ? Number(seq)
      : /^\d+$/.test(String(seq).trim()) ? Number(String(seq).trim()) : null;
  if (one === null) return answers[0] ?? false;
  const asked = ASKED_ITEMS.filter((k) => Boolean(query[k]));
  const carried = (m: FetchMessageObject, items = asked): number => items.filter((k) => m[k] !== undefined).length;
  const its = answers.filter((m) => (byUid ? m.uid : m.seq) === one);
  if (its.length === 0) {
    const content = asked.filter((k) => k !== "flags");
    const nameless = byUid ? answers.filter((m) => typeof m.uid !== "number" && carried(m, content) > 0) : [];
    return nameless.length === 0 ? false : nameless.reduce((top, m) => (carried(m, content) > carried(top, content) ? m : top));
  }
  if (its.length === 1) return its[0]!;
  const reply = its.reduce((top, m) => (carried(m) > carried(top) ? m : top));
  const merged: Record<string, unknown> = { ...reply };
  for (const m of its) {
    if (m === reply) continue;
    for (const [k, v] of Object.entries(m)) {
      if (v === undefined) continue;
      const mine = merged[k];
      // An empty source reads "no bytes yet", unlike empty headers (a real value);
      // it yields to a positive source, never to one already filled.
      const fillsSource = k === "source" && query.source && Buffer.isBuffer(mine) && mine.length === 0;
      if (mine === undefined || (fillsSource && sourceBytes(m).length > 0)) merged[k] = v;
      else if (mine instanceof Map && v instanceof Map) merged[k] = new Map([...v, ...mine]);
      else if (mine instanceof Set && v instanceof Set) merged[k] = new Set([...v, ...mine]);
    }
  }
  return merged as unknown as FetchMessageObject;
}

/** What a FETCH row must carry to answer its reader — see {@link askedRow}. */
export type AskedItem = "source" | "headers" | "envelope" | "size" | "date" | "uid";

/** The UIDs a command named. A `ReadonlySet<number>` is one; {@link ANY_UID} names a whole range. */
export interface AskedUids { has(uid: number): boolean }

/** The asked set of `1:*` or a sequence window: every message of the folder. */
export const ANY_UID: AskedUids = { has: () => true };

/**
 * IS THIS ROW AN ANSWER TO WHAT ITS FETCH ASKED? imapflow's `fetch()` yields every untagged FETCH
 * its command receives, and a server sends another session's flag change during any command (RFC
 * 3501 §5.2): `* 4 FETCH (UID 9 FLAGS (\Seen))` reads as an answer that carries nothing. Taken as
 * one, a letter marked read in another app during an import was stored as an empty message in its
 * own place, never imported, and moved to the Screener on the server
 * (IMAP-STREAMING-FETCH-TAKES-UNSOLICITED-FLAGS). A row answers when it names a UID the command
 * asked for and carries the item its reader needs: `source` a non-empty Buffer, `headers` a Buffer
 * (GreenMail answers a header field the letter lacks with an empty one; a flag change carries
 * none), `size` a finite number, `date` an INTERNALDATE or an ENVELOPE, `uid` nothing more. Every
 * reader asks it after its own clock, row and byte accounting, so a stray row still counts against
 * every ceiling; `imap-answer-census.test.ts` holds every read of this file to it.
 */
export function askedRow(m: FetchMessageObject, asked: AskedUids, carries: AskedItem): boolean {
  if (typeof m.uid !== "number" || !Number.isInteger(m.uid) || m.uid <= 0 || !asked.has(m.uid)) return false;
  switch (carries) {
    case "source": return Buffer.isBuffer(m.source) && m.source.length > 0;
    case "headers": return Buffer.isBuffer(m.headers);
    case "envelope": return typeof m.envelope === "object" && m.envelope !== null;
    case "size": return typeof m.size === "number" && Number.isFinite(m.size);
    case "date": return m.internalDate !== undefined || (typeof m.envelope === "object" && m.envelope !== null);
    case "uid": return true;
  }
}

const NO_SOURCE = Buffer.alloc(0);

/** A row's source as the byte accounting counts it: a Buffer, or none — never `false` or `undefined`. */
function sourceBytes(m: FetchMessageObject): Buffer {
  return Buffer.isBuffer(m.source) ? m.source : NO_SOURCE;
}

/** An enumeration's UIDs, each once and in order: a flag change on a listed letter is a second row for it. */
function eachUidOnce(uids: readonly number[]): number[] {
  return [...new Set(uids.filter((u) => u > 0))];
}

/** A candidate copy's identity, from its own bytes: what {@link provesLetter} compares. */
interface LetterProof { n: NormalizedMessage; fp: string; fp2: string | null; runtime: string | null; legacy: string }

/**
 * Is this copy the asked letter? The keys ingest stores and looks up (`resolveExisting`): the
 * fingerprint or its runtime-date twin for an `fp1:` row; a legacy key only with its four columns.
 */
function provesLetter(p: LetterProof | null, a: LetterAsk): boolean {
  if (p === null) return false;
  if (a.dedupKey.startsWith("fp2:")) return p.fp2 === a.dedupKey;
  if (isFingerprintDedupKey(a.dedupKey)) return p.fp === a.dedupKey || p.runtime === a.dedupKey;
  return p.legacy === a.dedupKey && verifiesLegacyIdentity(a.legacy, p.n);
}

/** Where a folder stands: the next UID alone is the same again in a folder deleted and made anew. */
const placeOf = (keys: { uidValidity?: unknown; uidNext?: number }): string => `${String(keys.uidValidity)}:${keys.uidNext}`;

export class ImapAdapter implements MailboxAdapter, AdapterPort, FolderScanner {
  private client!: ImapFlow;
  private transporter: Transporter | null = null;
  /**
   * The mailbox's hierarchy delimiter, `null` until `connect()` has learned it. `/` was the start
   * value and a learned answer at once, so a path built before the login read as a flat server's
   * (IMAP-ADAPTER-UNLEARNED-DELIMITER-SILENT); every translator now refuses while it is null.
   */
  private delimiter: string | null = null;
  private organizerPrefix = "";
  private canTryFolders = false;
  /**
   * Listed folders whose NAME holds `/` on a server that nests by another sign (Courier, Cyrus and
   * Dovecot's Maildir++ nest by `.`, where `/` is an ordinary character): canonical name → the path
   * the server listed. The canonical form joins levels with `/`, so the way back cannot tell such a
   * name from a nested folder and asked the server for `Akten.Fall-07` where it has `Akten/Fall-07`:
   * a listed folder that never opened, reported unread on every pass, with the mailbox's first import
   * never closing. Re-derived from every LIST (`learnPassiveFolders`), read by `toServerPathRaw`.
   * Where a nested folder of the same canonical name is listed too, that one keeps the name.
   */
  private literalPaths: ReadonlyMap<string, string> = new Map();
  private sentFolder: string | null = null;
  /**
   * Where the News pile physically lives on THIS mailbox — `ohmail/News`, or the legacy
   * `ohmail/Reads` on a mailbox the organizer has not renamed yet. Re-derived from every LIST
   * (`learnPassiveFolders`) through `pileFolder`, consumed by `toServerPath`, so every select,
   * scan, move and append reaches the pile whichever name the server still has.
   */
  private newsPhysical: string = NEWS_FOLDER;
  /** What the last `ensureFolders` did about the News folder name — the cells' reading. */
  private newsRename: { acted: "renamed" | "merged" | "none"; refused: string | null } =
    { acted: "none", refused: null };
  /**
   * A listed legacy `ohmail/Reads` BESIDE the News pile (News is where the pile lives), else null.
   * Nothing reads it: the resolver prefers News and the scan leaves ohmail's folders out, so the
   * organizer folds it into News ({@link foldLegacyNews}). Re-derived from every LIST.
   */
  private legacyNewsAt: string | null = null;
  /** The listed `ohmail/News`, the fold's destination, else null. */
  private newsAt: string | null = null;
  /**
   * Why the fold is not retried on this connection: `empty` until a LIST may name letters there
   * (LIST-STATUS above 0, or a LIST with no counts), `refused` until the next `ensureFolders`.
   */
  private legacyFoldParked: "empty" | "refused" | null = null;
  /** How many `ensureFolders` this connection ran — the legacy News repair's re-arm. */
  private attaches = 0;
  /**
   * A read-only Sent memo, consulted before a re-LIST ({@link findSentForScan}). Production no
   * longer sets it: read and write share one decision (`findSent`) and a found Sent lands on
   * {@link sentFolder}. A NEGATIVE answer is never memoised, so a mailbox that grows a Sent
   * folder is watched from the next cycle.
   */
  private scanSentFolder: string | null = null;
  /** The provider's Junk path used by the normal mirror sync, resolved from the same LIST roles. */
  private scanJunkFolder: string | null = null;
  /**
   * {@link fetchByUid}'s OWN memo of the resolved Sent path — and unlike {@link scanSentFolder}
   * it holds a NEGATIVE answer too, behind a clock. The scan deliberately re-asks a null every
   * cycle so a mailbox that grows a Sent folder starts being watched on the next cycle; a
   * TARGETED fetch has no such discovery duty per call, and on a no-Sent server the re-ask made
   * every chunked fetch pay a full inventory LIST (round 2's fix covered only
   * the positive path). The TTL keeps discovery honest: a Sent folder created mid-connection
   * reaches the `ownAuthored` stamp within {@link ImapAdapter.TARGETED_SENT_TTL_MS}.
   */
  private targetedSent: { value: string | null; at: number } | null = null;
  private static readonly TARGETED_SENT_TTL_MS = 5 * 60 * 1000;
  /** {@link findSpecialFolders}' memo — positive answers only, a null is re-asked. */
  private specialJunk: string | null = null;
  private specialTrash: string | null = null;
  /**
   * The customer's own folders, canonical, sorted, capped — see {@link
   * PASSIVE_EXCLUDED_SPECIAL_USE}. Derived from the LIST `connect()` and `ensureFolders()`
   * already issue, so discovery costs nothing on the ordinary path; `changesSince` refreshes it
   * every {@link ImapAdapter.PASSIVE_RELIST_CYCLES} passes, which makes a folder created
   * mid-connection visible without a reconnect. `null` means never computed, distinct from
   * computed-and-empty: a server with no user folders answers `[]`, and only a caller that
   * skipped `connect()` sees null.
   */
  private passiveFolders: string[] | null = null;
  /** Folders LIST offered and the passive rule declined, path → reason. Reported, never read. */
  private passiveExcluded = new Map<string, string>();
  /** Kept as an observable report field for callers that inspect older adapter state. */
  private passiveOverflow: string[] = [];
  /**
   * Every canonical path the last LIST that ANSWERED named, whatever class it fell in. `null` until
   * one answered on this connection: a remembered folder is asked by name only when an answered
   * LIST left it out, never on a failed or absent one (see {@link folderStatedGone}).
   */
  private listedPaths: ReadonlySet<string> | null = null;
  private readonly organizerFolderRetry = new Map<string, number>();
  private readonly createdOwnFolders = new Set<string>();
  private readonly absentOwnFolders = new Set<string>();
  private listedOwnFolders = new Set<string>();
  /** `changesSince` passes since the folder inventory was LISTed. See `PASSIVE_RELIST_CYCLES`. */
  private passiveCycle = 0;
  /** When the folder inventory was last learned, on the folder skip's clock: its passes are too few to count by. */
  private passiveListedAt = 0;

  /**
   * Whether {@link watch} has registered a wake callback that is still wanted. Read by
   * {@link rearmWatch} so a re-arm after unwatch (or before any watch) is a no-op instead of a
   * pointless SELECT on a connection nobody is listening to.
   */
  private watchArmed = false;
  private quietGeneration = 0;
  private quietEvents = 0;
  private observeQuiet = false;
  private preparedProof?: QuietSnapshot;
  private preparedScan?: Awaited<ReturnType<ImapAdapter["foldersToScan"]>>;
  private published?: QuietSnapshot;

  // Only the authenticated server's own identification can opt a connection in.
  quietProfileName(caps = this.workerCapabilities()) {
    if (this.pollingInbox || !this.watchArmed || !caps.idle || !caps.condstore || !caps.listStatus) return;
    if (this.client.serverInfo?.name?.toLowerCase() !== "dovecot") return;
    return "dovecot";
  }

  quietProfile() {
    const profile = this.quietProfileName();
    if (!profile) return;
    if (!this.observeQuiet) {
      this.observeQuiet = true;
      const client = this.client;
      const watchId = this.quietGeneration;
      const note = (event?: {path?: string}) => {
        if (watchId === this.quietGeneration && client === this.client && (!event?.path || event.path === this.toServerPath("INBOX"))) this.quietEvents++;
      };
      client.on("exists", note);
      client.on("flags", note);
      client.on("expunge", note);
      // imapflow emits flags only for FETCH responses containing a flag list.
      const driver = client as unknown as {untaggedFetch?: (...args: unknown[]) => unknown};
      const fetch = driver.untaggedFetch;
      if (fetch) driver.untaggedFetch = function(...args) {
        if (client.mailbox) note({path:client.mailbox.path});
        return fetch.apply(this, args);
      };
    }
    return profile;
  }

  private quietSnapshot(scan: Awaited<ReturnType<ImapAdapter["foldersToScan"]>>, at: number): QuietSnapshot | undefined {
    if (!scan.listed || scan.organizerFoldersSkipped || this.legacyNewsBeside() || this.historyWait() > 0) return;
    const folders = new Map<string, QuietFolder>();
    for (const name of scan.folders) {
      const status = scan.status.get(name);
      if (!scan.listed.has(name) || !status || !epochOf(status.uidValidity).known || !status.uidNext ||
        status.messages == null || !status.highestModseq || String(status.highestModseq) === "0") return;
      folders.set(name, { uidValidity: String(status.uidValidity), uidNext: status.uidNext,
        messages: status.messages, highestModseq: String(status.highestModseq) });
    }
    const status = scan.status.get(META_FOLDER);
    const meta = status && epochOf(status.uidValidity).known && status.uidNext && status.highestModseq && status.messages != null
      ? {uidValidity:String(status.uidValidity), uidNext:status.uidNext, messages:status.messages, highestModseq:String(status.highestModseq)}
      : undefined;
    return {at, folders, meta, connection:this.quietGeneration, events:this.quietEvents};
  }

  // Consume this very LIST in the normal walk on a miss. No transaction spans the command.
  async prepareQuietScan(wake = true) {
    const at = this.now();
    const selectedInbox = !!this.client.mailbox && this.client.mailbox.path === this.toServerPath("INBOX");
    const scan = this.preparedScan = await this.foldersToScan();
    const inbox = scan.status.get("INBOX");
    if (wake && inbox && this.inboxGrew(inbox)) this.watchSignal?.();
    this.preparedProof = this.quietSnapshot(scan,at);
    // A selected INBOX can answer from an old view before the server emits
    // even the first untagged flag change. The lease normally selected metadata.
    if (this.preparedProof) this.preparedProof.selectedInbox = selectedInbox ||
      !!this.client.mailbox && this.client.mailbox.path === this.toServerPath("INBOX");
    return this.preparedProof;
  }

  finishQuietScan() {
    const published = this.published;
    this.published = undefined;
    this.preparedProof = undefined;
    this.preparedScan = undefined;
    if (published && published.connection === this.quietGeneration && published.events === this.quietEvents) return published;
    return undefined;
  }

  async rearmQuiet() {
    if (this.client.mailbox && this.client.mailbox.path === this.toServerPath("INBOX")) this.startIdle();
    else await this.rearmWatch();
  }

  private pollingInbox = false;
  private pollTimer?: ReturnType<typeof setTimeout>;
  private idleGap: { last: number | null; elapsed: number } | null = null;

  /** The callback {@link watch} registered — {@link rearmWatch} rings it for the blind-window catch-up. */
  private watchSignal: ((history?: boolean) => void) | null = null;

  /**
   * INBOX as the last {@link changesSince} scan actually SAW it on the server (never the
   * held-back cursor value). `null` until the first scan. See the write site in `changesSince`
   * and the read in {@link rearmWatch}.
   */
  private lastInboxSeen: { uidValidity: string; uidNext: number } | null = null;
  // An import may hold the persisted UIDNEXT at zero. A watch rearm can
  // observe arrivals before reading them, so keep the actual walk separate.
  private lastInboxWalk: { uidValidity: string; uidNext: number } | null = null;
  /** Canonical path → the STATUS the last LIST volunteered. See {@link unchangedPassive}. */
  private passiveStatus: ReadonlyMap<string, FolderStatus> = new Map();
  /** The pass whose LIST carried {@link passiveStatus}; an older reading is not this pass's. */
  private passiveStatusPass = -1;
  /** Folder → in-flight bounded flag drain. See {@link FlagDrain}. */
  private readonly flagDrain = new Map<string, FlagDrain>();
  /**
   * Folder → the last full read that found nothing. In memory like {@link flagDrain}: losing it
   * costs one full read, never a message. See {@link provedQuiet}.
   */
  private readonly quietReads = new Map<string, QuietRead>();

  /** The last complete UID listing for a folder still draining. A fresh SELECT can prove
   * membership stayed fixed; flags are still read from the server on their normal path. */
  private readonly exchangeMembership = new HistoryMembership();
  private exchangeSentLeads = false;
  private importMembership?: { folder: string; epoch: string; uidNext: number; uids: number[]; atMs: number };

  /**
   * Where the last pass's byte budget ran out. In memory beside {@link ImapAdapter.flagDrain} and
   * for the same reason: losing it costs the next pass its lead, never a message — every folder
   * from the stop kept its stored cursor, so the work is re-derived whatever happens to this. A
   * caller that persists the value reported on the batch may hand it back on the cursor, and that
   * one wins.
   */
  private budgetStop: BudgetStop | undefined;
  private firstImportPending = false;

  private turn?: ImapTurnDiagnostics;
  private settlingHistoryTurn = false;
  private historyDeadline = Infinity;
  private historyCandidates = 0;
  private historyBodyUids = 0;
  private chargeHistoryMIME = false;
  private historyStore: ImapHistoryStore | undefined;
  private historyGrant: { expiry: number; reserved: number; spent: number; pace: HistoryPace } | undefined;
  private genericHistoryGrant?: { startedAt: number; reserved: number; spent: number };
  private historyRetryAt = 0;
  private historyWake: ReturnType<typeof setTimeout> | undefined;
  /** Only the hosted worker hands one over ({@link ImapAdapterOpts.folderSkip}). */
  private readonly folderSkip?: FolderSkip;
  private readonly gmail: boolean;
  private pace?: HistoryPace;
  private historyTurnStarted = 0;
  private nextTurnQueuedAt?: number;
  /**
   * How many `changesSince` passes this adapter has run — the ROTATION COUNTER of the flag
   * schedule. See the scheduling block in {@link ImapAdapter.changesSince}.
   *
   * In memory, like {@link flagDrain}, and for the same reason: it decides only WHICH owing folder
   * leads a cycle, so losing it across a reconnect costs one arbitrary starting position and can
   * never cost a flag. Deliberately not persisted — a cursor column that exists only to pick a
   * queue position is a migration and a write per cycle for something a counter answers.
   */
  private flagCycle = 0;
  /** The generic window for adapters without a history store. */
  private importBudgetWindow?: ImapHistoryState["genericWindow"];
  /**
   * Folder → the arrival dates this drain has learned, and the epoch they belong to. See {@link
   * ImapAdapter.arrivalDatesFor}; the ordering rule is {@link arrivalKey}. Keyed by `uidValidity`
   * rather than invalidated by a side effect: a UIDVALIDITY change renumbers every UID, and the
   * obvious invalidation hook (`flagDrain.delete` in `changesSince`) runs AFTER the `fetchCapped`
   * call that would already have read the stale entry — comparing the epoch on read cannot be
   * sequenced wrong. In memory only, for {@link FlagDrain}'s reason: losing it costs one metadata
   * refetch, never mail.
   */
  private readonly dateCache = new Map<string, ImportWindowMetadata>();
  private readonly trialHistory = new Map<string, TrialHistoryFolder>();
  private trialHistoryDrained = false;
  /**
   * Letters a server refused alone, per folder and epoch; see {@link isolateRefused}. `refused` are
   * written off (their failure code kept); `suspects` were refused with nothing answered after them
   * and are asked alone again on a later pass before anything is written off.
   */
  private readonly refusedLetters = new Map<string, {
    uidValidity: string; refused: Map<number, string>; suspects: Map<number, string>;
  }>();
  /**
   * `true` once {@link connect} has fully returned — the guard on the `close` arm of {@link
   * guardAsyncErrors}. The listener is attached BEFORE the dial, so without this flag a
   * connection that never came up would report a fault out of band in addition to rejecting the
   * `await connect()` its caller is holding — one dead mailbox logged as two failures, one at
   * error level with no owner. A `close` before `connect()` returns belongs to the awaited path;
   * only one after it is the out-of-band death this listener exists for.
   */
  private established = false;
  /**
   * `true` while a DELIBERATE teardown is in flight — one hazard the dead-connection handling closes.
   *
   * `close()` calls `logout()`, imapflow's `logout()` calls its own `close()`, and that emits
   * `close` exactly like a dead socket does. Without this flag every clean detach — a roster pass
   * dropping a disabled mailbox, a stand-down, a quarantine, `stop()` — would log
   * `mailbox_connection_error` at error level and (harmlessly, but visibly) enqueue a detach for a
   * mailbox already gone. Log noise masquerading as errors is how a real error line stops being
   * read.
   */
  private closing = false;
  /**
   * Rejects the dial in flight (history pacing, auth, then imapflow's `connect()`). imapflow's `close()`
   * before its socket's `connect` event, or inside the TLS handshake, clears its own connect timer
   * and settles nothing, so a closed dial would otherwise stay pending for ever.
   */
  private abortDial: ((err: Error) => void) | null = null;

  /** The organizer io's resolved `ohmail/_meta` path on THIS login, so a pass costs no LIST; cleared at every dial. */
  private organizerMetaPath: string | null = null;

  /* ══ THE SERVER-VALUE CEILINGS ═══════════════════════════════════════════════════════════════
   *
   * Ceilings on what an arbitrary mail server may make this process do.
   * `imap-bounds.ts` holds the constants and the argument for each; what
   * lives here is the plumbing — a clock, a per-pass budget, and the two helpers every read in
   * this class goes through instead of calling `list()` or `search()` raw.
   */

  /**
   * The clock every ceiling in this class reads. See {@link ImapAdapterOpts.nowMs}.
   *
   * A METHOD, not a field initialised from `this.opts`. Parameter properties and class-field
   * initialisers do not have a stable relative order across TypeScript's `useDefineForClassFields`
   * settings, so a field reading `this.opts` at construction is a `undefined is not a function`
   * waiting for a compiler-option change. A method reads it at call time and cannot be sequenced
   * wrong.
   */
  private now(): number { return (this.opts.nowMs ?? Date.now)(); }

  /**
   * WHEN THE SERVER LAST SAID ANYTHING — see {@link MailboxAdapter.lastServerActivityAt}.
   *
   * A timestamp and nothing else. The entries this is stamped from carry the masked IMAP
   * transcript, and none of it is read or kept: `src` decides, the rest is dropped where it
   * arrives.
   */
  private serverActivityMs: number | null = null;

  lastServerActivityAt(): Date | null {
    return this.serverActivityMs === null ? null : new Date(this.serverActivityMs);
  }

  /**
   * The budget for the `changesSince` pass currently running, or `undefined` outside one.
   *
   * Set on entry and cleared in a `finally` so it can never leak into the NEXT pass — a stale
   * deadline would make a healthy cycle refuse instantly, which is a self-inflicted outage
   * wearing this row's error message.
   */
  private cycleDeadline: ImapDeadline | undefined;

  /**
   * The clock for one read: the per-read ceiling, or the remainder of the pass budget when that
   * is tighter. Composing them is not optional — see {@link IMAP_CYCLE_DEADLINE_MS}: a per-read
   * ceiling alone lets a server be slow once per read, and a pass makes a dozen reads. The
   * refusal names the CLOCK that fired (`read_deadline`/`cycle_deadline`), not the read — the
   * read is already in `folder`, and naming it instead made a COUNT breach and a TIME breach
   * report the same `bound`, hiding which fault an operator is looking at.
   */
  private readDeadline(): ImapDeadline {
    return ImapDeadline.soonest(
      ImapDeadline.in(IMAP_READ_DEADLINE_MS, "read_deadline", () => this.now()),
      this.cycleDeadline,
    );
  }

  /**
   * Retire this connection because a command was abandoned while the server may still be filling
   * it. Neither a fired deadline nor a ceiling that breaks out of a generator CANCELS anything:
   * ImapFlow keeps draining, its queue stays owned by a command nobody reads, and the next SELECT
   * queues behind a response that may be endless. Leaving cleanup to the caller was tried — the
   * worker closes the adapter in its catch arm, but it RETAINS adapters across generic failures,
   * and a `"stop"` truncation does not throw at all. `forceClose()` is the teardown; `closing`
   * marks it deliberate so the connection-error listener stays quiet.
   */
  /**
   * The breach this adapter was retired for, or `null` while usable. A breach must end the
   * connection AND mark the mailbox, or a server that breaches every cycle is reconnected for
   * ever: closing silently never marked it, reporting a connection-ENDED reset the tally, and
   * refusing without closing wedged the lease read and teardown behind the hung command. So:
   * close, and report the BREACH ITSELF — the handler reads it as this mailbox's fault and
   * detaches and quarantines on the spot. Stricter than a failure threshold, deliberately: a
   * breach is not flaky, and quarantine is backoff, not a closed door. `retiredBecause` is the
   * fast-refusal belt for anything still holding this adapter.
   */
  private retiredBecause: ImapBoundExceeded | null = null;

  /**
   * Refuse immediately if this adapter has been retired. Called by every method that would
   * otherwise reach for a connection that is gone.
   *
   * A belt, not the mechanism: the connection is already destroyed, so a call that got past this
   * would fail anyway — just less legibly, and one layer further from the cause.
   */
  private assertUsable(): void {
    if (this.retiredBecause !== null) throw this.retiredBecause;
  }

  /**
   * THE ONE ASK before every organizer write — see {@link WriteDoor}. Called with nothing awaited
   * between it and the command (the write-site census reads that), so the answer is about the
   * instant the command goes out. A missing door is refused like a declining one: an unguarded
   * write has no spelling here.
   */
  private admitWrite(door: WriteDoor | undefined, write: MailboxWriteKind): void {
    if (door === undefined || typeof door.ask !== "function") throw new WriteDeclinedError(write, "no_door");
    const answer = door.ask(write);
    if (!answer.admit) throw new WriteDeclinedError(write, answer.reason);
    if (write === "move" && this.organizerFoldersNeedCheck()) throw this.organizerFolderError();
  }

  /**
   * End this connection because a command was abandoned while the server may still be filling it,
   * and tell whoever owns the adapter what happened.
   *
   * `forceClose` and not `close`: the polite path issues a LOGOUT, imapflow serialises commands,
   * and the abandoned command is exactly what a LOGOUT would queue behind — so the courteous
   * teardown would hang for precisely as long as the hang it is escaping. Destroying the socket is
   * also the only thing that actually ends the abandoned command.
   */
  private retireConnection(breach: ImapBoundExceeded): void {
    // REQUIRED, and it used to be optional with a `read_deadline` fallback. The truncating
    // ceilings pass no error of their own, so they fabricated a deadline that had not fired —
    // reported to the consumer, and rethrown by every later call, as a clock that ran out when the
    // real cause was a server over-answering. The report IS how a mailbox gets marked, so the
    // condition it names is not a diagnostic nicety: it is what an operator reads and what
    // bound-specific handling branches on. A code that names the wrong condition is worse than
    // none.
    const first = this.retiredBecause === null;
    this.retiredBecause ??= breach;
    this.closing = true;
    try { this.forceClose(); } catch { /* the socket is going away regardless */ }
    // Once only. A second report for the same dead connection would be a second detach for a
    // mailbox already gone — harmless, because the consumer's handler is de-duplicated, and still
    // not worth emitting.
    if (!first) return;
    try { this.opts.onConnectionError?.(breach); }
    catch { /* a handler that throws here is the crash that listener exists to prevent */ }
  }

  /**
   * Await one server command under the composed clock, retiring the connection if it does not
   * answer in time. Everything that awaits the server goes through here, not just LIST and
   * SEARCH: the first version raced only those two as the unbounded-response commands, which is
   * true about SIZE and irrelevant to TIME — `getMailboxLock`, `status`, `fetchOne` and
   * `download` all return fixed-size results and can all be left unanswered for ever by a server
   * that stops talking mid-response, parking a pass where no `deadline.check()` is reached.
   */
  private async bounded<T>(op: Promise<T>, folder?: string, within?: ImapDeadline): Promise<T> {
    // Silent: `race` rejects, so the caller propagates and the failure is counted there — and
    // the adapter stays retired, so the NEXT cycle's refusal is counted too. `within` is a
    // caller's tighter clock (the send's look for the server's Sent copy), composed, never wider.
    this.assertUsable();
    return ImapDeadline.soonest(this.readDeadline(), within)
      .race(op, folder, (because) => this.retireConnection(because));
  }

  /**
   * EVERY LIST in this class goes through here.
   *
   * Ten call sites issued `this.client.list()` raw and each one then did something O(n) with the
   * answer — a `Set` of every path, a `map` of every path, a canonicalise-sort-retain. One
   * ceiling in one place is what keeps the eleventh call site from being unbounded again; see
   * {@link IMAP_LIST_MAX_FOLDERS} for the count, and for the honest note that the driver has
   * already buffered the response by the time this runs, which is why the deadline is doing the
   * load-bearing work on this particular read.
   */
  private async listBounded(
    opts?: {
      statusQuery: {
        messages: boolean; uidNext: boolean; highestModseq: boolean; uidValidity: boolean;
      };
    },
  ): Promise<ListResponse[]> {
    const list = await this.bounded(
      opts === undefined ? this.client.list() : this.client.list(opts),
    );
    // A count and never the name, once per change: the same folder is dropped on every LIST.
    return boundListResponse(list, (dropped) => {
      if (dropped === this.droppedPathsLogged) return;
      this.droppedPathsLogged = dropped;
      this.opts.log?.("imap_folder_paths_dropped", { dropped });
    });
  }

  /** The last count `imap_folder_paths_dropped` reported on this adapter. */
  private droppedPathsLogged = 0;

  /**
   * EVERY SEARCH in this class goes through here — the ceiling applied BEFORE the caller copies,
   * sorts or iterates the result. See {@link IMAP_SEARCH_MAX_UIDS}.
   *
   * The `false` imapflow answers for a refused SEARCH is passed straight through: distinguishing
   * "refused" from "no matches" is the caller's obligation and several of them do it differently.
   */
  private async searchBounded(
    query: Parameters<ImapFlow["search"]>[0],
    // `{ uid?: boolean }` written out rather than `Parameters<…>[1]`: `ImapFlow.search` is
    // OVERLOADED and `Parameters<>` resolves to the LAST overload, whose `returnOptions` is
    // required — so the inferred type rejects the `{ uid: true }` every call site here passes.
    opts: { uid?: boolean },
    folder?: string,
    within?: ImapDeadline,
  ): Promise<number[] | false> {
    const found = await this.bounded(this.client.search(query, opts), folder, within);
    return boundSearchResult(found as number[] | false);
  }

  private historicalImportRemaining(): number {
    const now = this.now();
    if (this.gmail && this.pace) {
      const grant = this.historyGrant;
      return grant ? Math.max(0, grant.reserved - grant.spent) : this.pace.remaining(now);
    }
    if (this.chargeHistoryMIME && !this.gmail) return Infinity;
    const grant = this.genericHistoryGrant;
    if (grant) return Math.max(0, grant.reserved - grant.spent);
    this.importBudgetWindow = this.currentGenericWindow(this.importBudgetWindow, now);
    return Math.max(0, IMPORT_BANDWIDTH_BUDGET_BYTES - this.importBudgetWindow.used);
  }

  private accountHistoricalImport(bytes: number): void {
    if (this.gmail && this.pace) {
      if (this.historyGrant) this.historyGrant.spent += bytes;
      else this.pace.charge(this.now(), bytes);
      return;
    }
    if (this.chargeHistoryMIME && !this.gmail) return;
    if (this.genericHistoryGrant) this.genericHistoryGrant.spent += bytes;
    else {
      this.historicalImportRemaining();
      this.importBudgetWindow!.used += bytes;
    }
  }

  private currentGenericWindow(window: ImapHistoryState["genericWindow"], now: number) {
    return window && now - window.startedAt < HISTORY_DAY_MS ? window : { startedAt: now, used: 0 };
  }

  private async reserveGenericHistoryBytes(maximum: number): Promise<void> {
    if (!this.historyStore || this.genericHistoryGrant) return;
    const now = this.now();
    let grant: ImapAdapter["genericHistoryGrant"];
    // Reserve before reading so another adapter sees the same mailbox allowance.
    await this.historyStore.update((state) => {
      const window = this.currentGenericWindow(state?.genericWindow, now);
      const reserved = Math.min(maximum, Math.max(0, IMPORT_BANDWIDTH_BUDGET_BYTES - window.used));
      grant = { startedAt: window.startedAt, reserved, spent: 0 };
      return {
        ...(state ?? { cooldownUntil: 0, rate: 1, buckets: [] }),
        genericWindow: { ...window, used: window.used + reserved },
      };
    });
    this.genericHistoryGrant = grant;
  }

  private async settleGenericHistoryBytes(): Promise<void> {
    const grant = this.genericHistoryGrant;
    this.genericHistoryGrant = undefined;
    if (!grant || grant.reserved === grant.spent || !this.historyStore) return;
    await this.historyStore.update((state) => {
      if (!state?.genericWindow || state.genericWindow.startedAt !== grant.startedAt) {
        return state ?? { cooldownUntil: 0, rate: 1, buckets: [] };
      }
      return {
        ...state,
        genericWindow: { startedAt: grant.startedAt, used: state.genericWindow.used + grant.spent - grant.reserved },
      };
    });
  }

  constructor(private readonly config: ImapConfig, private readonly opts: ImapAdapterOpts = {}) {
    this.gmail = historyPolicy(config.host, false)?.provider === "gmail";
    this.historyStore = opts.historyStore;
    if (opts.folderSkip) this.folderSkip = new FolderSkip(opts.folderSkip);
  }

  /** Bind stores supplied by the sync host even when it did not construct the adapter. */
  async useHistoryStore(store: ImapHistoryStore): Promise<void> {
    if (this.historyStore || (this.gmail && !this.pace)) return;
    this.historyStore = store;
    if (!this.pace) return;
    const state = await this.readHistoryPace(store);
    if (state) this.pace = state;
  }

  private async readHistoryPace(store: ImapHistoryStore): Promise<HistoryPace | null> {
    const now = this.now();
    const state = await store.read();
    if (!state) return null;
    let pace = new HistoryPace(now, state);
    if (state.cooldownUntil > pace.cooldownUntil) {
      // Persist the repaired absolute deadline once. Otherwise each reconnect would restart the cap.
      await store.update((latest) => {
        pace = new HistoryPace(now, latest);
        return pace.snapshot(now);
      });
    }
    return pace;
  }

  private async reserveHistoryBytes(
    maximum = Math.max(MAX_RAW_MESSAGE_BYTES + 1, this.opts.maxBatchBytes ?? DEFAULT_SYNC_BATCH_MAX_BYTES),
  ): Promise<void> {
    if (!this.historyStore || this.historyGrant) return;
    const now = this.now();
    const expiry = historyExpiry(now + IMAP_CYCLE_DEADLINE_MS);
    let grant: NonNullable<ImapAdapter["historyGrant"]> | undefined;
    await this.historyStore.update((state) => {
      const pace = new HistoryPace(now, state);
      if (pace.cooldownUntil > now && this.pace) {
        this.pace.cooldownUntil = pace.cooldownUntil;
        if (this.turn) this.turn.capReason = "cooldown";
        throw this.historyCooldownError();
      }
      const reserved = Math.min(maximum, pace.remaining(now));
      pace.add(expiry, reserved);
      grant = { expiry, reserved, spent: 0, pace };
      return pace.snapshot(now);
    });
    this.historyGrant = grant;
  }

  private async settleHistoryBytes(): Promise<void> {
    const grant = this.historyGrant;
    this.historyGrant = undefined;
    if (!grant || grant.reserved === grant.spent || !this.historyStore) return;
    const now = this.now();
    await this.historyStore.update((state) => {
      const pace = new HistoryPace(now, state);
      // The charge was durable before the first read. After a crash, the unused part also ages
      // out. After a return, refund it while keeping every literal that crossed the wire.
      pace.add(grant.expiry, grant.spent - grant.reserved);
      return pace.snapshot(now);
    });
  }

  private historyLiteralFits(bytes: number): boolean {
    if (!this.chargeHistoryMIME || bytes <= this.historicalImportRemaining()) return true;
    const now = this.now();
    const credit = this.historyGrant ? this.historicalImportRemaining() : 0;
    const eligible = (this.historyGrant?.pace ?? this.pace!).eligible(now, Math.max(0, bytes - credit));
    if (eligible > now) {
      this.historyRetryAt = this.historyRetryAt > now ? Math.min(this.historyRetryAt, eligible) : eligible;
      if (this.turn) this.turn.capReason = "daily_bytes";
    }
    return false;
  }

  private async persistHistoryRefusal(): Promise<void> {
    if (!this.historyStore || !this.pace || this.historyWait() === 0) return;
    const now = this.now();
    const { cooldownUntil, rate } = this.pace;
    await this.historyStore.update((state) => {
      const pace = new HistoryPace(now, state);
      pace.cooldownUntil = Math.min(now + MAX_PROVIDER_WAIT_MS, Math.max(pace.cooldownUntil, cooldownUntil));
      pace.rate = Math.min(pace.rate, rate);
      return pace.snapshot(now);
    });
  }

  private armHistoryWake(): void {
    clearTimeout(this.historyWake);
    const wait = this.historyRetryAt - this.now();
    if (wait > 0 && this.watchSignal && !this.closing) {
      this.historyWake = setTimeout(() => this.watchSignal?.(true), wait);
      this.historyWake.unref?.();
    }
  }

  private async prepareHistoryPace(): Promise<HistoryPace | undefined> {
    const policy = historyPolicy(this.config.host, false);
    if (!policy) return;
    const key = createHash("sha256").update(policy.provider)
      .update("\0").update(this.config.auth.user.toLowerCase()).digest("hex");
    if (this.historyStore) {
      return await this.readHistoryPace(this.historyStore) ?? new HistoryPace(this.now());
    }
    // An injected client owns its fixture connection and has no shared provider account.
    return this.opts.client ? (this.pace ?? new HistoryPace(this.now())) : historyPace(key, this.now());
  }

  private historyWait(): number {
    return Math.max(0, (this.pace?.cooldownUntil ?? 0) - this.now());
  }

  private historyCooldownError(): Error {
    return Object.assign(new Error("IMAP history is cooling down"), { code: "ETHROTTLE", throttleReset: this.historyWait() });
  }

  setFirstImportPending(pending: boolean): void {
    if (pending && !this.firstImportPending) this.trialHistoryDrained = false;
    this.firstImportPending = pending;
  }

  async connect(): Promise<void> {
    // Deadlines on both transports (see `ImapConfig.timeouts`), and the TLS floor on both
    // (see `imapTlsFloor`) — every option either transport gets is assembled by the two
    // exported builders, so there is exactly one place where a `secure: false` from the
    // onboarding body turns into a socket, and it cannot be reached without the floor.
    //
    // Both connection-lifecycle flags are reset here rather than only initialised at construction,
    // so a re-dialled adapter cannot inherit the previous connection's teardown state and silently
    // swallow the new connection's death. See {@link established} and {@link closing}.
    this.cancelIdleRetry();
    this.declinedRounds = 0;
    this.quietGeneration++;
    this.quietEvents = 0;
    this.observeQuiet = false;
    this.finishQuietScan();
    this.established = false;
    this.closing = false;
    this.organizerMetaPath = null;
    // FIRST, before any option is assembled: resolve the auth. For a password config this is a
    // no-op; for an OAuth config it awaits `fetchAccessToken()` into a literal token. Doing it here
    // — above the injected-client branch too — is what makes "connect() fetches a token, and a
    // re-dial fetches a FRESH one" true regardless of how the client was constructed.
    // A close can arrive before even the history pacing read has finished.
    let closed: Error | undefined;
    let abort!: (err: Error) => void;
    const aborted = new Promise<never>((_, reject) => {
      abort = (err) => {
        closed = err;
        reject(err);
      };
    });
    void aborted.catch(() => { /* raced below */ });
    this.abortDial = abort;
    try {
      const pace = await Promise.race([this.prepareHistoryPace(), aborted]);
      if (closed) throw closed;
      if (pace) this.pace = pace;
      if (this.historyWait() > 0) throw this.historyCooldownError();
      const resolvedAuth = await Promise.race([resolveImapAuth(this.config.auth), aborted]);
      if (closed) throw closed;
      if (this.opts.client) {
        this.client = this.opts.client as ImapFlow;
        sliceRowStreams(this.client);
        answerForTheAskedMessage(this.client);
        readServerDates(this.client);
        countPlainVanished(this.client);
        this.guardAsyncErrors();
      } else {
        this.client = new ImapFlow(imapFlowOptions({ ...this.config, auth: resolvedAuth }, { logger: this.opts.logger }));
        const { onCommand, onSocketState } = this.opts;
        if (onCommand) {
          // One request may write more than once for literals or authentication.
          // DONE is the one untagged command. Never inspect a command's arguments.
          const driver = this.client as unknown as {
            currentRequest?: { command: string; tag: string };
            write(data: unknown): unknown;
          };
          const write = driver.write;
          let last: string | undefined;
          driver.write = function(data) {
            const request = this.currentRequest;
            const result = write.call(this,data);
            if (data === "DONE") onCommand("DONE");
            else if (request && request.tag !== last) { last = request.tag; onCommand(request.command); }
            return result;
          };
        }
        if (onSocketState) this.client.once("close", () => onSocketState("close"));
        packBodyFetchUids(this.client);
        sliceRowStreams(this.client);
        answerForTheAskedMessage(this.client);
        readServerDates(this.client);
        countPlainVanished(this.client);
        // BEFORE the dial, not after, and the ordering is the whole point. imapflow's own
        // `emitError` routes to `initialReject` only while the connect promise is pending; the
        // moment it resolves, every later failure is a plain `emit("error")`. `connect()` is
        // followed here by `list()`, so "after `await connect()`" already has a window in which
        // a dead socket would emit into nothing.
        this.guardAsyncErrors();
        const dial = this.client.connect();
        dial.catch(() => { /* abandoned once aborted: its socket is already destroyed */ });
        await Promise.race([dial, aborted]);
        if (closed) throw closed;
        onSocketState?.("open");
        // STARTTLS may replace the original socket. Use the transport the session ended on.
        const socket = (this.client as unknown as { socket?: { setNoDelay?: (enabled: boolean) => unknown } }).socket;
        if (typeof socket?.setNoDelay === "function") socket.setNoDelay(true);
      }
    } finally {
      if (this.abortDial === abort) this.abortDial = null;
    }
    if (this.opts.onFolderWrite) reportFolderWrites(this.client, this.opts.onFolderWrite);
    withholdUidExpunge(this.client);
    const list = await this.listBounded();
    /**
     * One alphabet for the whole adapter, and the NAMESPACE wins. Reading the LIST alone let the
     * adapter and the lease resolution disagree: `resolveOhmailFolder` takes the first personal
     * namespace's delimiter above everything, while `toServerPath` took the LIST's. When they
     * disagree the adapter builds a second folder tree — `ensureFolders` creates at one spelling
     * and every other call site addresses the other, so a message filed into `ohmail/Reads` goes
     * to a path that does not exist. The namespace is read first so one spelling serves both; the
     * LIST row stays as the second source.
     */
    /* ONE character, from whichever source answers — the same filter `metaAlphabet` applies with
       its own `one()`. Guarding only the namespace half (as the first version of this did) leaves
       a server whose LIST reports an empty or multi-character delimiter handing the adapter one
       alphabet and the resolution another, which is the exact divergence this line exists to end.
       Total, or it is not an invariant. */
    const one = (d: unknown): string | undefined =>
      (typeof d === "string" && d.length === 1 ? d : undefined);
    const ns = personalNamespacesOf(this.client as unknown as MetaNamespaceSource);
    const answered = one(ns[0]?.delimiter)
      ?? one(list.find((f) => f.path.toUpperCase() === "INBOX")?.delimiter)
      ?? one(list[0]?.delimiter);
    /* `/` when the server named none is a LEARNED default (a flat namespace is a decision), said
       once so it cannot pass for a server that answered `/`. */
    if (answered === undefined) this.opts.log?.("imap_delimiter_defaulted", {});
    this.delimiter = answered ?? "/";
    this.organizerPrefix = "";
    this.discoverOrganizerRoot(list, ns);
    this.sentFolder = this.findSent(list);
    // AFTER the delimiter and the Sent resolution, both of which it reads. See
    // {@link ImapAdapter.passiveFolders}: this is discovery for free, off a LIST already issued.
    this.learnPassiveFolders(list);
    if (this.config.smtp) {
      this.transporter = nodemailer.createTransport(smtpTransportOptions(this.config));
      this.transporter.use("stream", releaseGatePlugin as never);
    }
    // LAST. Everything above is still owned by the promise the caller is awaiting; from here on a
    // failure has nowhere to be reported except the `close`/`error` listeners.
    this.established = true;
  }

  /**
   * The two listeners that make an asynchronous connection death observable. `error`: Node throws
   * when it is emitted unheard and the worker exits on that — one mailbox's timeout once killed a
   * shard; attached UNCONDITIONALLY, and {@link ImapAdapterOpts.onConnectionError} is only how
   * the caller is told. `close`: a socket that ENDS emits `close`, never `error`, and with nothing
   * listening a deployment stopped syncing in silence — so `close` routes to the same callback,
   * guarded by {@link closing} and {@link established}. Fakes without an event surface bypass
   * this, so the worker also bounds by duration; a test drives both arms through an injected
   * EventEmitter.
   */
  private guardAsyncErrors(): void {
    const emitter = this.client as unknown as { on?: (ev: string, fn: (e: unknown) => void) => void };
    if (typeof emitter.on !== "function") return;   // an injected fake without an event surface
    /* THE ACTIVITY STAMP. `src: "s"` is a line READ from the server, `"c"` one we wrote; only the
       first is evidence about the link. Nothing but the moment is taken — see
       {@link serverActivityMs} — and a fake with no `emitLogs` simply never stamps, which
       `lastServerActivityAt` reports as `null` rather than as silence. */
    emitter.on("log", (entry: unknown) => {
      if (typeof entry !== "object" || entry === null) return;
      const { src, code, err, throttleReset } = entry as {
        src?: unknown; code?: unknown; err?: { code?: unknown }; throttleReset?: unknown;
      };
      if (src === "s") this.serverActivityMs = this.now();
      const throttled = code === "ETHROTTLE" || err?.code === "ETHROTTLE";
      // End a throttled history command before the driver retries it on its shorter timer.
      // The turn returns its completed folders and the mailbox observes the provider's wait.
      if ((throttled || err) && this.noteHistoryRefusal(err ?? { code, throttleReset })
        && throttled && this.turn?.history && !this.closing) {
        this.closing = true;
        queueMicrotask(() => this.forceClose());
      }
    });
    emitter.on("error", (err: unknown) => {
      // A handler that throws inside an `error` listener is the same uncaught exception again,
      // one frame further out. There is nowhere for it to go, so it goes nowhere.
      try { this.opts.onConnectionError?.(err); } catch { /* never re-raise from here */ }
    });
    const guarded = this.client;
    emitter.on("close", () => {
      if (this.opts.idleRearm && guarded !== this.client) return;
      this.cancelIdleRetry();
      if (this.closing || !this.established) return;
      // ONCE per connection. imapflow guards its own `close()` against re-entry, but a second
      // `close` reaching the worker would enqueue a second detach for a mailbox already gone, and
      // deduplicating it is a property of today's `handleConnectionError` rather than of
      // this adapter.
      this.established = false;
      const hint = this.gmail && providerRefusal({
        code: "NoConnection", reason: (this.client as unknown as { byeReason?: unknown }).byeReason,
      });
      if (hint && this.pace) {
        const error = Object.assign(new Error("IMAP provider quota exceeded"), { code: "ETHROTTLE", throttleReset: hint.wait });
        const recordedByTurn = this.noteHistoryRefusal(error);
        if (recordedByTurn && !this.settlingHistoryTurn) return;
        if (!recordedByTurn) {
          this.pace.reduceRate();
          this.pace.cooldownUntil = Math.max(this.pace.cooldownUntil, this.now() + hint.wait);
        }
        const report = (): void => {
          try { this.opts.onConnectionError?.(error); } catch { /* as above */ }
        };
        void this.persistHistoryRefusal().then(report, report);
        return;
      }
      try { this.opts.onConnectionError?.(new ImapConnectionClosedError()); } catch { /* as above */ }
    });
  }

  async close(): Promise<void> {
    this.cancelIdleRetry();
    clearTimeout(this.pollTimer);
    clearTimeout(this.historyWake);
    this.exchangeMembership.clear();
    // A dial still in flight has no session to log out of; LOGOUT would wait on the handshake.
    if (this.abortDial !== null) { this.forceClose(); return; }
    // BEFORE the logout, because `logout()` itself emits `close` — see {@link closing}.
    this.closing = true;
    // A RETIRED adapter is already destroyed, and its LOGOUT would queue behind the very command
    // that retired it — so a caller tearing down after a breach would wait out the hang it was
    // escaping. On the quarantine path that matters twice over: the status write happens AFTER
    // the detach, so a teardown that never returns is a mailbox that is never marked.
    if (this.retiredBecause !== null) { this.transporter?.close(); this.established = false; return; }
    try { await this.client?.logout(); } catch { this.client?.close(); /* a refused LOGOUT falls back to destroying the socket */ }
    this.transporter?.close();
    this.established = false;
  }

  /**
   * Tear the connection down NOW — no LOGOUT. imapflow serializes commands, so a graceful
   * `logout()` queues BEHIND whatever command is currently hung; a caller abandoning a
   * timed-out operation that then awaited {@link close} would wait exactly as long as the hang
   * it was escaping (the Junk window's deadline reviews caught this). `client.close()` destroys
   * the socket, which is also what actually ENDS the hung command. For deliberate teardown of a
   * healthy connection, {@link close} remains the polite path.
   */
  forceClose(): void {
    this.cancelIdleRetry();
    clearTimeout(this.pollTimer);
    clearTimeout(this.historyWake);
    this.exchangeMembership.clear();
    this.closing = true;
    try { this.client?.close(); } catch { /* already down */ }
    const abort = this.abortDial;
    this.abortDial = null;
    abort?.(Object.assign(new Error("the connection was closed while it was being dialled"), { code: "NoConnection" }));
    this.transporter?.close();
    this.established = false;
  }

  /**
   * IMAP NOOP — see {@link MailboxAdapter.noop}. Raw, NOT through {@link bounded}: the caller
   * supplies a window an order of magnitude shorter than the read deadline, which is the point
   * of a heartbeat. A retired connection still refuses.
   */
  async noop(): Promise<void> {
    this.assertUsable();
    await this.client.noop();
    // The NOOP ended IDLE, and imapflow restarts it only after its 15 s auto-IDLE delay.
    if (this.watchArmed && this.client.mailbox && this.client.mailbox.path === this.toServerPath("INBOX")) this.startIdle();
  }

  /**
   * Whether this connection can still carry a command: connected, not retired, not closing, and
   * imapflow's own `usable` — cleared the moment its socket closes or ends, before any listener
   * here runs. The send door reuses a connection only on `true`; a double without `usable`
   * reads `false` and is dialled fresh every time.
   */
  isLive(): boolean {
    return this.established && !this.closing && this.retiredBecause === null
      && (this.client as unknown as { usable?: unknown } | undefined)?.usable === true;
  }

  /** A snapshot of the authenticated connection. Never probe a server for the cost meter. */
  workerCapabilities() {
    const { auth, host } = this.config;
    const oauth = "fetchAccessToken" in auth ? auth.provider : undefined;
    const server = host.trim().toLowerCase().replace(/\.$/, "");
    const family = oauth === "google" || this.gmail ? "gmail"
      : oauth === "microsoft" || server === "outlook.office365.com" || server === "imap-mail.outlook.com" ? "microsoft"
      : server === "imap.mail.me.com" || server === "imap.icloud.com" ? "icloud"
      : /^imap\.(?:gmx\.(?:net|de|com|at|ch)|web\.de)$/.test(server) ? "gmx_other"
      : "other";
    const advertised = this.client?.capabilities;
    return {
      family,
      idle: advertised?.has("IDLE") === true,
      condstore: advertised?.has("CONDSTORE") === true,
      qresync: advertised?.has("QRESYNC") === true,
      listStatus: advertised?.has("LIST-STATUS") === true,
      // RFC 5465: the server reports changes in folders this connection has not selected.
      notify: advertised?.has("NOTIFY") === true,
    } as const;
  }

  /**
   * Whether a decoded server path is the organizer's record folder. Visits write there (the lease,
   * the profile) and the lease gate reads it on every visit, so the folder watch never wakes for it.
   */
  isOrganizerRecordFolder(serverPath: string): boolean {
    return this.toCanonical(serverPath) === META_FOLDER;
  }

  async capabilities(): Promise<ImapCapabilities> {
    const c = this.client.capabilities;
    const base: ImapCapabilities = {
      move: c.has("MOVE"),
      uidplus: c.has("UIDPLUS"),
      condstore: c.has("CONDSTORE"),
      qresync: c.has("QRESYNC"),
      idle: c.has("IDLE"),
      specialUse: c.has("SPECIAL-USE"),
      sentFolder: this.sentFolder,
      // The path the scan WATCHES — the name fallback where SPECIAL-USE gave nothing. See the
      // interface doc for who reads it and why `sentFolder` alone would miss those providers.
      watchedSentFolder: this.sentFolder ?? this.scanSentFolder,
    };
    return { ...base, ...this.opts.capabilityOverrides };
  }

  exchangeHistoryLimit(): number | undefined {
    const condstore = this.opts.capabilityOverrides?.condstore ?? this.client.capabilities.has("CONDSTORE");
    const policy = historyPolicy(this.config.host, condstore);
    return policy?.provider === "exchange" ? policy.candidates : undefined;
  }

  organizerFoldersNeedCheck(): boolean {
    return this.organizerFolderRetry.size !== 0;
  }

  organizerFolderRefused(folder: string): boolean {
    return this.organizerFolderRetry.has(canonicalDestination(folder));
  }

  checkOrganizerFolders(): void {
    for (const folder of this.organizerFolderRetry.keys()) {
      if (!this.retryOrganizerFolder(folder)) throw this.organizerFolderError();
    }
  }

  private organizerFolderError(cause?: unknown): LeaseUnavailableError {
    return new LeaseUnavailableError("The server does not allow ohmail to use its organizer folders", {
      op: "organizer_folders_unavailable", cause,
    });
  }

  private retryOrganizerFolder(folder: string): boolean {
    return this.now() >= (this.organizerFolderRetry.get(folder) ?? 0);
  }

  private deferOrganizerFolder(folder: string, err: unknown): boolean {
    const reply = err as { responseStatus?: unknown; code?: unknown; serverResponseCode?: unknown } | null;
    if (reply?.responseStatus !== "NO" || reply.code === "ETHROTTLE"
      || reply.serverResponseCode === "UNAVAILABLE" || reply.serverResponseCode === "LIMIT") return false;
    // Allow recovery without tying provider capability probes to the mail poll interval.
    this.organizerFolderRetry.set(folder, this.now() + 5 * 60_000);
    return true;
  }

  /** Bootstrap from the settings folder itself, before a reader can open the shared profile. */
  private discoverOrganizerRoot(list: ListResponse[], ns: ReturnType<typeof personalNamespacesOf>): void {
    const d = this.learnedDelimiter();
    const folders = `Folders${d}`;
    const primary = ns[0]?.prefix ?? "";
    const names = new Set(list.map(({ path }) => path));
    const top = [META_FOLDER, ...OHMAIL_FOLDERS, LEGACY_NEWS_FOLDER]
      .some((name) => names.has(name.replace("/", d)));
    const personal = ns.some((entry) => entry.prefix === folders && entry.delimiter === d);
    // Keep a working top-level tree. A folder merely named Folders does not establish a namespace.
    if (!top && (primary === folders || (primary === "" && (
      names.has(`${folders}ohmail${d}_meta`) || (personal && names.has("Folders"))
    )))) this.organizerPrefix = folders;
    this.canTryFolders = !top && primary === "" && !this.organizerPrefix
      && (d === "/" || names.has("Folders"));
  }

  private async createMetaAtRoot(path: string, create: (path: string) => Promise<void>): Promise<void> {
    try {
      await create(path);
    } catch (err) {
      const reply = err as { responseStatus?: string; responseText?: string; response?: string; message?: string };
      const d = this.learnedDelimiter();
      if (!this.canTryFolders || path !== `ohmail${d}_meta` || reply?.responseStatus !== "NO"
        || !/\boperation not allowed\b/i.test(reply.responseText ?? reply.response ?? reply.message ?? "")) throw err;
      const prefix = `Folders${d}`;
      await create(prefix + path);
      this.organizerPrefix = prefix;
      this.organizerMetaPath = null;
    }
    this.canTryFolders = false;
  }

  private organizerFolderAccess(folder: string, { allowMissingOnSelect = false } = {}): OrganizerFolderAccess {
    const check = (): void => {
      if (!this.retryOrganizerFolder(folder)) throw this.organizerFolderError();
    };
    const attempt = async <T>(command: () => Promise<T>, allowMissing = false): Promise<T> => {
      check();
      try {
        return await command();
      } catch (err) {
        if (!(allowMissing && lockSaysMissing(err)) && this.deferOrganizerFolder(folder, err)) {
          throw this.organizerFolderError(err);
        }
        throw err;
      }
    };
    return {
      check,
      create: (path, command) => attempt(() => this.createMetaAtRoot(path, command)),
      folderRoot: () => this.organizerPrefix ? "Folders/ohmail" : undefined,
      select: async (command) => {
        const result = await attempt(command, allowMissingOnSelect);
        this.organizerFolderRetry.delete(folder);
        return result;
      },
    };
  }

  async ensureFolders(door: WriteDoor): Promise<void> {
    // Check before the legacy rename/sweep too: recovery first proves the folders usable.
    this.checkOrganizerFolders();
    const recovering = this.organizerFoldersNeedCheck();
    let list = await this.listBounded();
    this.sentFolder = this.findSent(list);
    this.learnPassiveFolders(list);
    /**
     * THE ONE-TIME News RENAME (0.22) — an organizer act: `ensureFolders` runs only under the
     * lease (the worker gates on role, the sidecar on `organizing`/`permitted`), so a reader
     * install can never reach this. Reads-and-no-News is one atomic server RENAME; both present
     * (a user-made News folder, or a rename a crash left half-recorded) is a sweep into News and
     * a DELETE that `deleteFolderByPath` authorizes only against an empty, unchanged fence. Any
     * refusal or throw leaves the mailbox exactly as found — `newsPhysical` still says Reads, so
     * every read and filing keeps working, and the next cycle retries. A ceiling breach is the
     * one thing that propagates: swallowing it here would re-pay it every cycle (`imap-bounds.ts`).
     */
    this.newsRename = { acted: "none", refused: null };
    this.legacyFoldParked = null;
    this.attaches += 1;
    const canon = new Set(list.map((f) => this.toCanonical(f.path)));
    const at = (c: string): string | null =>
      canon.has(c) ? c : (canon.has(`INBOX/${c}`) ? `INBOX/${c}` : null);
    const readsAt = at(LEGACY_NEWS_FOLDER);
    const newsAt = at(NEWS_FOLDER);
    if (readsAt !== null && !recovering) {
      try {
        if (newsAt === null) {
          const dst = readsAt.startsWith("INBOX/") ? `INBOX/${NEWS_FOLDER}` : NEWS_FOLDER;
          this.admitWrite(door, "folder_rename");
          await this.client.mailboxRename(this.toServerPathRaw(readsAt), this.toServerPathRaw(dst));
          this.newsRename = { acted: "renamed", refused: null };
        } else {
          const swept = await this.moveAllByPath(this.toServerPathRaw(readsAt), this.toServerPathRaw(newsAt), door);
          // A refused sweep is not retried by the per-pass fold until the next attach.
          if (swept.refused) this.legacyFoldParked = "refused";
          const outcome = await this.deleteFolderByPath(this.toServerPathRaw(readsAt), swept.fence, door);
          if (outcome === "deleted" || outcome === "already") {
            this.newsRename = { acted: "merged", refused: null };
          } else {
            // Mail moved through the window, or the fence could not be read: Reads stays until a
            // cycle sees it empty and unchanged. The sweep itself already landed in News.
            this.newsRename = { acted: "none", refused: `delete_${outcome}` };
          }
        }
        list = await this.listBounded();
        this.learnPassiveFolders(list); // the tree moved — re-derive `newsPhysical` from it
      } catch (err) {
        // A declined write is about the writer, not the rename: it ends the call like a breach.
        if (err instanceof ImapBoundExceeded || err instanceof WriteDeclinedError) throw err;
        this.newsRename = { acted: "none", refused: String((err as Error).message ?? err) };
      }
    }
    /**
     * A prefixed server's own folders are ours, and used to be invisible: on a personal-namespace
     * server `toServerPath("ohmail/Reads")` is `ohmail.Reads` while the LIST row reads
     * `INBOX.ohmail.Reads`, so all five were re-CREATEd on every connect — swallowed as "already
     * exists", five round trips for ever. The lease's resolution answers EXISTENCE ONLY, never
     * the create path: creating at the prefixed path made the adapter write one name and read
     * another, landing organize moves on NONEXISTENT. The CREATE keeps the adapter's own
     * spelling; `connect()` reads the namespace delimiter first for the same reason.
     */
    const namespaces = personalNamespacesOf(this.client as unknown as MetaNamespaceSource);
    /* On DavMail only, `ohmail` before the first child CREATE where the LIST names it nowhere, once
       per call, asked at the door like the child. Why, and why DavMail alone: `createParentFirst`. */
    const parentAsked = { done: !greetsAsDavMail(this.client) };
    for (const canonical of OHMAIL_FOLDERS) {
      await this.createOwnFolder(canonical, list, namespaces, parentAsked, door);
    }
  }

  /**
   * Make one of ohmail's own folders again when a filing found it gone (another client deleted it,
   * or the provider pruned it empty): the attach's create for that one folder, nothing else — no
   * rename, sweep or delete. Anything outside {@link OHMAIL_FOLDERS} throws before any command.
   */
  async ensureOwnFolder(canonical: string, door: WriteDoor): Promise<"made" | "exists"> {
    if (!(OHMAIL_FOLDERS as readonly string[]).includes(canonical)) {
      throw new Error(`ensureOwnFolder: ${canonical} is not one of ohmail's own folders`);
    }
    this.organizerFolderAccess(canonical).check();
    const list = await this.listBounded();
    this.learnPassiveFolders(list);
    const namespaces = personalNamespacesOf(this.client as unknown as MetaNamespaceSource);
    return this.createOwnFolder(canonical, list, namespaces, { done: !greetsAsDavMail(this.client) }, door, true);
  }

  /** One folder of {@link ensureFolders}' create loop; `parentAsked` is shared across one call. */
  private async createOwnFolder(
    canonical: string, list: ListResponse[], namespaces: ReturnType<typeof personalNamespacesOf>,
    parentAsked: { done: boolean }, door: WriteDoor, duringFiling = false,
  ): Promise<"made" | "exists"> {
    this.organizerFolderAccess(canonical).check();
    const target = this.ownFolderToCreate(canonical, list, namespaces);
    let result: "made" | "exists" = "exists";
    if (target !== null) {
      const { path, parent } = target;
      try {
        if (!parentAsked.done && parent !== null) {
          parentAsked.done = true;
          if (!parent.listed) {
            this.admitWrite(door, "folder_create");
            try {
              await this.client.mailboxCreate(parent.bare);
            } catch (err) {
              if (!/already ?exists/i.test(String((err as Error).message))) throw err;
            }
          }
        }
        this.admitWrite(door, "folder_create");
        try {
          await this.client.mailboxCreate(path);
          result = "made";
        } catch (err) {
          if (!/already exists/i.test(String((err as Error).message))) throw err;
        }
      } catch (err) {
        // A filing reports a refused repair on that filing. A setup refusal limits organizing.
        if (!duringFiling && this.deferOrganizerFolder(canonical, err)) throw this.organizerFolderError(err);
        throw err;
      }
    }
    if (result === "made") {
      this.createdOwnFolders.add(canonical);
      this.absentOwnFolders.delete(canonical);
    }
    if (this.organizerFolderRetry.has(canonical)) {
      const lock = await this.destinationLock(this.toServerPath(canonical), canonical, true);
      lock.release();
    }
    return result;
  }

  /** Use our own CREATE path, while recognizing folders already under the personal namespace. */
  private ownFolderToCreate(
    canonical: string, list: ListResponse[], namespaces: ReturnType<typeof personalNamespacesOf>,
  ): { path: string; parent: NonNullable<ReturnType<typeof resolveOhmailFolder>["parent"]> | null } | null {
    // If the rename was refused, creating News beside Reads would split the pile.
    if (canonical === NEWS_FOLDER && this.newsPhysical !== NEWS_FOLDER) return null;
    const path = this.toServerPath(canonical);
    try {
      const { row, path: found, parent } = resolveOhmailFolder({ list, bare: path, namespaces, canonical });
      if (row !== null && this.isOwnFolderPath(found, path, namespaces)) return null;
      return { path, parent: parent ?? null };
    } catch (err) {
      if (!(err instanceof AmbiguousMetaFolderError)) throw err;
      // An ambiguous LIST can still allow a CREATE at our own path, or answer that it exists.
      return { path, parent: null };
    }
  }

  /**
   * The News rename as this connection saw it: where the pile physically lives, and what the
   * last `ensureFolders` did or refused (`refused` carries the server's own words). Read by the
   * rename cells and by anything that wants to surface a mailbox stuck on the legacy name.
   */
  newsFolderReport(): { physical: string; acted: "renamed" | "merged" | "none"; refused: string | null } {
    return { physical: this.newsPhysical, ...this.newsRename };
  }

  /**
   * May the legacy News repair run on this connection? `null` unless the last LIST put the pile at
   * `ohmail/News` and named no `ohmail/Reads` beside it (those letters fold first). `attach` counts
   * this connection's `ensureFolders`; an attach re-arms only the pass's per-connection memo, never
   * a mailbox recorded clean (mail 0182).
   */
  legacyNewsRepairGate(): { attach: number } | null {
    if (this.newsPhysical !== NEWS_FOLDER || this.newsAt === null || this.legacyNewsAt !== null) return null;
    return { attach: this.attaches };
  }

  /** The legacy folder the last LIST named beside the News pile, unless a fold there is parked. */
  legacyNewsBeside(): string | null {
    return this.legacyFoldParked !== null ? null : this.legacyNewsAt;
  }

  /**
   * Sweep a legacy `ohmail/Reads` beside News into News, on any organizer pass that LISTed it. Only
   * a sweep: a DELETE takes whatever lands in the folder meanwhile, so it stays with the attach
   * (`ensureFolders`). An empty sweep parks the fold until a LIST may name letters there; a refused
   * one until the next attach. Same door as {@link ensureFolders}; a breach or a declined write
   * ends the call.
   */
  async foldLegacyNews(door: WriteDoor): Promise<{ moved: number; acted: "merged" | "none"; refused: string | null }> {
    const readsAt = this.legacyNewsBeside();
    const newsAt = this.newsAt;
    if (readsAt === null || newsAt === null) return { moved: 0, acted: "none", refused: null };
    let refused: string | null = null;
    let moved = 0;
    try {
      const sweep = await this.moveAllByPath(this.toServerPathRaw(readsAt), this.toServerPathRaw(newsAt), door);
      if (sweep.refused) refused = "sweep_refused"; else moved = sweep.moved;
    } catch (err) {
      if (err instanceof ImapBoundExceeded || err instanceof WriteDeclinedError) throw err;
      refused = String((err as Error).message ?? err);
    }
    if (refused !== null) this.legacyFoldParked = "refused";
    else if (moved === 0) this.legacyFoldParked = "empty";
    return { moved, acted: moved > 0 ? "merged" : "none", refused };
  }

  /**
   * STATUS of the listed legacy folder by its own name, never through the pile resolver (which
   * answers for News). `null`, and no command, when no such folder is listed beside News.
   */
  async predecessorStatus(deadlineMs: number): Promise<{ folder: string; answer: FolderStatusAnswer } | null> {
    const at = this.legacyNewsAt;
    if (at === null) return null;
    return { folder: at, answer: await this.statusAt(this.toServerPathRaw(at), at, deadlineMs) };
  }

  // ---- FolderScanner (HEY migration folder-scan, §16) ----

  /** Canonical paths of every selectable folder on the server. */
  async listFolders(): Promise<string[]> {
    this.assertUsable();
    const list = await this.listBounded();
    return list
      .filter((f) => !(f.flags?.has("\\Noselect") ?? false))
      .map((f) => this.toCanonical(f.path));
  }

  /* ══ USER-COMMANDED FOLDER OPERATIONS (FOLDERS-SPEC.md stage 2) ═══════════════════════════
   *
   * The four verbs the worker's `folderOpsPass` executes. Every one is an explicit human press
   * recorded in `folder_ops` — ohmail never creates, renames or deletes a folder on its own
   * initiative (imap-types.ts carries the product rule). All four speak CANONICAL `/`-joined
   * paths; the delimiter translation happens here, which is also where a leaf that contains
   * the mailbox's REAL delimiter is refused — the one name rule only a live connection knows
   * (`folderNameError` in types.ts covers everything knowable without one).
   */

  /** The mailbox's real hierarchy delimiter — `folderOpsPass`'s `bad_name` check reads it. */
  hierarchyDelimiter(): string {
    return this.learnedDelimiter();
  }

  /**
   * The delimiter `connect()` learned, or a refusal: no server path is built from a value nobody
   * learned. The sidecar and the worker's connection-event handler read this class as a connection
   * that ended and re-dial; the worker's synchronous cycle catch has no arm for it and counts it as
   * a sync failure. Nothing in production reaches this before `connect()` resolves.
   */
  private learnedDelimiter(): string {
    if (this.delimiter === null) {
      throw new ImapConnectionClosedError(
        "connect() has not completed: the hierarchy delimiter is not learned, so no server path can be built",
      );
    }
    return this.delimiter;
  }

  /**
   * CREATE, answering the canonical path of the folder that now EXISTS — which is not always
   * the one asked for: a server with a personal-namespace prefix files a root-named CREATE
   * under INBOX (measured live: canonical "X" landed as "INBOX/X" and discovery adopted the
   * prefixed row while the commanded row went stale). The server's own answer is the truth
   * where it gives one; on "already exists" the LIST is asked — the exact name first, then
   * the INBOX-prefixed form. Idempotent either way: a folder that already exists is the
   * asked-for state, not a failure.
   */
  async createFolder(canonical: string, door: WriteDoor): Promise<string> {
    const path = this.toServerPath(canonical);
    this.admitWrite(door, "folder_create");
    try {
      const info = await this.client.mailboxCreate(path);
      const landed = (info as { path?: string } | undefined)?.path;
      if (typeof landed === "string" && landed.length > 0) return this.toCanonical(landed);
    } catch (err) {
      // `ensureFolders`' own idiom: "already exists" is success for a CREATE.
      if (!/already ?exists/i.test(String((err as Error).message))) throw err;
    }
    const list = await this.listBounded();
    const paths = new Set(list.map((f) => this.toCanonical(f.path)));
    if (paths.has(canonical)) return canonical;
    const prefixed = `INBOX/${canonical}`;
    if (paths.has(prefixed)) return prefixed;
    return canonical;
  }

  /**
   * RENAME, with the crash-recovery arm that makes the two-phase command (IMAP first, database
   * swap second) idempotent: when the source is GONE and the target EXISTS, the rename already
   * happened — a crash between the RENAME and the swap, or the user's own client got there
   * first; either way the asked-for tree is the tree, and the caller proceeds to the swap.
   * `"conflict"` (target exists AND source still exists) and `"gone"` (neither path exists) are
   * the two honest refusals — a RENAME issued in either state would move or manufacture
   * something the user did not name.
   */
  async renameFolder(
    from: string, to: string, door: WriteDoor,
  ): Promise<"renamed" | "already" | "conflict" | "gone"> {
    const list = await this.listBounded();
    const paths = new Set(list.map((f) => f.path));
    const src = this.toServerPath(from);
    const dst = this.toServerPath(to);
    const srcThere = paths.has(src);
    const dstThere = paths.has(dst);
    if (!srcThere && dstThere) return "already";
    if (!srcThere) return "gone";
    if (dstThere) return "conflict";
    this.admitWrite(door, "folder_rename");
    await this.client.mailboxRename(src, dst);
    return "renamed";
  }

  /**
   * WHAT THE FOLDER LOOKS LIKE RIGHT NOW — one EXAMINE, read from that command's own reply.
   * STATUS is not asked: RFC 3501 §6.3.10 forbids it for the CURRENTLY SELECTED mailbox, which is
   * what the sweep has just left selected, and a server may answer from state it already reported.
   * `client.mailbox` is a MEMORY — imapflow's lock fast path hands back an open mailbox with no new
   * SELECT — so a count read there can predate the arrival being looked for. EXAMINE and not SELECT,
   * because imapflow's DELETE closes a selected mailbox first and CLOSE on a read-write mailbox
   * EXPUNGES, and never-expunge is the product rule. Null is "no reading" and the caller fails
   * closed on it; the caller holds the mailbox lock.
   */
  private async folderFence(serverPath: string, preserveFailure = false): Promise<FolderSweepFence | null> {
    let mb: MailboxObject | undefined;
    try {
      mb = await this.bounded(
        this.client.mailboxOpen(serverPath, { readOnly: true }), serverPath,
      ) as MailboxObject | undefined;
    } catch (err) {
      if (preserveFailure || err instanceof ImapBoundExceeded) throw err;
      return null;
    }
    if (!mb || typeof mb.exists !== "number") return null;
    return {
      exists: mb.exists,
      modseq: typeof mb.highestModseq === "bigint" ? String(mb.highestModseq) : null,
    };
  }

  /**
   * DELETE — of a folder verified empty SINCE THE SWEEP, the last line of the never-expunge rule.
   * RFC 3501's DELETE takes a folder's messages with it and the mailbox is the master, so a message
   * another client files in while it is being emptied would go with it and nothing could restore it.
   * The emptiness is re-read in the narrowest window the protocol allows — one EXAMINE, under the
   * lock, the DELETE issued before the lock is released — and compared with `fence`, what {@link
   * moveAll} left. Anything but an unchanged, empty reading refuses: `"not_empty"`, `"changed"`
   * (mail passed through since the sweep), `"unverified"` (no fence, or the server would not
   * answer). The residual, stated: a delivery between the EXAMINE and the DELETE is still taken.
   */
  async deleteFolder(
    canonical: string, fence: FolderSweepFence | null, door: WriteDoor,
  ): Promise<FolderDeleteOutcome> {
    return this.deleteFolderByPath(this.toServerPath(canonical), fence, door);
  }

  /** {@link deleteFolder} on a SERVER path — the News merge's half, where resolving would re-point the source. */
  private async deleteFolderByPath(
    path: string, fence: FolderSweepFence | null, door: WriteDoor,
  ): Promise<FolderDeleteOutcome> {
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(path, { readOnly: true }));
    } catch (err) {
      return await this.confirmFolderGone(path, err) ? "already" : "unverified";
    }
    try {
      const now = await this.readSelectedSweepFence(path);
      if (now === "absent") return "already";
      if (now === null) return "unverified";
      if (fence === null) return "unverified";
      if (now.exists > 0) return "not_empty";
      // Empty NOW is not enough. The sweep left it empty and unchanged, or something happened in
      // between that this delete was never authorized for.
      if (fence.exists !== 0) return "changed";
      if (fence.modseq !== null && now.modseq !== null && fence.modseq !== now.modseq) return "changed";
      this.admitWrite(door, "folder_delete");
      await this.client.mailboxDelete(path);
      return "deleted";
    } finally {
      lock.release();
    }
  }

  // LIST may spell a selectable folder differently. Require an explicit refusal by name too.
  private async confirmFolderGone(path: string, err?: unknown): Promise<boolean> {
    if (err instanceof ImapBoundExceeded) throw err;
    if ((await this.listBounded()).some((f) => f.path === path)) return false;
    return saysMailboxNonexistent(err) || statesMailboxNonexistent(err) || await this.folderStatedGone(path);
  }

  private async readSelectedSweepFence(path: string): Promise<FolderSweepFence | "absent" | null> {
    let refusal: unknown;
    const reading = await this.folderFence(path, true).catch((err: unknown) => {
      refusal = err;
      return null;
    });
    return reading ?? (await this.confirmFolderGone(path, refusal) ? "absent" : null);
  }

  async readSweepFence(folder: string): Promise<FolderSweepFence | "absent" | null> {
    const path = this.toServerPath(folder);
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(path, { readOnly: true }));
    } catch (err) {
      return await this.confirmFolderGone(path, err) ? "absent" : null;
    }
    try {
      return await this.readSelectedSweepFence(path);
    } finally {
      lock.release();
    }
  }

  /**
   * Move EVERYTHING in one folder to another — the folder delete's sweep, at folder level rather
   * than per known message, because the mailbox may hold mail the mirror never ingested and every
   * one of them must reach Trash before the folder may go. One `MOVE 1:*` on the warm connection;
   * without MOVE, a UID COPY proved in the destination before the same UIDs are expunged. Returns
   * how many messages it moved; a missing source is 0 and a refused sweep is reported. It also
   * returns the FENCE: one EXAMINE inside the sweep's own lock, so what it reports is the folder as
   * the sweep left it, and {@link
   * deleteFolder} is authorized against that and nothing else.
   */
  async moveAll(folder: string, toFolder: string, door: WriteDoor): Promise<FolderSweepResult> {
    return this.moveAllByPath(this.toServerPath(folder), this.toServerPath(toFolder), door);
  }

  /**
   * {@link moveAll} on SERVER paths — the News merge's sweep, where resolving would collapse src and
   * dst. `refused`: the server would not take the sweep, so `moved` is 0 and the fence is what stayed.
   */
  private async moveAllByPath(src: string, dst: string, door: WriteDoor): Promise<FolderSweepResult & { refused: boolean }> {
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(src));
    } catch (err) {
      // A failed SELECT alone does not authorize cleanup of the mirror.
      return { moved: 0, fence: null, refused: !await this.confirmFolderGone(src, err) };
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      const count = mb && typeof mb.exists === "number" ? mb.exists : 0;
      // A folder the lock reports empty still gets its fence read: "empty" off the lock is a
      // memory (the fast path), and the DELETE may only follow a reading.
      let moved = 0;
      if (count > 0) {
        const caps = await this.capabilities();
        if (caps.move) {
          const next = mb && mb.uidNext;
          this.admitWrite(door, "folder_sweep");
          const res = await this.client.messageMove("1:*", dst);
          if (!res || typeof res !== "object") {
            const fence = await this.folderFence(src);
            // A delivery can replace a moved letter and leave the count unchanged.
            const after = this.client.mailbox;
            const unchanged = fence?.exists === count && mb && after && next && next === after.uidNext
              && sameEpoch(epochOf(mb.uidValidity), epochOf(after.uidValidity));
            return { moved: 0, fence, refused: true, uncertain: !unchanged };
          }
          moved = count;
        } else {
          // No MOVE: never imapflow's imitation, which EXPUNGEs `1:*` after a refused COPY. The UIDs
          // read here are copied, proved in `dst`, and only then expunged.
          const uids = await this.searchBounded({ all: true }, { uid: true }, src);
          if (!Array.isArray(uids)) return { moved: 0, fence: await this.folderFence(src), refused: true };
          if (uids.length > 0) {
            const before = caps.uidplus ? 0 : await this.messagesAt(dst);
            this.admitWrite(door, "folder_sweep");
            const copy = await this.client.messageCopy(uids, dst, { uid: true });
            const landed = copy && typeof copy === "object" && (caps.uidplus
              ? uids.every((u) => copy.uidMap?.has(u) === true)
              : before !== null && ((await this.messagesAt(dst)) ?? -1) - before >= uids.length);
            if (!landed) {
              const fence = await this.folderFence(src);
              return { moved: 0, fence, refused: true, uncertain: !!copy || !fence };
            }
            const gone = await this.removeCopied(src, uids, door, "folder_sweep", async () => {
              this.admitWrite(door, "folder_sweep");
              if (await this.client.messageDelete(uids, { uid: true }) !== true) return false;
              const left = await this.searchBounded({ all: true }, { uid: true }, src);
              const copied = new Set(uids);
              return Array.isArray(left) && !left.some((u) => copied.has(u));
            });
            if (!gone) {
              return { moved: 0, fence: await this.folderFence(src), refused: true, uncertain: true };
            }
            moved = uids.length;
          }
        }
      }
      return { moved, fence: await this.folderFence(src), refused: false };
    } finally {
      lock.release();
    }
  }

  /** Under the source lock. A plain EXPUNGE takes every deletion mark in the folder. */
  private async removeCopied(
    path: string, uids: number[], door: WriteDoor, write: "folder_sweep" | "expunge", expunge: () => Promise<boolean>,
  ): Promise<boolean> {
    const client = this.client;
    const caps = client.capabilities;
    // Match imapflow's UID EXPUNGE decision. DavMail has its own flag-only removal.
    const targeted = caps.has("UIDPLUS") || client.enabled?.has("IMAP4REV2")
      || (caps.has("IMAP4rev2") && !caps.has("IMAP4rev1"));
    const byUid = { uid: true };
    if (targeted || greetsAsDavMail(client)) return expunge();

    const source = client.mailbox;
    if (!source) return false;
    const ours = new Set(uids);
    const otherMarks = async () => {
      const found = await this.searchBounded({ deleted: true }, byUid, path).catch((err: unknown) => {
        if (err instanceof ImapBoundExceeded) throw err;
        return false;
      });
      if (!Array.isArray(found) || found.some((u) => !Number.isSafeInteger(u) || u <= 0)) return null;
      return found.filter((u) => !ours.has(u));
    };
    const marked = await otherMarks();
    if (marked === null) return false;
    if (!marked.length) return expunge();

    // Verify STORE even on OK. Restore on refusal too, since STORE can succeed in part.
    // Another client can still set a new mark between the final SEARCH and EXPUNGE.
    try {
      if (!await this.changeDeletionMarks(source, marked, false, door, write)) return false;
      if ((await otherMarks())?.length !== 0) return false;
      return await expunge();
    } finally {
      const restored = await this.changeDeletionMarks(source, marked, true, door, write).catch(() => false);
      if (!restored) {
        try { this.opts.log?.("imap_deletion_marks_restore_failed", {}); } catch { /* diagnostics are optional */ }
      }
    }
  }

  private async changeDeletionMarks(
    source: MailboxObject, uids: number[], add: boolean, door: WriteDoor, write: "folder_sweep" | "expunge",
  ): Promise<boolean> {
    if (this.client.mailbox !== source) return false;
    this.admitWrite(door, write);
    const result = add
      ? this.client.messageFlagsAdd(uids, ["\\Deleted"], { uid: true })
      : this.client.messageFlagsRemove(uids, ["\\Deleted"], { uid: true });
    return result.then((ok) => ok === true, () => false);
  }

  /** STATUS MESSAGES of a server path that is not the selected one; null when unanswered. */
  private async messagesAt(path: string): Promise<number | null> {
    try {
      const st = await this.bounded(this.client.status(path, { messages: true }), path);
      return typeof st?.messages === "number" ? st.messages : null;
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      return null;
    }
  }

  /**
   * Sample up to `limit` DISTINCT sender addresses from a folder (newest first).
   * Read-only: opens a mailbox lock, fetches envelopes for the tail UIDs, and
   * never moves or flags anything. Returns lowercased addresses.
   */
  async sampleSenders(folder: string, limit = 50): Promise<string[]> {
    const serverPath = this.toServerPath(folder);
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(serverPath));
    } catch (err) {
      // A CEILING BREACH IS NOT "THIS FOLDER IS NOT THERE". The arm below turns any SELECT
      // failure into an honest "no such folder / nothing to do" answer, which is right for a
      // missing or unselectable mailbox and WRONG for a deadline: it would report a server that
      // stopped answering as an empty result, which is the silent degrade this whole file exists
      // to replace with a refusal. See `imap-bounds.ts`.
      if (err instanceof ImapBoundExceeded) throw err;
      return [];   // folder not present / not selectable
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      if (!mb || mb.exists === 0) return [];
      const seen = new Set<string>();
      const out: string[] = [];
      // Newest `limit` messages by sequence number (envelope-only fetch is cheap).
      const start = Math.max(1, mb.exists - limit + 1);
      const range = `${start}:*`;
      // An OPEN-ENDED range whose exit condition is `limit` DISTINCT addresses — which a server
      // answering a million rows with one address, or none, never satisfies. Truncating a sample
      // is not a wrong answer; see {@link IMAP_SAMPLE_MAX_ROWS}.
      let examined = 0;
      const sampleDeadline = this.readDeadline();
      for await (const m of this.client.fetch(range, { envelope: true })) {
        sampleDeadline.check(folder);
        // Truncating a sample is still an honest answer — but the FETCH behind it keeps
        // running, so the connection cannot be handed on. See `retireConnection`.
        if (++examined > IMAP_SAMPLE_MAX_ROWS) {
          this.retireConnection(
            new ImapBoundExceeded("sample_rows", IMAP_SAMPLE_MAX_ROWS, examined, folder),
          );
          break;
        }
        const addr = m.envelope?.from?.[0]?.address?.trim().toLowerCase();
        if (!addr || seen.has(addr)) continue;
        seen.add(addr);
        out.push(addr);
        if (out.length >= limit) break;
      }
      return out;
    } finally {
      lock.release();
    }
  }

  /**
   * ONE STATUS (MESSAGES UIDVALIDITY UIDNEXT) for one canonical folder — the mailbox self-check's
   * only read. No SELECT, no FETCH, no write. The clock is the caller's `deadlineMs` or the read
   * ceiling, whichever is sooner; a miss retires the connection (the STATUS may still be filling
   * it) and throws the breach, so every later ask here answers `dropped` at once, never queued.
   */
  async folderStatus(canonical: string, deadlineMs: number): Promise<FolderStatusAnswer> {
    return this.statusAt(this.toServerPath(canonical), canonical, deadlineMs);
  }

  /** {@link folderStatus} on a SERVER path; `canonical` names the folder in a breach. */
  private async statusAt(serverPath: string, canonical: string, deadlineMs: number): Promise<FolderStatusAnswer> {
    const usable = (): boolean => (this.client as unknown as { usable?: unknown }).usable === true;
    if (this.retiredBecause !== null || !usable()) return { k: "dropped" };
    const clock = ImapDeadline.soonest(
      ImapDeadline.in(Math.max(1, deadlineMs), "read_deadline", () => this.now()), this.readDeadline(),
    );
    let st: Partial<StatusObject> | false | undefined;
    try {
      st = await clock.race(
        this.client.status(serverPath, { messages: true, uidValidity: true, uidNext: true }),
        canonical, (because) => this.retireConnection(because),
      ) as Partial<StatusObject> | false | undefined;
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      if ((err as { code?: unknown } | null)?.code === "NotFound") return { k: "absent" };
      return usable() ? { k: "refused" } : { k: "dropped" };
    }
    // imapflow answers `false` for a refused command AND for a socket that died under it.
    if (!st) return usable() ? { k: "refused" } : { k: "dropped" };
    const gen = st.uidValidity;
    if (typeof st.messages !== "number" || !Number.isFinite(st.messages) || st.messages < 0
      || (typeof gen !== "bigint" && typeof gen !== "number")) return { k: "short" };
    const next = typeof st.uidNext === "number" && Number.isFinite(st.uidNext) ? st.uidNext : null;
    return { k: "status", messages: st.messages, uidValidity: String(gen), uidNext: next };
  }

  /**
   * One bounded header page of a named folder, newest first — the Junk window's list read
   * (FOLDERS-SPEC.md §16.2; {@link fetchByUid} is the body-on-open half). Read-only by
   * construction: one mailbox lock, one UID SEARCH, one envelope/flags FETCH — and it writes
   * nothing anywhere: Junk never enters `messages` or any mirror, and this returns plain header
   * facts, not `Change`s, so a caller cannot ingest the answer even by mistake. The page is
   * `limit` (capped at {@link FOLDER_PAGE_MAX}) newest UIDs, optionally below `beforeUid` (per
   * uidValidity, carried in the answer). `null` for a folder the server refuses to open —
   * distinct from an empty folder, which answers a real page of zero items.
   */
  async listFolderPage(
    folder: string,
    opts: { limit?: number; beforeSeq?: number; expectUidValidity?: string } = {},
  ): Promise<FolderPage | null> {
    const limit = Math.max(1, Math.min(opts.limit ?? FOLDER_PAGE_MAX, FOLDER_PAGE_MAX));
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder)));
    } catch (err) {
      // Only a live connection's refusal of the SELECT means "no such window" (missing folder,
      // `\Noselect`). A transport failure propagates, so the caller can tell "this mailbox has no
      // Junk folder" from "the mailbox could not be read just now" (the §16.2 rule). A ceiling
      // breach is not "no such window" either: the rule below would render a deadline or a
      // retired connection as "you have no Junk folder", and the `usable` check does not cover it
      // — a throwing retirement deliberately leaves the socket for the caller to close, so the
      // client still reports itself usable.
      if (err instanceof ImapBoundExceeded) throw err;
      if (!(this.client as unknown as { usable?: boolean }).usable) throw err;
      return null;
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      const uidValidity = mb && mb.uidValidity != null ? String(mb.uidValidity) : "0";
      const total = mb ? mb.exists : 0;
      if (!mb || total === 0) return { uidValidity, total: 0, items: [], nextBeforeSeq: null };

      /**
       * A sequence window, and no SEARCH — the whole read is bounded by `limit`, not merely the
       * response (the first version sorted every UID in the folder: "one bounded page" true of
       * the answer, false of the work). Seqs are 1..exists with no holes, so the newest `limit`
       * messages are exactly `exists-limit+1 : exists`. The cursor is therefore a SEQ, meaningful
       * only within one epoch; unless `expectUidValidity` and this page name the SAME epoch it is
       * DISCARDED and the top page served, because paging a renumbered folder skips everything
       * above the stale watermark. An unnamed epoch reads `"0"` here, and a cursor carrying that
       * `"0"` back compared EQUAL to it — the case the check exists for was the case it sat out.
       */
      const paged =
        opts.expectUidValidity !== undefined
          && !sameEpoch(epochOf(opts.expectUidValidity), epochOf(uidValidity))
          ? undefined
          : opts.beforeSeq;
      const end = Math.min(paged !== undefined ? paged - 1 : total, total);
      if (end < 1) return { uidValidity, total, items: [], nextBeforeSeq: null };
      const start = Math.max(1, end - limit + 1);

      const rows: FolderPageItem[] = [];
      // The range names at most `limit` messages, so an answer longer than that is the SERVER
      // over-answering a bounded page. Rows past it are declined rather than retained — the page
      // is `limit` items by contract either way, so nothing honest is lost.
      const pageDeadline = this.readDeadline();
      let examined = 0;
      for await (const m of this.client.fetch(
        `${start}:${end}`, { uid: true, envelope: true, flags: true, internalDate: true },
      )) {
        pageDeadline.check(folder);
        // Reached only when the server answers a bounded range with MORE rows than it names;
        // the FETCH is still running, so the connection is retired rather than reused.
        if (examined >= limit) {
          this.retireConnection(
            new ImapBoundExceeded("page_rows", limit, examined + 1, folder),
          );
          break;
        }
        examined++;
        // Counted above; another session's flag change carries no envelope and is no item.
        if (!askedRow(m, ANY_UID, "envelope")) continue;
        const from = m.envelope?.from?.[0];
        const date = mailDate(m.envelope?.date) ?? mailDate(m.internalDate);
        rows.push({
          uid: m.uid,
          seq: m.seq,
          subject: ingestSubject(m.envelope?.subject),
          from: { name: ingestDisplayName(from?.name), address: from?.address?.trim().toLowerCase() ?? "" },
          date: date?.toISOString() ?? null,
          messageIdHeader: m.envelope?.messageId ?? null,
          seen: hasSeenFlag(m.flags),
        });
      }
      // Newest first — by sequence, which IS the folder's arrival order.
      rows.sort((a, b) => b.seq - a.seq);
      return { uidValidity, total, items: rows, nextBeforeSeq: start > 1 ? start : null };
    } finally {
      lock.release();
    }
  }

  /**
   * One bounded SEARCH of a named folder — the Junk window's search-append (FOLDERS-SPEC.md
   * §16.2). Read-only exactly as {@link listFolderPage}: one mailbox lock, one `UID SEARCH` (`OR
   * FROM SUBJECT`, the server's own scan, one round trip), one envelope/flags FETCH of at most
   * `limit` of the NEWEST matching UIDs — never a fetch proportional to the match count;
   * `truncated` says when the cap bit. Header facts only, no `Change`. `null` for a folder the
   * server refuses to SELECT; a transport failure propagates so the caller can say "could not be
   * searched" rather than "no folder".
   */
  async searchFolderPage(
    folder: string,
    query: string,
    opts: { limit?: number; before?: UidRef } = {},
  ): Promise<FolderSearchPage | null> {
    const limit = Math.max(1, Math.min(opts.limit ?? FOLDER_PAGE_MAX, FOLDER_PAGE_MAX));
    const term = query.trim();
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder)));
    } catch (err) {
      // A CEILING BREACH IS NOT "THIS MAILBOX HAS NO SUCH WINDOW", and this arm would have said
      // so. The rule below turns a SELECT refusal into the honest `null` degrade — right for a
      // missing or `\Noselect` folder, and wrong for a deadline or a retired connection, which
      // would be rendered to the person as "you have no Junk folder". It is also not covered by
      // the `usable` check: a throwing retirement deliberately leaves the socket for the caller
      // to close, so the client still reports itself usable.
      if (err instanceof ImapBoundExceeded) throw err;
      if (!(this.client as unknown as { usable?: boolean }).usable) throw err;
      return null;
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      const uidValidity = mb && mb.uidValidity != null ? String(mb.uidValidity) : "0";
      if (!mb || mb.exists === 0 || term.length === 0) return { uidValidity, items: [], truncated: false };
      const epoch = epochOf(uidValidity);
      const before = opts.before !== undefined && sameEpoch(opts.before.epoch, epoch)
        ? Math.min(opts.before.uid, 2 ** 32) : undefined;
      if (before === 1) return { uidValidity, items: [], truncated: false };

      // BOUNDED BEFORE THE SORT, and the sort one line below is why this matters. The docblock
      // above this method promised "never a fetch proportional to the match count" — true of the
      // FETCH, and false of `[...found].sort()`, which copied and sorted the server's entire
      // match set to take 50 of it. A common word over a decade of junk is a six-figure array
      // that a caller asking for one page has no idea it paid for. See {@link IMAP_SEARCH_MAX_UIDS}.
      const found = await this.searchBounded(
        { or: [{ from: term }, { subject: term }], ...(before === undefined ? {} : { uid: `1:${before - 1}` }) },
        { uid: true }, folder,
      );
      // imapflow does NOT reject a refused SEARCH — it answers `false` (its declared return is
      // `number[] | false`). Reading that as "no matches" would make a failed provider search
      // an honest-looking empty answer; it is a failure, and the caller states it as one.
      if (!Array.isArray(found)) throw new Error("the server refused the SEARCH");
      const uids = found.filter((uid) => before === undefined || uid < before).sort((a, b) => b - a);
      if (uids.length === 0) return { uidValidity, items: [], truncated: false };
      const wanted = uids.slice(0, limit);

      const rows: FolderPageItem[] = [];
      // `wanted` names at most `limit` UIDs; a longer answer is the server over-answering. Same
      // rule as {@link listFolderPage}.
      const pageDeadline = this.readDeadline();
      const asked = new Set(wanted);
      let examined = 0;
      for await (const m of this.client.fetch(
        wanted, { uid: true, envelope: true, flags: true, internalDate: true }, { uid: true },
      )) {
        pageDeadline.check(folder);
        // Reached only when the server answers a bounded range with MORE rows than it names;
        // the FETCH is still running, so the connection is retired rather than reused.
        if (examined >= limit) {
          this.retireConnection(
            new ImapBoundExceeded("page_rows", limit, examined + 1, folder),
          );
          break;
        }
        examined++;
        // Counted above; a flag change, or a row for a UID the search did not find, is no item.
        if (!askedRow(m, asked, "envelope")) continue;
        const from = m.envelope?.from?.[0];
        const date = mailDate(m.envelope?.date) ?? mailDate(m.internalDate);
        rows.push({
          uid: m.uid,
          seq: m.seq,
          subject: ingestSubject(m.envelope?.subject),
          from: { name: ingestDisplayName(from?.name), address: from?.address?.trim().toLowerCase() ?? "" },
          date: date?.toISOString() ?? null,
          messageIdHeader: m.envelope?.messageId ?? null,
          seen: hasSeenFlag(m.flags),
        });
      }
      rows.sort((a, b) => b.seq - a.seq);
      const truncated = uids.length > wanted.length;
      return {
        uidValidity, items: rows, truncated,
        ...(truncated ? { next: { epoch, uid: wanted.at(-1)! } } : {}),
      };
    } finally {
      lock.release();
    }
  }

  /** See {@link MailboxAdapter.folderKeys}: the LIST's STATUS when it carries one, else one STATUS. */
  async folderKeys(folder: string, opts?: { fresh?: boolean }): Promise<FolderKeysAnswer> {
    const listed = !opts?.fresh && this.passiveStatusPass === this.passiveCycle
      ? this.passiveStatus.get(folder) : undefined;
    if (listed && epochOf(listed.uidValidity).known
      && typeof listed.uidNext === "number" && typeof listed.messages === "number") {
      return { k: "keys", keys: { uidValidity: String(listed.uidValidity), uidNext: listed.uidNext, messages: listed.messages } };
    }
    const st = await this.statusAt(this.toServerPath(folder), folder, IMAP_READ_DEADLINE_MS);
    if (st.k === "absent") return { k: "absent" };
    if (st.k !== "status" || st.uidNext === null || !epochOf(st.uidValidity).known) return { k: "unanswered" };
    return { k: "keys", keys: { uidValidity: st.uidValidity, uidNext: st.uidNext, messages: st.messages } };
  }

  private static readonly HELD_CHUNK_RUNS = 100;
  private static readonly HELD_CHUNK_UIDS = 500;

  /** See {@link MailboxAdapter.uidsHeld}. One lock, `UID SEARCH UID <set>` per chunk, nothing else. */
  async uidsHeld(folder: string, uidValidity: string, uids: readonly number[]): Promise<UidsHeldAnswer> {
    const path = this.toServerPath(folder);
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(path));
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      if (!(this.client as unknown as { usable?: boolean }).usable) return { k: "unanswered" };
      return (err as { serverResponseCode?: unknown } | null)?.serverResponseCode === "NONEXISTENT"
        ? { k: "absent" } : { k: "unanswered" };
    }
    try {
      const selected = (): MailboxObject | false => {
        const mb = this.client.mailbox as MailboxObject | false;
        return mb && mb.path === path ? mb : false;
      };
      const mb = selected();
      if (!mb) return { k: "unanswered" };
      const live = String(mb.uidValidity);
      const verdict = epochVerdict(epochOf(uidValidity), epochOf(mb.uidValidity));
      if (verdict === "stale") return { k: "renumbered", uidValidity: live };
      if (verdict !== "usable") return { k: "unanswered" };
      const present = new Set<number>();
      const asked = [...new Set(uids)].sort((a, b) => a - b);
      const clock = this.readDeadline();
      for (const chunk of uidSetChunks(asked, ImapAdapter.HELD_CHUNK_RUNS, ImapAdapter.HELD_CHUNK_UIDS)) {
        const found = await this.searchBounded({ uid: chunk.set }, { uid: true }, folder, clock);
        if (!Array.isArray(found)) return { k: "unanswered" };
        const inChunk = new Set(chunk.uids);
        for (const u of found) if (inChunk.has(u)) present.add(u);
      }
      // Read under the selection it was asked under, or it proves nothing.
      const after = selected();
      if (!after || !sameEpoch(epochOf(after.uidValidity), epochOf(uidValidity))) return { k: "unanswered" };
      return { k: "held", uidValidity: live, present };
    } finally {
      lock.release();
    }
  }

  private static readonly BY_MESSAGE_ID_CHUNK = 50;

  /**
   * See {@link MailboxAdapter.messageIdsGone}. One lock; per group of ids one bounded `UID SEARCH`,
   * then the hits' envelopes to tell which of the group's ids they carry.
   */
  async messageIdsGone(folder: string, uidValidity: string, messageIds: readonly string[]): Promise<MessageIdsGoneAnswer> {
    const path = this.toServerPath(folder);
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(path));
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      if (!(this.client as unknown as { usable?: boolean }).usable) return { k: "unanswered" };
      return (err as { serverResponseCode?: unknown } | null)?.serverResponseCode === "NONEXISTENT"
        ? { k: "absent" } : { k: "unanswered" };
    }
    try {
      const selected = (): MailboxObject | false => {
        const mb = this.client.mailbox as MailboxObject | false;
        return mb && mb.path === path ? mb : false;
      };
      const mb = selected();
      if (!mb) return { k: "unanswered" };
      const live = String(mb.uidValidity);
      const verdict = epochVerdict(epochOf(uidValidity), epochOf(mb.uidValidity));
      if (verdict === "stale") return { k: "renumbered", uidValidity: live };
      if (verdict !== "usable") return { k: "unanswered" };
      // The asked spellings of each id; an id with a space, a bracket or outside printable ASCII is not asked.
      const spellings = new Map<string, string[]>();
      for (const asked of messageIds) {
        const id = normalizeMessageId(asked);
        if (id === null || !/^[\x21-\x7e]+$/.test(id) || /[<>]/.test(id) || !isStorableMessageId(id)) continue;
        spellings.set(id, [...(spellings.get(id) ?? []), asked]);
      }
      const ids = [...spellings.keys()];
      const gone = new Set<string>();
      const clock = this.readDeadline();
      for (let i = 0; i < ids.length; i += ImapAdapter.BY_MESSAGE_ID_CHUNK) {
        const chunk = ids.slice(i, i + ImapAdapter.BY_MESSAGE_ID_CHUNK);
        const found = await this.searchBounded(
          chunk.length === 1
            ? { header: { "message-id": chunk[0]! } }
            : { or: chunk.map((id) => ({ header: { "message-id": id } })) },
          { uid: true }, folder, clock,
        );
        if (!Array.isArray(found)) return { k: "unanswered" };
        const hits = new Set(found);
        // Past two hits a Message-ID the envelopes are not read, and the group gets no verdict.
        if (hits.size > 2 * chunk.length) continue;
        const carried: string[] = [];
        if (hits.size > 0) {
          const read = new Set<number>();
          const rows = await this.client.fetchAll([...hits].join(","), { uid: true, envelope: true }, { uid: true });
          for (const r of rows) {
            if (!askedRow(r, hits, "envelope")) continue;
            read.add(r.uid);
            carried.push((r.envelope?.messageId ?? "").toLowerCase());
          }
          // A hit whose envelope did not arrive, or names no Message-ID, could carry any of the ids.
          if (read.size !== hits.size) return { k: "unanswered" };
          if (carried.includes("")) continue;
        }
        for (const id of chunk) {
          const low = id.toLowerCase();
          if (!carried.some((m) => m.includes(low))) for (const asked of spellings.get(id)!) gone.add(asked);
        }
      }
      const after = selected();
      if (!after || !sameEpoch(epochOf(after.uidValidity), epochOf(uidValidity))) return { k: "unanswered" };
      return { k: "read", uidValidity: live, gone };
    } finally {
      lock.release();
    }
  }

  /**
   * See {@link MailboxAdapter.findLetters}. One lock; per group of ids one bounded `UID SEARCH`, the
   * hits' envelopes, then each candidate's bytes. The sender chooses a Message-ID, so a hit binds
   * nothing until its own bytes give the stored key.
   */
  async findLetters(folder: string, asks: readonly LetterAsk[]): Promise<FindLettersAnswer> {
    const path = this.toServerPath(folder);
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(path));
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      if (!(this.client as unknown as { usable?: boolean }).usable) return { k: "unanswered" };
      return (err as { serverResponseCode?: unknown } | null)?.serverResponseCode === "NONEXISTENT"
        ? { k: "absent" } : { k: "unanswered" };
    }
    try {
      const selected = (): MailboxObject | false => {
        const mb = this.client.mailbox as MailboxObject | false;
        return mb && mb.path === path ? mb : false;
      };
      const mb = selected();
      if (!mb) return { k: "unanswered" };
      const epoch = epochOf(mb.uidValidity);
      if (!epoch.known) return { k: "unanswered" };
      const undecided: LetterVerdict = { k: "undecided" };
      const verdicts = new Map<string, LetterVerdict>();
      // The asks under each id; a letter with no id it can search for cannot be found by one.
      const byId = new Map<string, LetterAsk[]>();
      for (const a of asks) {
        const id = a.messageIdHeader === null ? null : normalizeMessageId(a.messageIdHeader);
        if (id === null || !/^[\x21-\x7e]+$/.test(id) || /[<>]/.test(id) || !isStorableMessageId(id)) {
          verdicts.set(a.key, undecided);
          continue;
        }
        byId.set(id, [...(byId.get(id) ?? []), a]);
      }
      const ids = [...byId.keys()];
      const clock = this.readDeadline();
      const decide = (id: string, v: LetterVerdict): void => { for (const a of byId.get(id)!) verdicts.set(a.key, v); };
      for (let i = 0; i < ids.length; i += ImapAdapter.BY_MESSAGE_ID_CHUNK) {
        const chunk = ids.slice(i, i + ImapAdapter.BY_MESSAGE_ID_CHUNK);
        const found = await this.searchBounded(
          chunk.length === 1
            ? { header: { "message-id": chunk[0]! } }
            : { or: chunk.map((id) => ({ header: { "message-id": id } })) },
          { uid: true }, folder, clock,
        );
        if (!Array.isArray(found)) return { k: "unanswered" };
        const hits = new Set(found);
        if (hits.size > 2 * chunk.length) { for (const id of chunk) decide(id, undecided); continue; }
        const carried = new Map<number, string>();
        if (hits.size > 0) {
          const rows = await this.client.fetchAll([...hits].join(","), { uid: true, envelope: true }, { uid: true });
          for (const r of rows) {
            if (askedRow(r, hits, "envelope")) carried.set(r.uid, (r.envelope?.messageId ?? "").toLowerCase());
          }
          if (carried.size !== hits.size) return { k: "unanswered" };
        }
        // A hit naming no Message-ID could be any letter of the group.
        if ([...carried.values()].includes("")) { for (const id of chunk) decide(id, undecided); continue; }
        const proofs = new Map<number, LetterProof | null>();
        for (const id of chunk) {
          const low = id.toLowerCase();
          const candidates = [...carried].filter(([, carries]) => carries.includes(low)).map(([uid]) => uid);
          if (candidates.length === 0) { decide(id, { k: "absent" }); continue; }
          if (candidates.length > IMAP_CANDIDATE_BODY_PROBES_MAX) { decide(id, undecided); continue; }
          for (const uid of candidates) if (!proofs.has(uid)) proofs.set(uid, await this.letterProof(uid, folder));
          for (const a of byId.get(id)!) {
            const proven = candidates.filter((uid) => provesLetter(proofs.get(uid) ?? null, a));
            verdicts.set(a.key, proven.length === 1
              ? { k: "found", locator: { folder: canonicalDestination(folder), ref: makeRef(epoch.value, proven[0]!) } }
              : undecided);
          }
        }
      }
      // One copy is one letter: a copy proven for two of them proves neither.
      const byCopy = new Map<string, string[]>();
      for (const [key, v] of verdicts) if (v.k === "found") byCopy.set(v.locator.ref, [...(byCopy.get(v.locator.ref) ?? []), key]);
      for (const keys of byCopy.values()) if (keys.length > 1) for (const key of keys) verdicts.set(key, undecided);
      const after = selected();
      if (!after || !sameEpoch(epochOf(after.uidValidity), epoch)) return { k: "unanswered" };
      return { k: "read", uidValidity: epoch.value, verdicts };
    } finally {
      lock.release();
    }
  }

  /**
   * One candidate's identity keys from its own bytes, under the message ceiling as `destinationLook`
   * reads them; `null` for a body over the ceiling, short or unparseable: it proves nothing.
   */
  private async letterProof(uid: number, folder: string): Promise<LetterProof | null> {
    const probe = await this.bounded(this.client.download(
      String(uid), undefined, { uid: true, maxBytes: MAX_RAW_MESSAGE_BYTES + 1 },
    ), folder);
    if (!probe || !probe.content) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    let over = false;
    for await (const chunk of probe.content) {
      const buf = chunk as Buffer;
      total += buf.length;
      if (total > MAX_RAW_MESSAGE_BYTES) { over = true; break; }
      chunks.push(buf);
    }
    const declared = probe.meta?.expectedSize;
    if (over || (typeof declared === "number" && (declared > MAX_RAW_MESSAGE_BYTES || total < declared))) return null;
    try {
      const n = await normalizeMime(Buffer.concat(chunks));
      const shape = await this.bounded(this.client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true }));
      const structure = structureOf(shape === false ? undefined : shape?.bodyStructure);
      return {
        n,
        fp: fingerprintDedupKey(messageFingerprint(n)),
        fp2: structure === undefined ? null : (() => {
          const fp = fingerprintV2ForSource(Buffer.concat(chunks), structure);
          return fp === null ? null : `fp2:${fp}`;
        })(),
        runtime: runtimeDedupKey(n), legacy: legacyDedupKey(n.canonical),
      };
    } catch {
      return null;
    }
  }

  /**
   * DISTINCT recipient addresses from the newest `limit` Sent messages. See
   * {@link MailboxAdapter.scanSentRecipients} for WHY; the notes here are about the mechanics.
   *
   * Envelope-only, under one mailbox lock, and it writes nothing — not even the folder it reads.
   * `limit` bounds BOTH the messages scanned and the addresses returned, so a single mail with
   * a 4 000-address To: header cannot turn a bounded scan into an unbounded result.
   */
  async scanSentRecipients(limit = DEFAULT_SENT_SCAN_MESSAGES): Promise<string[]> {
    const folder = await this.findSentForScan();
    if (!folder) return [];
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder)));
    } catch (err) {
      // A CEILING BREACH IS NOT "THIS FOLDER IS NOT THERE". The arm below turns any SELECT
      // failure into an honest "no such folder / nothing to do" answer, which is right for a
      // missing or unselectable mailbox and WRONG for a deadline: it would report a server that
      // stopped answering as an empty result, which is the silent degrade this whole file exists
      // to replace with a refusal. See `imap-bounds.ts`.
      if (err instanceof ImapBoundExceeded) throw err;
      return [];   // not present / not selectable — the kickstart simply has no material
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      if (!mb || mb.exists === 0) return [];
      const seen = new Set<string>();
      const out: string[] = [];
      const start = Math.max(1, mb.exists - limit + 1);
      // The same open-ended range and the same non-terminating exit condition as
      // {@link sampleSenders} — see {@link IMAP_SAMPLE_MAX_ROWS}.
      let examined = 0;
      const scanDeadline = this.readDeadline();
      outer:
      for await (const m of this.client.fetch(`${start}:*`, { envelope: true })) {
        scanDeadline.check(folder);
        if (++examined > IMAP_SAMPLE_MAX_ROWS) {
          this.retireConnection(
            new ImapBoundExceeded("sample_rows", IMAP_SAMPLE_MAX_ROWS, examined, folder),
          );
          break outer;
        }
        // TRUNCATED PER LIST, not after the spread. The docblock above says `limit` "bounds BOTH
        // the messages scanned and the addresses returned, so a single mail with a 4 000-address
        // To: header cannot turn a bounded scan into an unbounded result" — true of the RESULT,
        // and false of this line, which materialised all 4 000 before the loop looked at one.
        // See {@link IMAP_ENVELOPE_ADDRESSES_MAX}: a sample's inputs may be trimmed.
        const rcpts = [
          ...boundEnvelopeAddresses(m.envelope?.to ?? []),
          ...boundEnvelopeAddresses(m.envelope?.cc ?? []),
          ...boundEnvelopeAddresses(m.envelope?.bcc ?? []),
        ];
        for (const r of rcpts) {
          const addr = r.address?.trim().toLowerCase();
          if (!addr || !addr.includes("@") || seen.has(addr)) continue;
          seen.add(addr);
          out.push(addr);
          if (out.length >= limit) break outer;
        }
      }
      return out;
    } finally {
      lock.release();
    }
  }

  /**
   * {@link MailboxAdapter.recentSentHeads}: pages of the sequence from its end, each read whole, for a
   * FETCH nobody reads to its end leaves the connection busy. So the clock is kept by the pages' length:
   * the first is short, and each next one asks for no more than half the time left has room for.
   */
  async recentSentHeads(limit: number, forMs: number): Promise<SentHead[]> {
    const folder = await this.findSentForScan();
    if (!folder) return [];
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder)), folder);
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      return [];   // not present / not selectable
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      const out: SentHead[] = [];
      const started = this.now();
      const most = Math.min(limit, IMAP_SAMPLE_MAX_ROWS);
      let bytes = 0;
      let size = SENT_HEADS_FIRST_PAGE;
      for (let last = mb ? mb.exists : 0; last > 0 && out.length < most && size > 0 && bytes < SENT_HEADS_MAX_BYTES;) {
        const first = Math.max(1, last - Math.min(size, most - out.length) + 1);
        const page: SentHead[] = [];
        const deadline = this.readDeadline();
        const pageStarted = this.now();
        let examined = 0;
        for await (const m of this.client.fetch(`${first}:${last}`, { headers: [...SENT_HEAD_FIELDS], bodyStructure: true })) {
          deadline.check(folder);
          // A server answering far more rows than asked ends the connection.
          if (++examined > IMAP_SAMPLE_MAX_ROWS) {
            this.retireConnection(new ImapBoundExceeded("sample_rows", IMAP_SAMPLE_MAX_ROWS, examined, folder));
            return out;
          }
          const parts = partTypesOf(structureOf(m.bodyStructure));
          // A letter whose parts the server does not state may be an automatic answer: it teaches nobody here.
          if (!m.headers || parts === null || m.headers.length > SENT_HEAD_MAX_BYTES || page.length > last - first) continue;
          bytes += m.headers.length;
          page.push({ lines: m.headers, parts });
        }
        out.push(...page.reverse());
        const now = this.now();
        const perLetter = Math.max(0.01, (now - pageStarted) / (last - first + 1));
        size = Math.min(SENT_HEADS_PAGE, Math.floor((started + forMs - now) / 2 / perLetter));
        last = first - 1;
      }
      return out;
    } finally {
      lock.release();
    }
  }

  // ---- helpers ----
  /**
   * The mailbox's Sent folder, canonical, by OUR precedence (`folder-roles.ts`): the server's
   * `\Sent` flag, then the folder stored at the last attach, then a name, tied as 0.25.8 tied it. Never
   * imapflow's `specialUse`: off SPECIAL-USE that is a guess from a table that changes with the
   * dependency, and 1.7.8 moved Sent between `Sent` and `Gesendet` by alphabet. A miss is not
   * "this mailbox has no Sent folder"; see {@link resolveSentFolder}.
   */
  private findSent(list: ListResponse[]): string | null {
    return this.roleOf("sent", list).path;
  }

  /** {@link decideFolderRole} over a LIST, with the stored folder this config carries. */
  private roleOf(role: FolderRole, list: ListResponse[]) {
    const folders: RoleFolder[] = list.map((f) => ({ path: this.toCanonical(f.path), flags: f.flags }));
    const stored = role === "drafts" ? null : this.config.storedFolders?.[role];
    return decideFolderRole(role, folders, stored, this.roleContext());
  }

  /**
   * What this session lets the role decision read: the server's role attributes only when it
   * advertises SPECIAL-USE, XLIST or IMAP4rev2 (imapflow 1.5.0's test), and the personal
   * NAMESPACE prefixes as places a name may be read, beside the fixed `INBOX`/`[Gmail]` ones.
   */
  private roleContext(): RoleContext {
    const caps = this.client?.capabilities;
    const has = (c: string): boolean => caps?.has?.(c) ?? false;
    const enabled = (this.client as unknown as { enabled?: { has?(c: string): boolean } } | undefined)?.enabled;
    const rev2 = (enabled?.has?.("IMAP4REV2") ?? false) || (has("IMAP4rev2") && !has("IMAP4rev1"));
    const parents = personalNamespacesOf(this.client as unknown as MetaNamespaceSource)
      .flatMap((n) => {
        const d = n.delimiter ?? "";
        const raw = d && n.prefix?.endsWith(d) ? n.prefix.slice(0, -d.length) : (n.prefix ?? "");
        return raw ? [d && d !== "/" ? raw.split(d).join("/") : raw] : [];
      });
    return { serverFlags: has("SPECIAL-USE") || has("XLIST") || rev2, guessParents: parents };
  }

  /**
   * Learn the customer's own folders from a LIST response — see {@link
   * ImapAdapter.passiveFolders}. Called from `connect()`, `ensureFolders()` and `foldersToScan`;
   * writes three fields, issues no command. The Sent path it excludes against is `this.sentFolder
   * ?? this.scanSentFolder` — the one the scan will use; getting it wrong reads Sent twice per cycle and hands every message the
   * customer wrote to the Screener. On `connect()` a negative Sent answer is not yet known, so
   * this can admit Sent for one pass — `foldersToScan` re-filters every call and is the
   * authority.
   */
  private learnPassiveFolders(list: ListResponse[]): void {
    this.passiveListedAt = this.folderSkip?.now() ?? 0;
    // First, before any path below is turned back into the server's: which listed names hold `/`.
    const delimiter = this.learnedDelimiter();
    const literal = new Map<string, string>();
    if (delimiter !== "/") {
      const listed = new Set(list.map((e) => e.path));
      for (const { path } of list) {
        if (!path.includes("/") || path.toUpperCase() === "INBOX") continue;
        const canonical = this.toCanonical(path);
        // Never a name in ohmail's own tree: those are ours to address, whatever else is listed.
        if (inOhmailNamespace(canonical)) continue;
        if (!listed.has(path.split("/").join(delimiter))) literal.set(canonical, path);
      }
    }
    this.literalPaths = literal;
    // Every LIST re-answers where the News pile lives (prefix stripped: a personal-namespace
    // server files ours under INBOX, and the pile question is the same subtree either way).
    this.newsPhysical = pileFolder(NEWS_FOLDER, list.map((e) => {
      const c = this.toCanonical(e.path);
      return c.startsWith("INBOX/") ? c.slice("INBOX/".length) : c;
    }));
    // A legacy folder BESIDE the pile, which no read reaches through the resolver.
    const canonOf = new Map(list.map((e) => [this.toCanonical(e.path), e] as const));
    const pick = (c: string): string | null =>
      canonOf.has(c) ? c : (canonOf.has(`INBOX/${c}`) ? `INBOX/${c}` : null);
    this.newsAt = pick(NEWS_FOLDER);
    this.legacyNewsAt = this.newsPhysical === NEWS_FOLDER ? pick(LEGACY_NEWS_FOLDER) : null;
    const legacyHolds = this.legacyNewsAt === null ? undefined : canonOf.get(this.legacyNewsAt)?.status?.messages;
    if (this.legacyNewsAt === null) this.legacyFoldParked = null;
    else if (this.legacyFoldParked === "empty" && legacyHolds !== 0) this.legacyFoldParked = null;
    const sent = this.sentFolder ?? this.scanSentFolder;
    this.scanJunkFolder = this.roleOf("junk", list).path;
    const admitted: string[] = [];
    const excluded = new Map<string, string>();
    // The folder a NAME or the stored answer gave a role is not read, as imapflow's winner was not.
    const honoured = this.roleContext().serverFlags;
    const named = new Map<string, string>();
    for (const role of ["sent", "junk", "trash", "drafts"] as const) {
      const d = this.roleOf(role, list);
      if ((d.by === "name" || d.by === "stored") && !named.has(d.path!)) named.set(d.path!, `\\${role}`);
    }
    for (const entry of list) {
      const path = this.toCanonical(entry.path);
      const reason = passiveFolderExclusion(
        { path, specialUse: honoured ? serverRoleFlag(entry.flags) : null, nameRole: named.get(path) ?? null, flags: entry.flags },
        sent,
      );
      if (reason === null) admitted.push(path);
      else excluded.set(path, reason);
    }
    admitted.sort();
    this.listedPaths = new Set([...admitted, ...excluded.keys()]);
    const namespaces = personalNamespacesOf(this.client as unknown as MetaNamespaceSource);
    this.listedOwnFolders = new Set(OHMAIL_FOLDERS.filter((folder) => {
      const bare = this.toServerPath(folder);
      try {
        const { row, path } = resolveOhmailFolder({ list, bare, namespaces, canonical: folder });
        return row !== null && this.isOwnFolderPath(path, bare, namespaces);
      } catch (err) {
        if (!(err instanceof AmbiguousMetaFolderError)) throw err;
        return false;
      }
    }));
    for (const folder of this.listedOwnFolders) this.absentOwnFolders.delete(folder);
    // Every customer folder is scanned. A folder-count cap made the alphabetic tail invisible on
    // servers without LIST-STATUS, and the report was not consumed by any product path. The shared
    // message and byte budgets still bound each pass, while rotation and the cursor carry the tail
    // forward without making a correctness decision from the provider's optional extension set.
    this.passiveFolders = admitted;
    this.passiveOverflow = [];
    this.passiveExcluded = excluded;
    // The STATUS the server volunteered, when it was asked for one. REPLACED wholesale rather than
    // merged: a stale entry would be read as "this folder is unchanged", which is the one wrong
    // answer this map can give.
    this.passiveStatus = new Map(
      list.flatMap((e) => (e.status ? [[this.toCanonical(e.path), e.status] as const] : [])),
    );
  }

  /**
   * What the passive-folder decision did on this connection: what is read, what was declined and
   * why. Every admitted customer folder is read, so overflow is empty.
   *
   * For an operator answering "why is this customer's `Private/Editor` not in search". Read
   * by no product path — it exists so the ceiling and the exclusion list are observable rather than
   * inferred from a folder's absence, which is the shape this whole slice exists because of.
   */
  passiveFolderReport(): {
    read: readonly string[];
    excluded: ReadonlyMap<string, string>;
    overflow: readonly string[];
  } {
    return {
      read: this.passiveFolders ?? [],
      excluded: this.passiveExcluded,
      overflow: this.passiveOverflow,
    };
  }

  /**
   * How many `changesSince` passes may go by before the folder inventory is re-LISTed.
   *
   * A folder the customer creates in Apple Mail must become visible without waiting for a
   * reconnect, and an iCloud connection is held for hours. One LIST per 20 passes is one command
   * every ~20 minutes at the default poll interval — against the ~110 SELECTs a passive scan of a
   * large mailbox already costs, it does not register.
   */
  private static readonly PASSIVE_RELIST_CYCLES = 20;

  /**
   * The Sent folder for a READ, resolved without creating anything: {@link findSent}'s decision,
   * re-asked over a fresh LIST while it is null. The send path ({@link resolveSentFolder}) asks the
   * same decision, so the folder read as Sent is the folder sent mail is filed into.
   */
  private async findSentForScan(): Promise<string | null> {
    if (this.sentFolder) return this.sentFolder;
    if (this.scanSentFolder) return this.scanSentFolder;
    const list = await this.listBounded();
    // One decision for read and write (`findSent`), so the scan can no longer find a folder the
    // send would not file into. A null is re-asked next cycle.
    const found = this.findSent(list);
    if (found) { this.sentFolder = found; return found; }
    this.scanSentFolder = null;
    return null;
  }

  /**
   * The provider's native `\Junk` and `\Trash`, resolved without creating anything — the
   * discovery behind the three user-commanded writes ({@link MailboxAdapter.findSpecialFolders}).
   * By the precedence `findSent` uses (`folder-roles.ts`): the server's flag, the stored folder,
   * then a name from the pinned table or the `JUNK_BY_NAME`/`TRASH_BY_NAME` belts, tied as 0.25.8
   * tied them. `\Noselect` and the `ohmail` namespace are excluded. Positive answers are memoised for the connection; a null
   * is re-asked, so a mailbox that gains a Junk folder is picked up on the next connect.
   * Read-only: one LIST.
   */
  async findSpecialFolders(): Promise<SpecialFolders> {
    if (this.specialJunk !== null && this.specialTrash !== null) {
      return { junk: this.specialJunk, trash: this.specialTrash };
    }
    const list = await this.listBounded();
    this.specialJunk = this.specialJunk ?? this.roleOf("junk", list).path;
    this.specialTrash = this.specialTrash ?? this.roleOf("trash", list).path;
    return { junk: this.specialJunk, trash: this.specialTrash };
  }

  /**
   * The organizer lease's IO, bound to this adapter's live login. The lease needs APPEND,
   * FETCH-headers, STORE `\Deleted` + EXPUNGE, CREATE and UNSUBSCRIBE — none of which belong on
   * `MailboxAdapter`: they are one feature's needs. It reuses the connection rather than opening
   * its own: a second login per mailbox per cycle is how a provider decides to throttle a user,
   * and it would double every deployment's connection count for a message the size of a postcard.
   * Callable only after {@link connect} — `toServerPath` depends on the delimiter discovered at
   * login.
   */
  leaseIo(identity: MetaIdentity): LeaseIo {
    // The lease and profile reads run BEFORE the cycle and on the raw client, so without this a
    // retired adapter's next visit would reach for a destroyed connection here — and that failure
    // is wrapped as a lease fault, which is deliberately not this mailbox's fault. Refuse with the
    // breach instead, so the cause survives the trip.
    this.assertUsable();
    this.learnedDelimiter();
    return makeLeaseIo(this.client as unknown as LeaseImapClient, (c) => this.toServerPath(c), identity, {
      folderAccess: this.organizerFolderAccess(META_FOLDER),
    });
  }

  /**
   * The portable organizer profile's IO, bound to this adapter's live login — the lease's
   * arrangement, for the lease's reasons. A third accessor rather than a widening of {@link
   * leaseIo} because the two read different things at different costs: the lease fetches headers
   * only, every cycle, and must stay that cheap; the profile fetches full sources, rarely —
   * folding `source: true` into the lease's fetch would make the gate's per-cycle cost scale with
   * the profile document's size.
   */
  profileIo(identity: MetaIdentity): ProfileIo {
    // The lease and profile reads run BEFORE the cycle and on the raw client, so without this a
    // retired adapter's next visit would reach for a destroyed connection here — and that failure
    // is wrapped as a lease fault, which is deliberately not this mailbox's fault. Refuse with the
    // breach instead, so the cause survives the trip.
    this.assertUsable();
    this.learnedDelimiter();
    return makeProfileIo(this.client as unknown as ProfileImapClient, (c) => this.toServerPath(c), identity, {
      // A reader can look for settings before the first organizer creates the metadata folder.
      folderAccess: this.organizerFolderAccess(META_FOLDER, { allowMissingOnSelect: true }),
    });
  }

  /**
   * The organizer lease, READ-ONLY, for a surface that reports who holds a mailbox rather than
   * competing for it. A second accessor rather than a flag on {@link leaseIo} because the
   * difference must be visible at the call site and unreachable from it: `leaseIo()` hands out
   * APPEND and EXPUNGE, and an API process holding that object is one line away from becoming an
   * organizer — a failure that would look like a settings pane quietly standing the user's own
   * laptop down. This object has one method, and it reads. It never CREATEs `ohmail/_meta` — see
   * {@link makeLeasePeekIo}.
   */
  leasePeekIo(): LeasePeekIo {
    // The lease and profile reads run BEFORE the cycle and on the raw client, so without this a
    // retired adapter's next visit would reach for a destroyed connection here — and that failure
    // is wrapped as a lease fault, which is deliberately not this mailbox's fault. Refuse with the
    // breach instead, so the cause survives the trip.
    this.assertUsable();
    this.learnedDelimiter();
    return makeLeasePeekIo(this.client as unknown as LeaseImapClient, (c) => this.toServerPath(c), {
      folderAccess: this.organizerFolderAccess(META_FOLDER),
    });
  }

  /**
   * A reader's decision, waiting for the organizer — the reader's half of the request channel,
   * bound to this adapter's live login. A fourth accessor beside {@link leaseIo}, {@link
   * leasePeekIo} and {@link profileIo}: the capability must be visible at the call site. And it
   * is a PAIR, not one object — a single `requestIo()` once handed out list, append AND expunge
   * together, so a reader's accessor could reach the organizer's remove, separated only by which
   * method the caller happened to call. Two roles now get two types: this one has no `remove` to
   * reach for, and the compiler says so.
   */
  requestReaderIo(): RequestReaderIo {
    // The lease, profile and request reads all run BEFORE the cycle and on the raw client, so
    // without this a retired adapter's next visit would reach for a destroyed connection here —
    // and that failure would be wrapped as a request fault, which is deliberately not this
    // mailbox's fault. Refuse with the breach instead, so the cause survives the trip.
    this.assertUsable();
    this.learnedDelimiter();
    this.organizerFolderAccess(META_FOLDER).check();
    return makeRequestReaderIo(this.client as unknown as LeaseImapClient, (c) => this.toServerPath(c));
  }

  /**
   * THE ORGANIZER'S HALF — look, acknowledge what was handled, and remove it. See
   * {@link requestReaderIo} for why the two are separate objects rather than one.
   */
  requestOrganizerIo(identity: MetaIdentity): RequestOrganizerIo {
    this.assertUsable();
    this.learnedDelimiter();
    this.organizerFolderAccess(META_FOLDER).check();
    return makeRequestOrganizerIo(this.client as unknown as LeaseImapClient, (c) => this.toServerPath(c), identity, {
      known: this.organizerMetaPath,
      learned: (path) => { this.organizerMetaPath = path; },
    });
  }

  /**
   * Is this LIST row our folder, or somebody else's directory that happens to end in our name?
   * When the client declared namespaces, `resolveOhmailFolder`'s authoritative branch answers —
   * it accepts only the first personal namespace's prefix. The derived branch is the loose one:
   * with no NAMESPACE it accepts any prefix whose parent the server LISTs, the right trade for a
   * lease read and the wrong one for deciding not to create a folder at all. So on that branch
   * the prefix must be the personal ROOT — empty, or `INBOX` + delimiter; `Backup.` is refused
   * and the folder is created under our own name.
   */
  private isOwnFolderPath(
    found: string, bare: string,
    namespaces: readonly { prefix?: string; delimiter?: string | null }[],
  ): boolean {
    if (namespaces.length > 0) return true;
    const prefix = found.slice(0, found.length - bare.length);
    if (prefix === "") return true;
    const parent = prefix.slice(0, prefix.length - this.learnedDelimiter().length);
    /**
     * The literal `INBOX` is a deliberate trade. The LIST-derived test reintroduces the defect
     * this function exists for: `Backup` IS a listed mailbox, so the derived test accepts
     * `Backup.ohmail.Reads`, the CREATE is skipped, and our folder is never made. The rules
     * differ because the failures differ: a wrong lease READ is one bounded wrong answer; a
     * create-if-absent answering wrongly is a folder that never exists. With no NAMESPACE the
     * only nameable root is `INBOX`, the one name RFC 3501 mandates. The cost, stated: a
     * no-NAMESPACE server whose root is not `INBOX` re-CREATEs all five per connect — swallowed
     * as "already exists", the benign side.
     */
    return parent.toUpperCase() === "INBOX";
  }

  /**
   * Canonical → server path with the News pile RESOLVED: both spellings of the pile land on the
   * folder this mailbox actually has (`newsPhysical`), so a not-yet-renamed mailbox keeps
   * working and a stored legacy name still addresses the renamed folder. The rename act itself
   * uses {@link toServerPathRaw} — resolving there would collapse its source and destination.
   */
  toServerPath(canonical: string): string {
    const resolved = canonicalDestination(canonical) === NEWS_FOLDER ? this.newsPhysical : canonical;
    return this.toServerPathRaw(resolved);
  }

  private toServerPathRaw(canonical: string): string {
    const delimiter = this.learnedDelimiter();
    if (canonical.toUpperCase() === "INBOX") return "INBOX";
    if (this.organizerPrefix && canonical.startsWith("ohmail/")) {
      return this.organizerPrefix + canonical.split("/").join(delimiter);
    }
    if (delimiter === "/") return canonical;
    return this.literalPaths.get(canonical) ?? canonical.split("/").join(delimiter);
  }

  toCanonical(serverPath: string): string {
    const delimiter = this.learnedDelimiter();
    if (serverPath.toUpperCase() === "INBOX") return "INBOX";
    if (this.organizerPrefix && serverPath.startsWith(`${this.organizerPrefix}ohmail${delimiter}`)) {
      serverPath = serverPath.slice(this.organizerPrefix.length);
    }
    if (delimiter === "/") return serverPath;
    return serverPath.split(delimiter).join("/");
  }

  /**
   * Enumerate current UIDs of the open mailbox (delete + fallback create detection). Bounded at
   * the READ: this walked `1:*` into an array, then a `Set` and a `filter` — three retained
   * copies of a number the SERVER picks; {@link DEFAULT_SYNC_BATCH_MAX_MESSAGES} bounds only the
   * bodies fetched afterwards. {@link boundedCollect} stops PULLING at the ceiling and checks the
   * clock as it goes ({@link IMAP_ENUM_MAX_UIDS}). It THROWS rather than truncating: a short
   * enumeration reads downstream as "those UIDs are gone", the durable lie the `unanswered`
   * machinery exists to prevent.
   */
  private async enumerateUids(folder?: string): Promise<number[]> {
    const mb = this.client.mailbox as MailboxObject | false;
    if (!mb || mb.exists === 0) return [];
    // Membership is tracked by UID. The full UID range covers every extant message, including after expunges.
    return eachUidOnce(await boundedCollect(this.client.fetch("1:*", { uid: true }, { uid: true }), {
      max: IMAP_ENUM_MAX_UIDS, bound: "enumerate_uids",
      deadline: this.readDeadline(), folder,
      // `notify` is true only for the non-throwing ("stop") disposition.
      onAbandon: (_notify, because) => this.retireConnection(because),
      // Every row counts against the ceiling; a row naming no UID names nothing.
      map: (m) => { if (this.turn) this.turn.uidRows++; return askedRow(m, ANY_UID, "uid") ? m.uid : 0; },
    }));
  }

  private async sequenceUid(sequence: number, folder: string): Promise<number | undefined> {
    const row = await this.bounded(this.client.fetchOne(String(sequence), { uid: true }), folder);
    if (row && this.turn) this.turn.uidRows++;
    if (row && row.seq === sequence && Number.isSafeInteger(row.uid) && row.uid > 0) return row.uid;
    return undefined;
  }

  /**
   * The highest UID this folder already stores in `[from, through]`, or undefined. From the cursor's
   * rows, or by halving the range over the paged reader (one row per read, a few dozen at most).
   */
  private async highestKnownUid(
    windows: ImapCursor["knownWindows"], known: readonly KnownEntry[], folder: string, epoch: string,
    from: number, through: number,
  ): Promise<number | undefined> {
    if (through < from) return undefined;
    if (!windows) {
      let top: number | undefined;
      for (const entry of known) if (entry.uid >= from && entry.uid <= through && (top === undefined || entry.uid > top)) top = entry.uid;
      return top;
    }
    let top: number | undefined;
    let low = from;
    let high = through;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const page = await windows.read(folder, epoch, middle, high, 1);
      try {
        const first = page.rows[0]?.uid;
        if (first !== undefined && first >= middle && first <= high) { top = first; low = first + 1; }
        else high = middle - 1;
      } finally { page.release(); }
    }
    return top;
  }

  /** The UID of the open folder's last message, asked as `*`. */
  private async lastUid(folder: string): Promise<number | undefined> {
    const row = await this.bounded(this.client.fetchOne("*", { uid: true }), folder);
    return row && Number.isSafeInteger(row.uid) && row.uid > 0 ? row.uid : undefined;
  }

  /** Prove the edge of a gap with the adjacent sequence rows in a single response. */
  private async firstUidAfter(uid: number, count: number, folder: string, edgeToReturn: "after" | "before" = "after"): Promise<number | undefined> {
    const descending = edgeToReturn === "before";
    const edge = await this.sequenceUid(descending ? count : 1, folder);
    if (edge === undefined || (descending ? edge <= uid : edge > uid)) return edge;
    if (!Number.isSafeInteger(count) || count < 2) return descending ? 0 : undefined;
    if (descending) {
      const first = await this.sequenceUid(1, folder);
      if (first === undefined) return undefined;
      if (first > uid) return 0;
    }
    const stop = this.now() + 5_000;
    let low = 1;
    let high = count;
    for (let probes = 0; high - low > 1 && probes < 20 && this.now() < stop; probes++) {
      const middle = Math.floor((low + high) / 2);
      const answer = await this.sequenceUid(middle, folder);
      if (answer === undefined) return undefined;
      if (answer <= uid) low = middle;
      else high = middle;
    }
    if (high - low !== 1 || this.now() >= stop) return undefined;
    const pair = await boundedCollect(this.client.fetch(`${low}:${high}`, { uid: true }), {
      max: 2, bound: "enumerate_uids", deadline: this.readDeadline(), folder,
      onAbandon: (_notify, because) => this.retireConnection(because),
      map: (row) => { if (this.turn) this.turn.uidRows++; return askedRow(row, ANY_UID, "uid") ? { seq: row.seq, uid: row.uid } : null; },
    });
    const before = pair.find((row) => row?.seq === low)?.uid;
    const after = pair.find((row) => row?.seq === high)?.uid;
    return before !== undefined && Number.isSafeInteger(before) && before > 0 && before <= uid
      && after !== undefined && Number.isSafeInteger(after) && after > uid ? descending ? before : after : undefined;
  }

  private async enumerateUidWindow(from: number, through: number, folder: string): Promise<number[]> {
    if (through < from) return [];
    let outOfRange = false;
    const asked = { has: (uid: number) => Number.isSafeInteger(uid) && uid >= from && uid <= through };
    const rows = await boundedCollect(this.client.fetch(`${from}:${through}`, { uid: true }, { uid: true }), {
      max: IMAP_ENUM_MAX_UIDS, bound: "enumerate_uids",
      deadline: this.readDeadline(), folder,
      onAbandon: (_notify, because) => this.retireConnection(because),
      map: (row) => {
        if (this.turn) this.turn.uidRows++;
        if (!askedRow(row, asked, "uid")) outOfRange = true;
        return row.uid;
      },
    });
    if (outOfRange) throw new Error("IMAP did not answer the requested UID range");
    return eachUidOnce(rows);
  }

  private async gmailHistoryWindow(from: number, through: number, folder: string): Promise<number[]> {
    if (through < from) return [];
    const found = await this.searchBounded({ uid: `${from}:${through}` }, { uid: true }, folder);
    if (!Array.isArray(found)) return this.enumerateUidWindow(from, through, folder);
    if (this.turn) this.turn.uidRows += found.length;
    if (found.some((uid) => !Number.isSafeInteger(uid) || uid < from || uid > through)) {
      throw new Error("IMAP did not answer the requested UID range");
    }
    return eachUidOnce(found);
  }

  /**
   * Read INTERNALDATE, ENVELOPE and RFC822.SIZE together. Cache the ordering key, size and
   * Message-ID per (folder, epoch) so later pages reuse the same listing.
   * Newest UID first and PACKED into ranges
   * ({@link uidSetChunks}). Two clocks stop it between commands: once `want` candidates are dated,
   * {@link ImapAdapter.DATE_READ_PASS_MS}; in any case no new command once the pass has spent
   * {@link ImapAdapter.DATE_LOOKUP_SHARE} of its clock. The rest wait for later passes.
   */
  private async arrivalDatesFor(
    folder: string,
    curUidValidity: bigint,
    uids: readonly number[],
    want: number,
    pageEnds?: readonly number[],
    keepDates = false,
    bodyUids = this.historyBodyUids,
  ): Promise<ImportWindowMetadata> {
    const epoch = String(curUidValidity);
    let entry = this.dateCache.get(folder);
    if (!entry || !sameEpoch(epochOf(entry.uidValidity), epochOf(epoch))) {
      entry = { uidValidity: epoch, dates: new Map(), sizes: new Map(), messageIds: new Map() };
      this.dateCache.set(folder, entry);
    }

    const newestUids = [...uids].sort((a, b) => b - a);
    const ordered = pageEnds && pageEnds.length > 1 ? pageEnds.flatMap((end, index) =>
      newestUids.filter((uid) => uid > (pageEnds[index - 1] ?? 0) && uid <= end)) : newestUids;
    const limit = bodyUids > 0 ? want + bodyUids : ordered.length;
    const misses = ordered.slice(0, limit).filter((uid) => !entry.dates.has(uid));
    const startedMs = this.now();
    let dated = Math.min(ordered.length, limit) - misses.length;
    let commands = 0;
    const maxUids = bodyUids > 0
      ? Math.min(this.config.dateReadCommandSize ?? 512, 512)
      : this.config.dateReadCommandSize ?? ImapAdapter.DATE_FETCH_MAX_UIDS;
    // Size and date enough candidates for this turn. Leave room to order the last command's
    // replies and to replace a refused candidate without dating the rest of the mailbox.
    for (const chunk of uidSetChunks(misses, ImapAdapter.DATE_FETCH_CHUNK, maxUids)) {
      if (this.historyTimeSpent() || (commands > 0 && this.dateLookupSpent())) break;
      if (dated >= want && this.now() - startedMs >= ImapAdapter.DATE_READ_PASS_MS) break;
      commands += 1;
      const asked = new Set(chunk.uids);
      const missingDates = new Set<number>();
      await boundedCollect(this.client.fetch(
        chunk.set, { uid: true, internalDate: true, envelope: true, size: true }, { uid: true },
      ), {
        max: IMAP_ENUM_MAX_UIDS, bound: "enumerate_uids", deadline: this.readDeadline(), folder,
        onAbandon: (_notify, because) => this.retireConnection(because),
        map: (m) => {
          if (askedRow(m, asked, "size")) {
            entry.sizes.set(m.uid, m.size!);
            if (!entry.dates.has(m.uid)) missingDates.add(m.uid);
          }
          // A flag change carries no date: it neither dates nor undates a candidate.
          if (!askedRow(m, asked, "date")) return;
          entry.dates.set(m.uid, arrivalKey(m.internalDate, m.envelope?.date));
          missingDates.delete(m.uid);
          if (m.envelope?.messageId) {
            const id = normalizeMessageId(m.envelope.messageId);
            if (id !== null && isStorableMessageId(id)) entry.messageIds.set(m.uid, id);
          }
        },
      });
      // Some servers return just the size for a combined request. Recover the missing
      // ordering fields for those replies without changing the normal window's command count.
      if (missingDates.size > 0 && !this.historyTimeSpent()) {
        for await (const m of this.client.fetch(
          chunk.set, { uid: true, internalDate: true, envelope: true }, { uid: true },
        )) {
          if (askedRow(m, missingDates, "date")) entry.dates.set(m.uid, arrivalKey(m.internalDate, m.envelope?.date));
        }
      }
      // A UID the server did not answer for (expunged between enumeration and now) is recorded
      // as 0 rather than left missing, or it would be re-asked on every pass for ever.
      for (const u of chunk.uids) if (!entry.dates.has(u)) entry.dates.set(u, 0);
      dated += chunk.uids.length;
    }

    // Prune: a UID that is no longer a candidate has been ingested (or has gone away) and its
    // date will never be consulted again. A split read asks part of the candidates and keeps all.
    if (keepDates) return entry;
    const live = new Set(uids);
    for (const u of entry.dates.keys()) {
      if (live.has(u)) continue;
      entry.dates.delete(u);
      entry.sizes.delete(u);
      entry.messageIds.delete(u);
    }
    return entry;
  }

  /**
   * On a cold, bounded UID window, the metadata replies themselves can establish membership.
   * Each size is an actual answer for one UID below the SELECT's UIDNEXT. Only a complete
   * count against EXISTS suffices. On a partial answer enumerate normally and reuse the dates.
   */
  private async firstImportUids(folder: string, mb: MailboxObject, messages: number): Promise<number[] | undefined> {
    const exists = mb.exists;
    const span = mb.uidNext - 1;
    const maxUids = this.config.dateReadCommandSize ?? ImapAdapter.DATE_FETCH_MAX_UIDS;
    if (!Number.isSafeInteger(span) || exists <= 0 || span < exists || span > Math.min(maxUids, ImapAdapter.DATE_FETCH_MAX_UIDS)
      || this.dateCache.has(folder) || !epochOf(mb.uidValidity).known) return;
    // A narrow caller only prepays its own page. In a full-size import the initial dense
    // range would already be read in one command by the arrival-date lookup.
    if (span > messages && (messages < DEFAULT_SYNC_BATCH_MAX_MESSAGES || span !== exists)) return;
    const possible = Array.from({ length: span }, (_, i) => i + 1);
    const metadata = await this.arrivalDatesFor(folder, mb.uidValidity, possible, Math.min(messages, span));
    if (metadata.sizes.size === exists && mb.exists === exists && mb.uidNext === span + 1) return [...metadata.sizes.keys()];
    // A missing reply to this speculative range is not an expunged known UID. When the UID
    // enumeration finds it, let the normal lookup recover its date before choosing the page.
    for (const uid of possible) {
      if (!metadata.sizes.has(uid) && metadata.dates.get(uid) === 0) metadata.dates.delete(uid);
    }
  }

  /**
   * THE SERVER'S INTERNALDATE FOR THESE UIDS of one folder, for a store that lost its arrival times.
   * Read-only (EXAMINE, `UID FETCH (UID INTERNALDATE)`): no flags, no body, no write. Nothing when the
   * folder's UIDVALIDITY is not `uidValidity` (the UIDs name other letters); only the UIDs it asked;
   * a UID the server does not answer for, or dates unreadably, is left out.
   */
  async readArrivals(folder: string, uidValidity: string, uids: readonly number[]): Promise<Map<number, Date>> {
    const out = new Map<number, Date>();
    const wanted = [...new Set(uids)].filter((u) => Number.isInteger(u) && u > 0).sort((a, b) => b - a);
    if (wanted.length === 0) return out;
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder), { readOnly: true }));
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      return out;   // folder not present / not selectable
    }
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      if (!mb || !sameEpoch(epochOf(mb.uidValidity), epochOf(uidValidity))) return out;
      const deadline = this.readDeadline();
      const maxUids = this.config.dateReadCommandSize ?? ImapAdapter.DATE_FETCH_MAX_UIDS;
      for (const chunk of uidSetChunks(wanted, ImapAdapter.DATE_FETCH_CHUNK, maxUids)) {
        const asked = new Set(chunk.uids);
        const rows = await boundedCollect(this.client.fetch(chunk.set, { uid: true, internalDate: true }, { uid: true }), {
          max: 2 * chunk.uids.length + 16, bound: "page_rows", deadline, folder,
          onAbandon: (_notify, because) => this.retireConnection(because),
          map: (m) => (askedRow(m, asked, "date") ? { uid: m.uid, at: imapDateTime(m.internalDate) } : null),
        });
        for (const r of rows) if (r !== null && r.at !== null) out.set(r.uid, r.at);
      }
      return out;
    } finally {
      lock.release();
    }
  }

  /** Ranges per date-lookup command — the command's LENGTH, at most ~6 KiB on the wire. */
  private static readonly DATE_FETCH_CHUNK = 500;

  /** The part of a pass's clock the date lookup may spend; the page and the rest keep the other. */
  private static readonly DATE_LOOKUP_SHARE = 0.5;

  /** Has the running pass spent its date share? Outside a pass there is no clock to spend. */
  private dateLookupSpent(): boolean {
    const pass = this.cycleDeadline;
    if (pass === undefined) return false;
    return IMAP_CYCLE_DEADLINE_MS - pass.remainingMs() >= IMAP_CYCLE_DEADLINE_MS * ImapAdapter.DATE_LOOKUP_SHARE;
  }

  /**
   * UIDs per date-lookup command by default, so the pass clock is asked between commands of
   * bounded size: about one {@link DATE_READ_PASS_MS} of a server answering a thousand date rows a
   * second. A caller on a slower link sets its own, {@link ImapConfig.dateReadCommandSize}.
   */
  private static readonly DATE_FETCH_MAX_UIDS = 20_000;

  /**
   * What one pass spends dating candidates once a page's worth is dated. A first import dated the
   * whole folder before ordering it, so a large folder ran the pass past `cycle_deadline` and the
   * cycle ended having committed nothing. Past this the pass orders what is dated.
   */
  private static readonly DATE_READ_PASS_MS = 20_000;

  /** Ten times the slowest single unsized fetch measured (1.0 s, on an injected slow-link clock). */
  private static readonly UNSIZED_FETCH_MARGIN_MS = 10_000;

  /** One unsized command's bytes, every row counted: the batch ceiling of a lone undeclared message. */
  private static readonly UNSIZED_COMMAND_CEILING = bodyOverrunCeiling(undefined) + MAX_RAW_MESSAGE_BYTES;

  /**
   * Fetch bodies for at most `budget` worth of UIDs, NEWEST MAIL FIRST, and say what was left.
   * The memory bound of the whole worker: every path that pulls `source: true` goes through here
   * ({@link DEFAULT_SYNC_BATCH_MAX_MESSAGES}). "Newest first" used to mean "highest UID first",
   * and a UID is an arrival counter, not a clock — this sort decides page 1 of a fresh account's
   * bootstrap (commits allocate `change_log.seq` in array order), and measured, the newest mail
   * did not arrive until page 4 of 34. {@link arrivalKey} is the sort key. The same bounded listing
   * supplies RFC822.SIZE for the byte cap and its single-message anti-stall rule.
   */
  private async fetchCappedKeeping(
    uids: number[],
    folder: string,
    curUidValidity: bigint,
    budget: FetchBudget,
    arrivalFrom?: number,
    getKnownMessageIds?: () => ReadonlySet<string>,
    pageEnds?: readonly number[],
    history = false,
    knownUid?: (excluded: ReadonlySet<number>) => number | undefined,
    keepArrivals = false,
  ): Promise<CappedFetch> {
    /* AN OVERRUN KEEPS WHAT ARRIVED. The connection is retired, so the fetch ends here; the
       messages already read are handed back with the breach, newest first, and the caller stores
       them, then sets the named message aside (a batch total names one only when its command
       asked for one). Any other refusal is thrown. */
    const fetched: InternalCreate[] = [];
    const selected = history ? new Set<number>() : undefined;
    const memo = this.refusalMemo(folder, String(curUidValidity));
    // A letter already written off is reported again without asking the server; a suspect is asked
    // alone first and stays out of the batch.
    const unanswered = uids.filter((u) => memo.refused.has(u));
    const failures = new Map(unanswered.map((u) => [u, memo.refused.get(u)!] as const));
    const suspects = uids.filter((u) => memo.suspects.has(u));
    const candidates = uids.filter((u) => !memo.refused.has(u) && !memo.suspects.has(u));
    const oversize: Array<{ uid: number; size: number }> = [];
    let truncated = suspects.length > IMAP_SUSPECTS_ASKED_PER_FETCH;
    const refusedAgain: Array<[number, string]> = [];
    let refusedAgainFirst: unknown;
    /** Letters read when the last suspect was refused again: only an answer after it proves the session. */
    let readAtRefusal = 0;
    for (const uid of suspects.slice(0, IMAP_SUSPECTS_ASKED_PER_FETCH)) {
      const left = this.budgetLeft(budget, fetched);
      if (left.messages <= 0 || left.bytes <= 0) { truncated = true; break; }
      try {
        const part = await this.fetchCapped(fetched, [uid], folder, curUidValidity, left, arrivalFrom, getKnownMessageIds, pageEnds, true, selected);
        unanswered.push(...part.unanswered);
        oversize.push(...part.oversize);
        if (part.truncated || part.budgetSpent) truncated = true;
        else memo.suspects.delete(uid);
      } catch (err) {
        const overrun = this.keptOverrun(err, folder, fetched, unanswered, oversize);
        if (overrun) return overrun;
        if (!this.oneLetterFailure(err)) throw err;
        refusedAgain.push([uid, readFailureKind(err)]);
        refusedAgainFirst ??= err;
        readAtRefusal = fetched.length;
      }
    }
    let main: CappedFetch;
    try {
      main = await this.fetchCapped(
        fetched, candidates, folder, curUidValidity, this.budgetLeft(budget, fetched), arrivalFrom, getKnownMessageIds,
        pageEnds, suspects.length > 0, selected,
      );
    } catch (err) {
      const overrun = this.keptOverrun(err, folder, fetched, unanswered, oversize);
      if (overrun) return overrun;
      if (!this.oneLetterFailure(err)) throw err;
      main = await this.isolateRefused(
        err, fetched, candidates, folder, curUidValidity, budget, arrivalFrom, getKnownMessageIds, memo, pageEnds, selected,
      );
    }
    for (const [uid, kind] of main.failures ?? []) failures.set(uid, kind);
    unanswered.push(...main.unanswered);
    oversize.push(...main.oversize);
    if (main.overrun) return { ...main, unanswered, oversize, failures };
    if (main.truncated) truncated = true;
    let pollRefusal: unknown;
    // Refused alone on two passes: written off only while the session answers, after the last
    // refusal or to a probe of a letter that is not under suspicion.
    if (refusedAgain.length > 0) {
      const suspected = new Set([...memo.suspects.keys(), ...refusedAgain.map(([uid]) => uid)]);
      const probe = knownUid?.(suspected);
      if (fetched.length > readAtRefusal || (probe !== undefined && await this.sessionAnswers(folder, probe))) {
        for (const [uid, kind] of refusedAgain) {
          memo.suspects.delete(uid);
          this.remember(memo.refused, uid, kind);
          unanswered.push(uid);
          failures.set(uid, kind);
        }
      } else if (fetched.length === 0 && unanswered.length === 0 && oversize.length === 0) {
        // Unproven and nothing read or settled: the folder failed this pass and waits for the
        // next poll. Returned as a backlog it would be re-run at once, for nothing.
        pollRefusal = refusedAgainFirst;
      } else truncated = true;
    }
    // Nothing answered and nothing settled: the folder failed this pass, as before isolation.
    if (fetched.length === 0 && unanswered.length === 0) pollRefusal ??= main.refusedFirst;
    if (pollRefusal !== undefined && !keepArrivals) throw pollRefusal;
    return {
      fetched, truncated: truncated || pollRefusal !== undefined, unanswered, failures, oversize,
      ...(pollRefusal === undefined ? {} : { refusedFirst: pollRefusal }),
      budgetSpent: main.budgetSpent && fetched.length === 0 && unanswered.length === 0 && oversize.length === 0,
    };
  }

  /** What is left of a fetch budget once `fetched` is counted. */
  private budgetLeft(
    budget: FetchBudget, fetched: readonly InternalCreate[],
  ): FetchBudget {
    return {
      ...budget,
      messages: budget.messages - fetched.length,
      bytes: budget.bytes - fetched.reduce((n, f) => n + f.raw.length, 0),
      allowLargeFirst: fetched.length === 0 ? budget.allowLargeFirst : false,
    };
  }

  /** Refusals follow the epoch across separate arrival and history windows. */
  private refusalMemo(folder: string, epoch: string) {
    let memo = this.refusedLetters.get(folder);
    if (memo === undefined || !sameEpoch(epochOf(memo.uidValidity), epochOf(epoch))) {
      memo = { uidValidity: epoch, refused: new Map(), suspects: new Map() };
      this.refusedLetters.set(folder, memo);
    }
    return memo;
  }

  private remember(kept: Map<number, string>, uid: number, kind: string): void {
    kept.delete(uid);
    kept.set(uid, kind);
    while (kept.size > IMAP_REFUSED_LETTERS_REMEMBERED) kept.delete(kept.keys().next().value!);
  }

  /**
   * Does the open folder still hand over a letter's content? The first bytes of one letter it
   * already answered for, asked by UID: a read that needs the same conversion a body read does.
   */
  private async sessionAnswers(folder: string, uid: number): Promise<boolean> {
    if (!this.historyLiteralFits(512)) return false;
    try {
      const row = await this.readMime(() => this.bounded(
        this.client.fetchOne(String(uid), { uid: true, source: { start: 0, maxLength: 512 } }, { uid: true }), folder,
      ));
      if (!row) return false;
      this.noteMimeRow(row);
      return row.uid === uid && sourceBytes(row).length > 0;
    } catch (err) {
      if (!this.oneLetterFailure(err)) throw err;
      return false;
    }
  }

  /** An overrun keeps what arrived (see {@link fetchCappedKeeping}); anything else is not one. */
  private keptOverrun(
    err: unknown, folder: string, fetched: InternalCreate[], unanswered: number[],
    oversize: Array<{ uid: number; size: number }>,
  ): CappedFetch | undefined {
    if (!(err instanceof ImapBoundExceeded) || err.bound !== "body_overrun" || err.folder !== folder) return undefined;
    fetched.sort((a, b) => b.uid - a.uid);
    return { fetched, truncated: true, unanswered, oversize, budgetSpent: false, overrun: err };
  }

  /**
   * Can this failure belong to one letter? A refused command, or our own reading or decoding of
   * one answer failing, can. A lost connection, a bound and a provider-wide refusal cannot.
   */
  private oneLetterFailure(err: unknown): boolean {
    return !(err instanceof ImapBoundExceeded) && !this.lostConnection(err) && !isProviderRefusal(err);
  }

  /**
   * ONE LETTER THE SERVER WILL NOT SERVE MUST NOT HOLD ITS FOLDER. Exchange answers some old items
   * with a tagged NO to the whole FETCH, and the batch was chosen the same way every pass, so one
   * such letter failed its folder on every pass and the folder's window never completed. The
   * candidates are split in halves, newest first, down to the single letter. Letters already read
   * are kept and never asked again.
   *
   * A GOOD LETTER IS NEVER WRITTEN OFF ON A REFUSAL THE SESSION HAS NOT SHOWN TO BE ITS OWN. A
   * refused single letter is written off (reported `unanswered`, so the caller records a
   * `message_failures` row with its retry schedule before the cursor crosses it) only when a letter
   * asked after it in this fetch was answered. One with no answer after it is a suspect: the window
   * is held, and a later pass asks it alone again. A few refusals in a row with no answer between
   * them are the session's, not the letters': isolation stops there and that run is only suspected.
   */
  private async isolateRefused(
    first: unknown,
    fetched: InternalCreate[],
    uids: number[],
    folder: string,
    curUidValidity: bigint,
    budget: FetchBudget,
    arrivalFrom: number | undefined,
    getKnownMessageIds: (() => ReadonlySet<string>) | undefined,
    memo: { refused: Map<number, string>; suspects: Map<number, string> },
    pageEnds?: readonly number[],
    selected?: Set<number>,
  ): Promise<CappedFetch> {
    const dateOf = (uid: number): number => this.dateCache.get(folder)?.dates.get(uid) ?? 0;
    const newer = (a: number, b: number): number => dateOf(b) - dateOf(a) || b - a;
    const read = new Set(fetched.map((f) => f.uid));
    const rest = uids.filter((u) => !read.has(u)
      && (!selected || this.historyCandidates > 0 || selected.has(u)));
    const ordered = arrivalFrom === undefined ? rest.sort(newer) : [
      ...rest.filter((u) => u >= arrivalFrom).sort(newer),
      ...rest.filter((u) => u < arrivalFrom).sort(newer),
    ];
    const unanswered: number[] = [];
    const failures = new Map<number, string>();
    const oversize: Array<{ uid: number; size: number }> = [];
    /** Still to ask, the newer half on top. */
    const groups: number[][] = [];
    /** Refused single letters with no answer after them yet. */
    let streak: Array<[number, string]> = [];
    let refusals = 0;
    let truncated = false;
    const refused = (group: number[], err: unknown): void => {
      const answered = new Set(fetched.map((f) => f.uid));
      const left = group.filter((u) => !answered.has(u));
      if (left.length > 1) {
        const half = Math.ceil(left.length / 2);
        groups.push(left.slice(half), left.slice(0, half));
      } else if (left.length === 1) {
        refusals += 1;
        streak.push([left[0]!, readFailureKind(err)]);
      }
    };
    refused(ordered, first);
    while (groups.length > 0) {
      if (refusals >= IMAP_REFUSED_LETTERS_PER_FETCH || streak.length >= IMAP_REFUSED_LETTERS_IN_A_ROW) break;
      const left = this.budgetLeft(budget, fetched);
      if (left.messages <= 0 || left.bytes <= 0) break;
      const group = groups.pop()!;
      const before = fetched.length;
      try {
        const part = await this.fetchCapped(
          fetched, group, folder, curUidValidity, left, arrivalFrom, getKnownMessageIds, pageEnds, true, selected,
        );
        if (part.truncated || part.budgetSpent) truncated = true;
        unanswered.push(...part.unanswered);
        oversize.push(...part.oversize);
      } catch (err) {
        const overrun = this.keptOverrun(err, folder, fetched, unanswered, oversize);
        if (overrun) return overrun;
        if (!this.oneLetterFailure(err)) throw err;
        refused(group, err);
        continue;
      }
      // A letter answered after the refused ones: the session answers, so they were the letters'.
      if (fetched.length > before) {
        for (const [uid, kind] of streak) {
          this.remember(memo.refused, uid, kind);
          unanswered.push(uid);
          failures.set(uid, kind);
        }
        streak = [];
      }
    }
    for (const [uid, kind] of streak) this.remember(memo.suspects, uid, kind);
    if (groups.length > 0 || streak.length > 0) truncated = true;
    fetched.sort((a, b) => newer(a.uid, b.uid));
    return {
      fetched, truncated, unanswered, failures, oversize, budgetSpent: false,
      ...(streak.length > 0 ? { refusedFirst: first } : {}),
    };
  }

  private async fetchCapped(
    fetched: InternalCreate[],
    uids: number[],
    folder: string,
    curUidValidity: bigint,
    budget: FetchBudget,
    arrivalFrom?: number,
    getKnownMessageIds?: () => ReadonlySet<string>,
    pageEnds?: readonly number[],
    keepDates = false,
    selected?: Set<number>,
  ): Promise<CappedFetch> {
    if (uids.length === 0) {
      if (!this.trialHistory.has(folder)) this.dateCache.delete(folder);
      return { fetched, truncated: false, unanswered: [], oversize: [], budgetSpent: false };
    }
    // ── THE ANTI-STALL RULE IS THIS FOLDER'S; THE BUDGET IS THE WHOLE PASS'S ──────────────────
    //
    // `take.length === 0` below always admits a folder's first message past the byte budget, so
    // the drain cannot wedge on one large mail. But the budget is SHARED across every folder of
    // the pass, so that arm admitted a first message in each REMAINING folder after the budget
    // was already gone — a hundred folders holding one 25 MiB message each retained all of it,
    // and a bound enforced only at the end of a multi-folder pass is no bound during it. The
    // pass budget is asked HERE, before any fetch and from no server value: entered spent, this
    // folder takes nothing and the caller stops the pass. The anti-stall rule keeps its job —
    // once per pass, by the folder that still had budget when it was asked.
    if (budget.bytes <= 0 || budget.messages <= 0) {
      return { fetched, truncated: true, unanswered: [], oversize: [], budgetSpent: true };
    }

    if (this.historyTimeSpent()) {
      return { fetched, truncated: true, unanswered: [], oversize: [], budgetSpent: false };
    }
    const metadataStarted = this.now();
    const { dates, sizes, messageIds } = await this.arrivalDatesFor(
      folder, curUidValidity, uids, Math.max(1, budget.messages), pageEnds, keepDates || this.trialHistory.has(folder),
    ).finally(() => { if (this.turn) this.turn.metadataMs += this.now() - metadataStarted; });
    // Only DATED candidates compete for the page. An undated one waits for a later pass, and the
    // page counts against ALL candidates, so the cursor stays held for it (`truncated`).
    const dated = uids.filter((u) => dates.has(u));
    const newestFirst = pageEnds && pageEnds.length > 1 ? pageEnds.flatMap((end, index) =>
      orderCandidates(dated.filter((uid) => uid > (pageEnds[index - 1] ?? 0) && uid <= end), dates))
      : arrivalFrom === undefined ? orderCandidates(dated, dates) : [
      ...orderCandidates(dated.filter((u) => u >= arrivalFrom), dates),
      ...orderCandidates(dated.filter((u) => u < arrivalFrom), dates),
    ];
    const slice: number[] = [];
    for (const uid of newestFirst) {
      if (slice.length >= budget.messages) break;
      if (selected && !selected.has(uid)) {
        if (this.historyCandidates <= 0) continue;
        this.historyCandidates--;
        selected.add(uid);
      }
      slice.push(uid);
    }
    let truncated = slice.length < uids.length;
    if (truncated && this.turn && slice.length < dated.length) this.turn.capReason = "candidates";

    // A partial listing can omit SIZE. Only retry the missing sizes for this page.
    const missingSizes = slice.filter((uid) => !sizes.has(uid));
    if (missingSizes.length > 0 && !this.historyTimeSpent()) {
      const sizeStarted = this.now();
      try {
        for (const { uids: chunk } of uidSetChunks(missingSizes, 512, this.historyBodyUids || 512)) {
          if (this.historyTimeSpent()) break;
          const asked = new Set(chunk);
          for await (const m of this.client.fetch(chunk, { uid: true, size: true }, { uid: true })) {
            if (!askedRow(m, asked, "uid")) continue;
            if (askedRow(m, asked, "size")) sizes.set(m.uid, m.size as number);
            else if (!sizes.has(m.uid)) sizes.set(m.uid, 0);
          }
        }
      } finally {
        if (this.turn) this.turn.metadataMs += this.now() - sizeStarted;
      }
    }

    if (this.historyTimeSpent()) {
      return { fetched, truncated: true, unanswered: [], oversize: [], budgetSpent: false };
    }
    const take: number[] = [];
    /** No RFC822.SIZE stated: fetched one at a time after `take` ({@link fetchUnsized}). */
    const unsized: number[] = [];
    /** Refused from RFC822.SIZE alone — see {@link ChangeBatch.oversize}. Never fetched. */
    const oversize: Array<{ uid: number; size: number }> = [];
    let bytes = 0;
    let deferredBySize = false;
    for (const uid of slice) {
      const size = sizes.get(uid) ?? 0;
      // The hard ceiling is enforced before the body moves, not after. The anti-stall rule admits
      // the first message past the BATCH byte budget, and until this gate a message whose
      // RFC822.SIZE already exceeded `MAX_RAW_MESSAGE_BYTES` was downloaded whole so
      // `normalizeMime` could refuse it — a transfer whose only outcome was known before it
      // started. Refusing here writes the same durable `mime_too_large` row (the caller's
      // obligation, `ChangeBatch.oversize`), so the UID joins the known-set and is size-probed
      // once per build. NOT counted as `truncated`: this message is not deferred, its outcome is
      // decided — marking it backlog would re-kick the mailbox for ever over a message no cycle
      // will admit.
      if (size > MAX_RAW_MESSAGE_BYTES) {
        oversize.push({ uid, size });
        continue;
      }
      // `take.length === 0` is the anti-stall rule: the first message is always admitted past the
      // BATCH budget, so the drain can never wedge on one large-but-storable mail. `continue`,
      // NOT `break` — measured: a `break` made one large message a plug for everything behind it
      // (a production Sent folder held a 26 MB message third in newest-first order; the two ahead
      // dedup'd to existing rows, so every cycle broke on it and never reached the hundreds
      // behind — a first scan that could not finish). Skipping keeps filling the batch with what
      // fits: the pass stays truncated, the unknown set strictly shrinks, and the skipped message
      // is admitted the moment it reaches the front.
      if (size <= 0) { unsized.push(uid); continue; }
      if ((take.length > 0 || budget.allowLargeFirst === false) && bytes + size > budget.bytes) {
        if (this.turn) this.turn.capReason = "bytes";
        truncated = true;
        deferredBySize = true;
        continue;
      }
      take.push(uid);
      bytes += size;
    }
    // A message refused on size still arrives as its header block, so it is listed and routed;
    // only a UID whose block did not come back whole stays the caller's `oversize` obligation.
    const mimeStart = this.turn?.mimeBytes ?? 0;
    const unheaded: typeof oversize = [];
    const headBatch = this.historyBodyUids || Math.max(oversize.length, 1);
    let retained = 0;
    for (let offset = 0; offset < oversize.length;) {
      const memorySlots = Math.floor((budget.bytes - retained) / OVERSIZE_HEAD_MAX_BYTES);
      const byteSlots = this.chargeHistoryMIME
        ? Math.floor(this.historicalImportRemaining() / OVERSIZE_HEAD_MAX_BYTES) : Infinity;
      const count = Math.min(headBatch, memorySlots, byteSlots);
      if (this.historyTimeSpent() || count <= 0) {
        if (memorySlots > 0 && byteSlots <= 0) this.historyLiteralFits(OVERSIZE_HEAD_MAX_BYTES);
        else if (this.turn && memorySlots <= 0) this.turn.capReason = "bytes";
        truncated = true;
        break;
      }
      const asked = oversize.slice(offset, offset + count);
      const heads = await this.readMime(() => this.oversizeHeads(folder, curUidValidity, asked));
      fetched.push(...heads);
      retained += heads.reduce((total, head) => total + head.raw.length, 0);
      const headed = new Set(heads.map((h) => h.uid));
      unheaded.push(...asked.filter((o) => !headed.has(o.uid)));
      offset += asked.length;
    }
    if (take.length === 0 && unsized.length === 0) {
      fetched.sort((a, b) => (dates.get(b.uid) ?? 0) - (dates.get(a.uid) ?? 0) || b.uid - a.uid);
      return { fetched, truncated, unanswered: [], oversize: unheaded,
        budgetSpent: deferredBySize && fetched.length === 0 && unheaded.length === 0 };
    }
    const bodyDeadline = this.readDeadline();
    const unanswered: number[] = [];
    const commandSize = this.historyBodyUids || Math.max(1, take.length);
    for (let offset = 0; offset < take.length;) {
      if (this.historyTimeSpent()) { truncated = true; break; }
      let end = Math.min(take.length, offset + commandSize);
      if (this.chargeHistoryMIME) {
        const allowance = this.historicalImportRemaining();
        let largest = 0;
        for (let i = offset; i < end; i++) {
          largest = Math.max(largest, historySourceLimit(sizes.get(take[i]!) ?? 0));
          if (largest * (i - offset + 1) > allowance) {
            end = Math.max(i, offset + 1);
            break;
          }
        }
      }
      const available = this.chargeHistoryMIME
        ? Math.min(budget.bytes - ((this.turn?.mimeBytes ?? 0) - mimeStart), this.historicalImportRemaining())
        : budget.bytes - fetched.reduce((total, row) => total + row.raw.length, 0);
      const result = await this.readMime(() => this.fetchSized(
        fetched, take.slice(offset, end), sizes, folder, curUidValidity,
        bodyDeadline, messageIds, getKnownMessageIds, available,
        budget.allowLargeFirst !== false && offset === 0 && fetched.length === 0,
        budget.strictBytes === true,
      ));
      unanswered.push(...result.unanswered);
      offset = end;
      if (result.truncated) truncated = true;
    }
    const rest = await this.readMime(() =>
      this.fetchUnsized(fetched, unsized, folder, curUidValidity, budget.bytes, bodyDeadline, budget.allowLargeFirst !== false));
    if (rest.truncated) truncated = true;
    unanswered.push(...rest.unanswered);
    fetched.sort((a, b) => (dates.get(b.uid) ?? 0) - (dates.get(a.uid) ?? 0) || b.uid - a.uid);
    return { fetched, truncated, unanswered, oversize: unheaded, budgetSpent: false };
  }

  /**
   * UNSIZED MESSAGES, ONE `UID FETCH` EACH. Charged at the MIME ceiling inside the sized take, a
   * server stating no RFC822.SIZE gave one message per folder per pass. Each is fetched alone
   * under its own cap ({@link messageOverrunCeiling}), the bytes that ARRIVED are charged against
   * what the pass has left, and the next is asked only while some is left: the pass overshoots
   * by at most one message's cap, the bound the first admission already had. A row the server
   * withholds is re-asked as {@link fetchSized} does; still absent, it is `unanswered`. Every row
   * of a command counts against {@link UNSIZED_COMMAND_CEILING}, rows for another UID included, and
   * the loop stops softly while {@link UNSIZED_FETCH_MARGIN_MS} of the read deadline is left.
   */
  private async fetchUnsized(
    fetched: InternalCreate[], unsized: readonly number[], folder: string, curUidValidity: bigint,
    passBytes: number, deadline: ImapDeadline, allowLargeFirst: boolean,
  ): Promise<{ truncated: boolean; unanswered: number[] }> {
    let spent = fetched.reduce((n, f) => n + f.raw.length, 0);
    const unanswered: number[] = [];
    for (let i = 0; i < unsized.length; i++) {
      const sourceLimit = UNSIZED_HISTORY_LIMIT;
      if (spent >= passBytes || ((!allowLargeFirst || (this.chargeHistoryMIME && spent > 0)) && spent + sourceLimit > passBytes)
        || this.historyTimeSpent() || !this.historyLiteralFits(sourceLimit)) return { truncated: true, unanswered };
      const sourceQuery = this.chargeHistoryMIME ? { start: 0, maxLength: sourceLimit } : true as const;
      /* A SOFT STOP, as date reads stop at DATE_READ_PASS_MS: a read_deadline thrown mid-loop kept
         nothing, so a slow server imported nothing at all. Only this pre-fetch check is soft. */
      if (deadline.remainingMs() < ImapAdapter.UNSIZED_FETCH_MARGIN_MS) return { truncated: true, unanswered };
      const uid = unsized[i]!;
      const asked = new Set([uid]);
      let got = undefined as InternalCreate | undefined;
      let streamed = 0;
      const row = (m: FetchMessageObject, envelope: boolean): void => {
        this.noteMimeRow(m);
        deadline.check(folder);
        const raw = sourceBytes(m);
        const limit = this.chargeHistoryMIME ? sourceLimit - 1 : messageOverrunCeiling(undefined);
        if (raw.length > limit) {
          const because = new ImapBoundExceeded(
            "body_overrun", limit, raw.length, folder,
            { uidValidity: String(curUidValidity), uid: m.uid },
          );
          this.retireConnection(because);
          throw because;
        }
        streamed += raw.length;
        // Counted above; only this letter's own reply, with its bytes, claims the slot.
        if (got === undefined && askedRow(m, asked, "source")) {
          got = {
            folder, uidValidity: curUidValidity, uid, raw,
            seen: hasSeenFlag(m.flags),
            messageId: envelope ? normalizeMessageId(m.envelope?.messageId ?? null) : messageIdFromRaw(raw),
            ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
              ? { internalDate: m.internalDate }
              : {}),
            ...wholeSourceFields(raw, m.bodyStructure),
          };
        }
        const commandLimit = this.chargeHistoryMIME ? sourceLimit : ImapAdapter.UNSIZED_COMMAND_CEILING;
        if (streamed > commandLimit) {
          if (got !== undefined) fetched.push(got);
          const because = new ImapBoundExceeded("body_overrun", commandLimit, streamed, folder,
            got === undefined ? { uidValidity: String(curUidValidity), uid } : undefined);
          this.retireConnection(because);
          throw because;
        }
      };
      for await (const m of this.client.fetch(
        [uid], { uid: true, flags: true, envelope: true, source: sourceQuery, internalDate: true, bodyStructure: true }, { uid: true },
      )) row(m, true);
      streamed = 0;
      if (got === undefined) {
        if (this.historyTimeSpent() || !this.historyLiteralFits(sourceLimit)) return { truncated: true, unanswered };
        for await (const m of this.client.fetch(
          [uid], { uid: true, flags: true, source: sourceQuery, internalDate: true, bodyStructure: true }, { uid: true },
        )) row(m, false);
      }
      streamed = 0;
      if (got === undefined) {
        if (this.historyTimeSpent() || !this.historyLiteralFits(sourceLimit)) return { truncated: true, unanswered };
        if (this.chargeHistoryMIME) {
          for await (const m of this.client.fetch([uid], UNSIZED_HISTORY_LAST_RESORT, { uid: true })) row(m, false);
        } else {
          for await (const m of this.client.fetch([uid], STRUCTURE_FREE_LAST_RESORT, { uid: true })) row(m, false);
        }
      }
      if (got === undefined) { unanswered.push(uid); continue; }
      fetched.push(got);
      spent += got.raw.length;
    }
    return { truncated: false, unanswered };
  }

  /** Fetch only the real headers, BODYSTRUCTURE and non-file MIME parts for a new large letter. */
  private async fetchSlim(
    take: readonly number[], folder: string, curUidValidity: bigint, deadline: ImapDeadline,
    knownMessageIds: ReadonlySet<string>, sizes?: ReadonlyMap<number, number>,
  ): Promise<{ creates: InternalCreate[]; unanswered: number[] }> {
    const asked = new Set(take);
    const metadata = new Map<number, FetchMessageObject>();
    for await (const m of this.client.fetch(
      [...take], { uid: true, flags: true, internalDate: true, bodyStructure: true, headers: true }, { uid: true },
    )) {
      this.noteMimeRow(m);
      deadline.check(folder);
      if (askedRow(m, asked, "headers") && m.bodyStructure) metadata.set(m.uid, m);
    }
    const structures = new Map<number, { structure: MimeStructure; messageId: string }>();
    const requests = new Map<string, number[]>();
    const unanswered: number[] = [];
    for (const uid of take) {
      const m = metadata.get(uid);
      const structure = m === undefined ? undefined : structureOf(m.bodyStructure);
      const id = m?.headers ? messageIdFromRaw(m.headers) : null;
      if (m === undefined || structure === undefined || id === null || knownMessageIds.has(messageIdKey(id))) {
        unanswered.push(uid);
        continue;
      }
      structures.set(uid, { structure, messageId: id });
      const sections = (enumerateSections(structure) ?? []);
      const nestedMessage = (section: string): boolean => sections.some((entry) =>
        entry.kind === "rfc822" && section.startsWith(`${entry.section}.`));
      const requestedSections = sections.flatMap(({ section, node, kind }) => {
        if (nestedMessage(section)) return [];
        if (kind === "rfc822") return [`${section}.HEADER`];
        if (kind !== "leaf") return [];
        const type = node.type.toLowerCase();
        const cid = contentIdOf(node);
        const inline = type.startsWith("image/") && cid !== null
          && (node.size ?? Number.MAX_SAFE_INTEGER) <= IMPORT_INLINE_IMAGE_MAX_BYTES;
        return ((!isFileNode(node) && type.startsWith("text/"))
          || (!isFileNode(node) && (type === "message/delivery-status" || type === "message/disposition-notification"))
          || inline) ? [section] : [];
      });
      const shape = requestedSections.join(",");
      const group = requests.get(shape);
      if (group) group.push(uid);
      else requests.set(shape, [uid]);
    }
    const bodies = new Map<number, Map<string, Buffer>>();
    for (const [shape, uids] of requests) {
      if (shape === "") continue;
      const sections = shape.split(",");
      const group = new Set(uids);
      // BODY.PEEK preserves the transfer encoding needed by both the MIME parser and fp2.
      for await (const m of this.client.fetch(uids, { uid: true, bodyParts: sections }, { uid: true })) {
        this.noteMimeRow(m);
        deadline.check(folder);
        if (!askedRow(m, group, "uid")) continue;
        if (!m.bodyParts) continue;
        const map = bodies.get(m.uid) ?? new Map<string, Buffer>();
        for (const section of sections) {
          const raw = m.bodyParts.get(section.toLowerCase());
          if (raw === undefined) continue;
          if (raw.length > 0 || !map.has(section)) map.set(section, raw);
        }
        bodies.set(m.uid, map);
      }
      for (const uid of uids) {
        if (bodies.get(uid)?.size === sections.length) continue;
        structures.delete(uid);
        unanswered.push(uid);
      }
    }
    const creates: InternalCreate[] = [];
    for (const uid of take) {
      const m = metadata.get(uid);
      const kept = structures.get(uid);
      if (!m || !kept) continue;
      const { structure, messageId } = kept;
      const parts = bodies.get(uid) ?? new Map<string, Buffer>();
      const sections = enumerateSections(structure) ?? [];
      const keptSections = nonFileSections(structure);
      const textParts = sections.filter(({ section, kind, node }) =>
        kind === "leaf" && keptSections.has(section) && node.type.toLowerCase().startsWith("text/"));
      const body = slimSource(m.headers, structure, parts);
      const textForInline = !sections.some(({ node }) => contentIdOf(node) !== null) ? "" : textParts.map(({ section, node }) => {
        const b = parts.get(section); return b === undefined ? "" : decodeTextPart(b, node);
      }).join("\n");
      const attachments = slimAttachments(structure, textForInline, parts);
      creates.push({
        folder, uidValidity: curUidValidity, uid, raw: body,
        rfc822Size: sizes?.get(uid),
        seen: hasSeenFlag(m.flags),
        messageId,
        ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime()) ? { internalDate: m.internalDate } : {}),
        structure, attachments,
        fingerprintV2: messageFingerprintV2({
          headersRaw: wholeHeadBlock(Buffer.isBuffer(m.headers) ? m.headers : Buffer.alloc(0)) ?? Buffer.alloc(0), structure,
          parts: [...parts].filter(([section]) => keptSections.has(section)).map(([section, raw]) => ({
            section,
            contentType: (sections.find((s) => s.section === section)?.node.type ?? ""),
            raw,
          })),
        }),
        useFingerprintV2: true,
      });
    }
    return { creates, unanswered };
  }

  /** The sized take's body fetch, byte-accounted against what each message declared. */
  private async fetchSized(
    fetched: InternalCreate[], take: number[], sizes: ReadonlyMap<number, number>, folder: string,
    curUidValidity: bigint, bodyDeadline: ImapDeadline, messageIds: ReadonlyMap<number, string>,
    getKnownMessageIds: (() => ReadonlySet<string>) | undefined, available: number, first: boolean, strictBytes: boolean,
  ): Promise<{ unanswered: number[]; truncated: boolean }> {

    /**
     * The byte budget above trusts a number the server chose — the literal-length arm. Everything
     * above is bounded against `RFC822.SIZE`, and the fetch below had no byte accounting of its
     * own: a server answering `RFC822.SIZE 1` for two hundred messages and streaming a gigabyte
     * each satisfies every ceiling on paper. So the bytes that ARRIVE are counted — per message
     * against what it declared, in total against what the batch declared — and the loop STOPS at
     * the first crossing. The honest limit, stated: `ImapFlow.fetch` yields a `source` already
     * buffered, so refusing here bounds what is retained and fetched AFTER the liar; it cannot
     * un-buffer the liar itself. {@link IMAP_BODY_OVERRUN_FACTOR} carries the numbers.
     *
     * A batch-total crossing KEEPS the asked rows that arrived, the crossing row included: each is
     * inside its own ceiling. It names a UID only when its command asked for exactly one that did
     * not arrive; otherwise no one message is to blame and none is set aside.
     */
    let wholeTake: number[] = [];
    let truncated = false;
    const slimTake: number[] = [];
    let slimBytes = 0;
    let knownMessageIds: ReadonlySet<string> | undefined;
    for (const uid of take) {
      const id = messageIds.get(uid);
      const size = sizes.get(uid) ?? 0;
      if (!this.gmail && getKnownMessageIds && id && size > SLIM_IMPORT_THRESHOLD_BYTES) {
        knownMessageIds ??= getKnownMessageIds();
        if (!knownMessageIds.has(messageIdKey(id))) {
          const bound = slimBytes + historySourceLimit(size);
          if (!this.historyLiteralFits(bound)) {
            truncated = true;
            continue;
          }
          slimBytes = bound;
          slimTake.push(uid);
          continue;
        }
      }
      // A partial or unusable envelope cannot establish a new identity: read the original.
      wholeTake.push(uid);
    }
    if (slimTake.length > 0 && knownMessageIds) {
      const slim = await this.fetchSlim(slimTake, folder, curUidValidity, bodyDeadline, knownMessageIds, sizes);
      fetched.push(...slim.creates);
      wholeTake.push(...slim.unanswered);
    }
    if (wholeTake.length > 0 && this.historyTimeSpent()) return { unanswered: [], truncated: true };
    let planned = 0;
    let admitted = 0;
    let maxLiteral = 0;
    wholeTake = wholeTake.filter((uid) => {
      const size = sizes.get(uid) ?? 0;
      // Reserve the largest possible literal for every UID because IMAP uses one limit per command.
      const limit = historySourceLimit(size);
      const nextLimit = Math.max(maxLiteral, limit);
      if (this.historyLiteralFits(limit) && (planned + size <= available || (first && planned === 0))
        && (!this.chargeHistoryMIME || (admitted + 1) * nextLimit <= this.historicalImportRemaining())) {
        planned += size;
        maxLiteral = nextLimit;
        admitted++;
        return true;
      }
      truncated = true;
      return false;
    });
    if (truncated && this.turn && this.turn.capReason === "none") this.turn.capReason = "bytes";
    if (wholeTake.length === 0) return { unanswered: [], truncated };
    const declaredTotal = wholeTake.reduce((sum, uid) => sum + (sizes.get(uid) ?? 0), 0);
    const batchCeiling = bodyOverrunCeiling(declaredTotal);
    let streamedBytes = 0;
    let commandBytes = 0;
    let retainedBytes = 0;
    const canKeep = (bytes: number): boolean => {
      if ((this.chargeHistoryMIME || strictBytes) && retainedBytes + bytes > available && !(first && retainedBytes === 0)) {
        truncated = true;
        return false;
      }
      retainedBytes += bytes;
      return true;
    };
    const source = this.chargeHistoryMIME ? { start: 0, maxLength: maxLiteral } : true as const;
    const countLiteral = (uid: number, bytes: number, command: readonly number[]): void => {
      if (!this.chargeHistoryMIME) return;
      commandBytes += bytes;
      if (bytes < maxLiteral && commandBytes <= maxLiteral * command.length) return;
      const site = bytes >= maxLiteral && command.includes(uid) ? { uidValidity: String(curUidValidity), uid } : undefined;
      const limit = site ? maxLiteral - 1 : maxLiteral * command.length;
      const error = new ImapBoundExceeded("body_overrun", limit, site ? bytes : commandBytes, folder, site);
      this.retireConnection(error);
      throw error;
    };
    /** The UIDs a create was made for: the first reply with its bytes wins, nothing else does. */
    const answered = new Set<number>();
    const asked = new Set(wholeTake);
    // Reuse the Message-ID from this epoch's listing when every requested UID supplied it.
    const needEnvelope = wholeTake.some((uid) => !messageIds.has(uid));

    for await (const m of this.client.fetch(
      wholeTake,
      { uid: true, flags: true, envelope: needEnvelope, source, internalDate: true, bodyStructure: true },
      { uid: true },
    )) {
      const literalBytes = this.noteMimeRow(m);
      bodyDeadline.check(folder);
      const arrived = sourceBytes(m).length;
      countLiteral(m.uid, literalBytes, wholeTake);
      const declared = sizes.get(m.uid);
      // Throwing out of a `for await` leaves the FETCH outstanding — see `retireConnection`.
      if (arrived > messageOverrunCeiling(declared)) {
        const because = new ImapBoundExceeded(
          "body_overrun", messageOverrunCeiling(declared), arrived, folder,
          { uidValidity: String(curUidValidity), uid: m.uid },
        );
        this.retireConnection(because);
        throw because;
      }
      streamedBytes += arrived;
      // Counted above. Another session's flag change, a row for a UID nobody asked, or a second
      // reply is no create: an empty one took the letter's place for good. Kept before the total
      // is checked, so a crossing keeps the row that crossed.
      const first = askedRow(m, asked, "source") && !answered.has(m.uid);
      if (first) answered.add(m.uid);
      if (first && canKeep(arrived)) fetched.push({
        folder, uidValidity: curUidValidity, uid: m.uid,
        raw: sourceBytes(m),
        rfc822Size: declared,
        seen: hasSeenFlag(m.flags),
        messageId: messageIds.get(m.uid) ?? normalizeMessageId(m.envelope?.messageId ?? null),
        // The fetch already asks for `internalDate` (it is in the field list above, for the
        // ordering key); this carries it to the pipeline instead of discarding it. Guarded on the
        // instance and on validity because a server may answer without one, or with garbage. An
        // omitted or invalid value means the backlog cutoff does not engage for that message and
        // it is HELD at the consent gate like fresh mail — the pipeline no longer falls back to
        // the sender-written `Date:` header (a security review showed a backdated header kept a
        // stranger's mail in-folder), so a server that cannot vouch for a receive time screens
        // more, never admits more.
        ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
          ? { internalDate: m.internalDate }
          : {}),
        ...wholeSourceFields(sourceBytes(m), m.bodyStructure, declared),
      });
      if (streamedBytes > batchCeiling) {
        const because = new ImapBoundExceeded("body_overrun", batchCeiling, streamedBytes, folder,
          wholeTake.length === 1 && !answered.has(wholeTake[0]!) ? { uidValidity: String(curUidValidity), uid: wholeTake[0]! } : undefined);
        this.retireConnection(because);
        throw because;
      }
      /**
       * Not `dates.set(...)` here, though the body fetch carries both fields. Every UID in `take`
       * came out of `arrivalDatesFor`, so its key is already cached — and writing it again would
       * OVERWRITE the value the selection was made with, so if the two ever disagreed the page
       * would be emitted in a different order from the one it was chosen in. They cannot disagree
       * against a real server, which is exactly why the hazard would never show in production; a
       * test fake answering the two fetches differently is what caught it.
       */
    }

    /**
     * Sorted again, after the fetch, and this is not redundant. `ImapFlow.fetch` yields in the
     * order the SERVER streams — ascending sequence number — not the order the UIDs were asked
     * for. Selecting `take` newest-first bought the right two hundred messages and then handed
     * them over oldest-first; this array is committed in order and each commit allocates the next
     * `change_log.seq`, so the client received each page of its own mailbox backwards. Found by a
     * test expecting emitted order to match requested order on a batch of identical dates — it
     * failed against the original code too.
     */
    // The server may answer with fewer messages than asked — RFC 3501 allows it, no error, no
    // per-UID signal. `fetchByUid` derives its `absent` set by subtraction for that reason; this
    // function read a short answer as complete, so a withheld UID left no create, no
    // `hasBacklog`, no ledger row, while the cursor published `mb.uidNext` as though the folder
    // had drained. Not hypothetical: iCloud cannot serialize an ENVELOPE for a quoted-string
    // `Message-ID` and omits the row — measured live, one folder imported ZERO mail while its
    // cursor read complete. So ask again WITHOUT the field the server cannot produce: the
    // envelope is wanted for one value, the Message-ID, and the raw source carries it. A UID
    // still absent after that is returned to the caller, which must record it durably BEFORE the
    // cursor crosses it (`ChangeBatch.unanswered`).
    const withheld = wholeTake.filter((u) => !answered.has(u));
    let unanswered: number[] = [];
    if (withheld.length > 0) {
      const canRetry = (uids: readonly number[]): boolean => !this.historyTimeSpent()
        && this.historyLiteralFits(uids.length * maxLiteral);
      if (!canRetry(withheld)) return { unanswered: [], truncated: true };
      const again = new Set(withheld);
      const retried = (m: FetchMessageObject, command: readonly number[]): void => {
        // ── THE RETRY IS A BODY FETCH TOO, AND IT WAS THE HOLE IN THE ACCOUNTING ────────────
        //
        // The byte accounting above was applied to the FIRST body fetch only, which left the
        // cleanest bypass in the slice: a server declares a tiny `RFC822.SIZE`, OMITS the row from
        // the first fetch — the exact iCloud behaviour this retry exists for, so it is a shape the
        // adapter already expects rather than a contrived one — and then returns an arbitrarily
        // large body here, past every size ceiling. Same per-message and batch-total rules, same
        // clock, for both retries.
        const literalBytes = this.noteMimeRow(m);
        bodyDeadline.check(folder);
        const arrivedRetry = sourceBytes(m).length;
        countLiteral(m.uid, literalBytes, command);
        const declaredRetry = sizes.get(m.uid);
        if (arrivedRetry > messageOverrunCeiling(declaredRetry)) {
          const becauseRetry = new ImapBoundExceeded(
            "body_overrun", messageOverrunCeiling(declaredRetry), arrivedRetry, folder,
            { uidValidity: String(curUidValidity), uid: m.uid },
          );
          this.retireConnection(becauseRetry);
          throw becauseRetry;
        }
        streamedBytes += arrivedRetry;
        // The first fetch's rule: only a withheld letter's own reply, with its bytes, once.
        if (askedRow(m, again, "source") && !answered.has(m.uid)) {
          const raw = sourceBytes(m);
          answered.add(m.uid);
          if (canKeep(arrivedRetry)) fetched.push({
            folder, uidValidity: curUidValidity, uid: m.uid,
            raw,
            rfc822Size: declaredRetry,
            seen: hasSeenFlag(m.flags),
            // From the RAW HEADERS, because the envelope is the field this retry exists to avoid.
            messageId: messageIdFromRaw(raw),
            ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
              ? { internalDate: m.internalDate }
              : {}),
            ...wholeSourceFields(raw, m.bodyStructure, declaredRetry),
          });
        }
        if (streamedBytes > batchCeiling) {
          const becauseBatch = new ImapBoundExceeded("body_overrun", batchCeiling, streamedBytes, folder,
            command.length === 1 && !answered.has(command[0]!) ? { uidValidity: String(curUidValidity), uid: command[0]! } : undefined);
          this.retireConnection(becauseBatch);
          throw becauseBatch;
        }
      };
      commandBytes = 0;
      for await (const m of this.client.fetch(
        withheld,
        { uid: true, flags: true, source, internalDate: true, bodyStructure: true },
        { uid: true },
      )) retried(m, withheld);
      const bare = withheld.filter((u) => !answered.has(u));
      if (bare.length > 0) {
        if (!canRetry(bare)) return { unanswered: [], truncated: true };
        commandBytes = 0;
        if (this.chargeHistoryMIME) {
          for await (const m of this.client.fetch(
            bare, sizedHistoryLastResort(maxLiteral), { uid: true },
          )) retried(m, bare);
        } else {
          for await (const m of this.client.fetch(bare, STRUCTURE_FREE_LAST_RESORT, { uid: true })) retried(m, bare);
        }
      }
      unanswered = withheld.filter((u) => !answered.has(u));
    }
    return { unanswered, truncated };
  }

  /**
   * The header block of each message refused on size, in ONE command inside the caller's lock.
   * The partial fetch caps what an honest server sends; a server sending more past it is retired
   * like a body overrun. A block that did not arrive whole is left out (see
   * {@link OVERSIZE_HEAD_MAX_BYTES}). No body is ever named here: BODY.PEEK[HEADER] only.
   */
  private async oversizeHeads(
    folder: string, curUidValidity: bigint, refused: ReadonlyArray<{ uid: number; size: number }>,
  ): Promise<InternalCreate[]> {
    if (refused.length === 0) return [];
    const sizeOf = new Map(refused.map((o) => [o.uid, o.size]));
    const heads: InternalCreate[] = [];
    const answered = new Set<number>();
    let streamed = 0;
    const deadline = this.readDeadline();
    for await (const m of this.client.fetch(
      refused.map((o) => o.uid),
      {
        uid: true, flags: true, internalDate: true,
        bodyParts: [{ key: "header", start: 0, maxLength: OVERSIZE_HEAD_MAX_BYTES }],
      },
      { uid: true },
    )) {
      streamed += this.noteMimeRow(m);
      deadline.check(folder);
      const literal = m.headers ?? m.bodyParts?.get("header");
      const arrived = Buffer.isBuffer(literal) ? literal : Buffer.alloc(0);
      const commandLimit = refused.length * OVERSIZE_HEAD_MAX_BYTES;
      if (arrived.length > OVERSIZE_HEAD_MAX_BYTES || streamed > commandLimit) {
        const because = new ImapBoundExceeded(
          "body_overrun", arrived.length > OVERSIZE_HEAD_MAX_BYTES ? OVERSIZE_HEAD_MAX_BYTES : commandLimit,
          arrived.length > OVERSIZE_HEAD_MAX_BYTES ? arrived.length : streamed, folder,
          sizeOf.has(m.uid) ? { uidValidity: String(curUidValidity), uid: m.uid } : undefined,
        );
        this.retireConnection(because);
        throw because;
      }
      const head = wholeHeadBlock(arrived);
      const size = sizeOf.get(m.uid);
      if (head === null || size === undefined || answered.has(m.uid)) continue;
      answered.add(m.uid);
      heads.push({
        folder, uidValidity: curUidValidity, uid: m.uid, raw: head,
        seen: hasSeenFlag(m.flags),
        messageId: messageIdFromRaw(head),
        oversizeBytes: size,
        ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
          ? { internalDate: m.internalDate }
          : {}),
      });
    }
    return heads;
  }

  /**
   * The folders one `changesSince` pass reads: the frozen six, the mailbox's own Sent folder, the
   * provider's own Junk folder, and the customer's own folders LAST. `sent` is null on a server with
   * no Sent folder, and dropped
   * when it collides with a watched folder — a Sent path resolving to `INBOX` must be read once
   * and must not tag INBOX creates own-authored. Passive folders last is the cost answer: one
   * budget spent in this order, so fifteen years of archives cannot delay this cycle's inbound
   * mail — they drain through `hasBacklog` re-kicks. Sent is re-filtered here, not only at
   * discovery: `learnPassiveFolders` runs before the name fallback, so its field is a candidate
   * list and this is the authority.
   */
  private async foldersToScan(afresh = false): Promise<{
    folders: string[];
    organizerFoldersSkipped: boolean;
    sent: string | null;
    junk: string | null;
    passive: ReadonlySet<string>;
    /** Canonical path → the STATUS the server volunteered this pass. Empty without LIST-STATUS. */
    status: ReadonlyMap<string, FolderStatus>;
    /** What the last answered LIST named; `null` when none has, or when this pass's own refresh failed. */
    listed: ReadonlySet<string> | null;
    /** The server path selected while the LIST ran: its STATUS may be of an older view (RFC 3501 §6.3.10). */
    selected: string | null;
  }> {
    const resolved = await this.findSentForScan();
    const watched = new Set<string>(WATCHED_FOLDERS);
    const sent = resolved && !watched.has(resolved) ? resolved : null;
    const junk = this.scanJunkFolder && !watched.has(this.scanJunkFolder) && this.scanJunkFolder !== sent
      ? this.scanJunkFolder : null;
    // The LIST is per-cycle when the server can answer it in one command. With RFC 5819
    // LIST-STATUS the server returns every folder's UIDNEXT/MESSAGES/HIGHESTMODSEQ inside the
    // LIST, so asking every cycle costs one command and buys the `unchangedPassive` skip — what
    // keeps a 110-folder mailbox from paying 110 SELECTs to learn nothing happened; both
    // production providers advertise it. Without it, imapflow issues a STATUS per listed folder
    // to satisfy `statusQuery` — 137 commands where the point was saving round trips — so the
    // query is not sent and the LIST falls back to once per {@link PASSIVE_RELIST_CYCLES} passes.
    // Correct either way; only the cost differs.
    const wantStatus = this.client.capabilities?.has?.("LIST-STATUS") ?? false;
    // `passiveCycle > 0` so the FIRST pass adds no LIST: `connect()` has just done one and this
    // would be a second command for a byte-identical answer. Two Sent-folder tests count LISTs
    // exactly and would go red on the difference, which is the right thing for them to do — a
    // per-cycle LIST on every connection in the fleet is what the memoisation exists to avoid.
    const stale = afresh || (this.passiveCycle > 0
      && (this.passiveCycle % ImapAdapter.PASSIVE_RELIST_CYCLES === 0
        || (this.folderSkip !== undefined
          && this.folderSkip.now() - this.passiveListedAt >= FOLDER_SWEEP_MS)));
    this.passiveCycle++;
    // A refresh this pass asked for and did not get: the cached inventory still drives the scan,
    // but no absence is read from it — a LIST that errors retires nothing.
    let refreshFailed = false;
    const selected = this.client.mailbox ? this.client.mailbox.path : null;
    if (this.passiveFolders === null || wantStatus || stale) {
      try {
        this.learnPassiveFolders(await this.listBounded(
          wantStatus
            ? {
              statusQuery: {
                messages: true, uidNext: true, highestModseq: true, uidValidity: true,
              },
            }
            : undefined,
        ));
        if (wantStatus) this.passiveStatusPass = this.passiveCycle;
      } catch (err) {
        // ── A CEILING BREACH IS NOT "ONE BAD COMMAND" ────────────────────────────────────────
        //
        // This arm exists so a transient LIST failure costs the refresh and nothing else. A
        // {@link ImapBoundExceeded} is the opposite kind of event: the server answered, and the
        // answer was past a ceiling this mailbox's cycle is not allowed to pay. Swallowed here it
        // would be re-paid every cycle for ever, and on the FIRST pass (`passiveFolders === null`)
        // the `??= []` below would additionally drop every customer folder out of the scan
        // silently — a hostile LIST rendered as "you have no folders". So it propagates and
        // fails this mailbox's cycle, which is the whole isolation story (`imap-bounds.ts`).
        // A lost connection fails the cycle too: the cached inventory would read as a complete pass.
        if (err instanceof ImapBoundExceeded || this.lostConnection(err)
          || (this.firstImportPending && isProviderRefusal(err))) throw err;
        // A LIST that fails costs the refresh and nothing else: keep the inventory we have rather
        // than dropping every customer folder out of the scan on one bad command.
        this.passiveFolders ??= [];
        refreshFailed = true;
      }
    }
    const passive = (this.passiveFolders ?? []).filter(
      (f) => !watched.has(f) && f !== sent && f !== resolved && f !== junk,
    );
    const organizerFoldersNeedCheck = this.organizerFoldersNeedCheck();
    const own = OHMAIL_FOLDERS.filter((folder) => !this.absentOwnFolders.has(folder) && this.retryOrganizerFolder(folder)
      && (!organizerFoldersNeedCheck || this.createdOwnFolders.has(folder)
        || this.listedOwnFolders.has(folder)));
    return {
      folders: ["INBOX", ...own, ...(sent ? [sent] : []), ...(junk ? [junk] : []), ...passive],
      // A server refusing organizer folders can also hide a destination from LIST.
      organizerFoldersSkipped: organizerFoldersNeedCheck && own.length < OHMAIL_FOLDERS.length,
      sent,
      junk,
      passive: new Set(passive),
      status: this.passiveStatusPass === this.passiveCycle ? this.passiveStatus : new Map(),
      listed: refreshFailed ? null : this.listedPaths,
      selected,
    };
  }

  /**
   * Is this PASSIVE folder provably unchanged — may the pass skip the SELECT? An agreeing EPOCH and
   * three equalities, all needed, failing CLOSED (any missing field reads normally):
   * `highestModseq` — no flag change, no arrival (RFC 7162 §3.1); `uidNext` — no arrival, kept
   * because iCloud's CHANGEDSINCE is inert; `messages` (EXISTS) — the expunge half, since CONDSTORE
   * does not raise HIGHESTMODSEQ for an EXPUNGE. All three are counters INSIDE an epoch: a folder
   * deleted and recreated can match every one while holding different mail, so the cursor's
   * UIDVALIDITY must agree with the one the server states NOW, read back from this STATUS and never
   * derived. Passive folders only — INBOX and the organized five.
   */
  private unchangedPassive(
    status: FolderStatus | undefined, prev: FolderCursor | undefined, condstore: boolean,
  ): boolean {
    if (!condstore || !status || !prev) return false;
    if (prev.highestModseq === "0" || prev.uidNext === 0) return false;
    if (status.highestModseq === undefined || status.uidNext === undefined) return false;
    if (status.messages === undefined) return false;
    // `uidNext` IS a remembered uid — the next number this folder will issue — so the cursor's
    // whole known-set stands or falls with it. Fail-closed: only a proved agreement skips.
    const epochs = uidRefsAtEpoch(
      [{ epoch: epochOf(prev.uidValidity), uid: prev.uidNext }], epochOf(status.uidValidity),
    );
    if (epochs !== "usable") return false;
    return String(status.highestModseq) === prev.highestModseq
      && Number(status.uidNext) === prev.uidNext
      && Number(status.messages) === prev.known.length;
  }

  /**
   * May this pass skip the folder's UID enumeration (with CONDSTORE, its flag read too)? Only when
   * the last full read found nothing, within {@link IMAP_QUIET_FULL_READ_MS}, and this SELECT repeats its UIDVALIDITY,
   * UIDNEXT, EXISTS and (CONDSTORE) HIGHESTMODSEQ, while the caller hands back the cursor that read
   * published and the same known-set and set-aside. Any missing key reads the folder (fail closed).
   */
  private provedQuiet(
    folder: string, mb: Pick<MailboxObject, "uidValidity" | "uidNext" | "exists" | "highestModseq">,
    prev: FolderCursor | undefined, condstore: boolean, print: string,
  ): boolean {
    const q = this.quietReads.get(folder);
    if (!q || !prev) return false;
    if (this.now() - q.atMs >= IMAP_QUIET_FULL_READ_MS) return false;
    if (!sameEpoch(epochOf(prev.uidValidity), epochOf(q.cursor.uidValidity)) || prev.uidNext !== q.cursor.uidNext
      || prev.highestModseq !== q.cursor.highestModseq || print !== q.print) return false;
    // The remembered UIDNEXT, like every remembered uid, stands only under the epoch now stated.
    const atEpoch = uidRefsAtEpoch([{ epoch: epochOf(q.uidValidity), uid: q.uidNext }], epochOf(mb.uidValidity));
    if (atEpoch !== "usable") return false;
    if (typeof mb.uidNext !== "number" || mb.uidNext !== q.uidNext) return false;
    if (typeof mb.exists !== "number" || mb.exists !== q.exists) return false;
    if (!condstore) return true;
    return mb.highestModseq != null && String(mb.highestModseq) === q.modseq;
  }

  /**
   * Does the server itself state this remembered folder does not exist? One STATUS by name; only
   * an answer {@link statesMailboxNonexistent} reads as that statement is a yes. Found, refused,
   * or a NO naming another cause keeps the folder's rows. A deadline is a breach and fails the
   * pass, which keeps them too.
   */
  private async folderStatedGone(path: string): Promise<boolean> {
    try {
      await this.bounded(this.client.status(path, { messages: true }), path);
      return false;
    } catch (err) {
      if (err instanceof ImapBoundExceeded) throw err;
      return statesMailboxNonexistent(err);
    }
  }

  /**
   * The Message-IDs the OPEN folder holds now, or `null` when the answer is not whole: every UID
   * the enumeration saw must answer, or a letter reads as gone for want of a row. One header-field
   * FETCH, under the enumeration's count ceiling, a byte ceiling per UID and the read clock.
   */
  private async messageIdsHeld(folder: string, uids: ReadonlySet<number>): Promise<Set<string> | null> {
    if (uids.size === 0) return new Set();
    const { items } = await boundedFetch(
      this.client.fetch("1:*", { uid: true, headers: ["message-id"] }) as AsyncIterable<FetchMessageObject>,
      {
        max: IMAP_ENUM_MAX_UIDS, bound: "enumerate_uids", deadline: this.readDeadline(), folder,
        bytes: { max: uids.size * MESSAGE_ID_FIELD_MAX_BYTES, of: (m) => m.headers?.length ?? 0 },
        onAbandon: (_notify, because) => this.retireConnection(because),
        // Counted above; a row without the header (a flag change) answers for no letter.
        map: (m) => (askedRow(m, ANY_UID, "headers") ? { uid: m.uid, id: messageIdFromRaw(m.headers as Buffer) } : null),
      },
    );
    const rows = items.filter((r): r is { uid: number; id: string | null } => r !== null);
    const answered = new Set(rows.map((r) => r.uid));
    for (const u of uids) if (!answered.has(u)) return null;
    return new Set(rows.flatMap((r) => (r.id === null ? [] : [messageIdKey(r.id)])));
  }

  /**
   * The pass has a wall-clock budget — the per-mailbox time budget, the TIME arm of the
   * server-value ceilings. A per-read ceiling ({@link IMAP_READ_DEADLINE_MS}) bounds one command,
   * and a pass issues a dozen: each stopping just short of the per-read ceiling is a cycle
   * measured in hours, so the pass carries {@link IMAP_CYCLE_DEADLINE_MS} and every read takes
   * the earlier of the two. Placed here rather than in the worker's scheduler: this method is
   * where the pass begins and ends, so the budget needs a clock and a check, while the scheduler
   * would need rebuilding. `finally`, not a trailing assignment: a pass that throws must still
   * clear the budget, or the next pass inherits an expired clock and refuses instantly.
   */
  async changesSince(cursor: ImapCursor, asked?: ChangeBudget): Promise<ChangeBatch> {
    this.assertUsable();
    const started = this.now();
    this.historyTurnStarted = started;
    this.pace?.touch(started);
    this.exchangeMembership.prune(started);
    const turn = asked?.diagnostics ?? newImapTurnDiagnostics();
    if (this.nextTurnQueuedAt !== undefined) turn.queueWaitMs = Math.max(0, started - this.nextTurnQueuedAt);
    this.nextTurnQueuedAt = undefined;
    this.turn = turn;
    let backlog = false;
    this.cycleDeadline = ImapDeadline.in(
      IMAP_CYCLE_DEADLINE_MS, "cycle_deadline", () => this.now(),
    );
    try {
      if (this.historyWait() > 0) {
        turn.capReason = "cooldown";
        turn.cooldownMs = this.historyWait();
        throw this.historyCooldownError();
      }
      const batch = await this.changesSinceInner(cursor, asked);
      backlog = batch.hasBacklog === true && batch.scanFailure === undefined;
      return batch;
    } catch (err) {
      if (err instanceof ImapBoundExceeded) turn.capReason = "read_bound";
      if (turn.capReason !== "cooldown") this.noteHistoryRefusal(err);
      throw turn.providerRefusal ? this.historyCooldownError() : err;
    } finally {
      this.settlingHistoryTurn = true;
      try {
        if (turn.providerRefusal) await this.persistHistoryRefusal();
      } finally {
        try {
          await this.settleHistoryBytes();
          await this.settleGenericHistoryBytes();
        } finally {
          this.armHistoryWake();
          await this.finishHistoryTurn(asked, turn, started, backlog);
        }
      }
    }
  }

  private async finishHistoryTurn(
    asked: ChangeBudget | undefined, turn: ImapTurnDiagnostics, started: number, backlog: boolean,
  ): Promise<void> {
    this.turn = undefined;
    this.settlingHistoryTurn = false;
    this.cycleDeadline = undefined;
    this.historyDeadline = Infinity;
    this.historyBodyUids = 0;
    this.chargeHistoryMIME = false;
    if (!asked?.diagnostics) {
      await this.recordSyncTurn(this.now() - started, turn, backlog, asked?.exchangeHistoryTargetMs);
      try { this.opts.log?.("imap_read_turn", { ...turn }); } catch { /* diagnostics are optional */ }
    }
  }

  /** The sync host can include database time when it reports a completed turn. */
  async recordSyncTurn(
    elapsed: number, turn: ImapTurnDiagnostics, backlog: boolean, exchangeTargetMs?: number,
  ): Promise<void> {
    if (backlog) this.nextTurnQueuedAt ??= this.now();
    if (!this.pace || !turn.history || turn.providerRefusal || turn.capReason === "daily_bytes") return;
    const before = this.pace.rate;
    // A hard deadline retires the connection. Take the cut now so a replacement keeps it.
    if (turn.capReason === "read_bound") this.pace.reduceRate();
    else this.pace.recordTurn(elapsed, this.exchangeHistoryTarget(exchangeTargetMs));
    const rate = this.pace.rate;
    if (!this.historyStore || rate === before) return;
    const now = this.now();
    try {
      await this.historyStore.update((state) => {
        const pace = new HistoryPace(now, state);
        if (rate < before) pace.rate = Math.min(pace.rate, rate);
        else if (pace.rate === before) pace.rate = rate;
        return pace.snapshot(now);
      });
    } catch {
      try { this.opts.log?.("imap_history_pace_write_failed", { rate }); } catch { /* diagnostics are optional */ }
    }
  }

  private exchangeHistoryTarget(targetMs: number | undefined): number | undefined {
    return targetMs !== undefined && this.exchangeHistoryLimit() !== undefined
      ? Math.min(targetMs, IMAP_CYCLE_DEADLINE_MS) : undefined;
  }

  private noteHistoryRefusal(err: unknown): boolean {
    const refusal = providerRefusal(err);
    if (!refusal || !this.turn || !this.pace) return false;
    if (!this.turn.providerRefusal) this.pace.reduceRate();
    this.pace.cooldownUntil = Math.max(this.pace.cooldownUntil, this.now() + refusal.wait);
    this.turn.providerRefusal = true;
    this.turn.cooldownMs = this.historyWait();
    return true;
  }

  private historyTimeSpent(): boolean {
    if (this.now() < this.historyDeadline && !this.turn?.providerRefusal) return false;
    if (this.turn) this.turn.capReason = this.turn.providerRefusal ? "cooldown" : "time";
    return true;
  }

  private noteMimeRow(row: FetchMessageObject): number {
    let bytes = sourceBytes(row).length + (row.headers?.length ?? 0);
    for (const literal of row.bodyParts?.values() ?? []) bytes += literal.length;
    if (this.turn) this.turn.mimeBytes += bytes;
    if (this.chargeHistoryMIME) this.accountHistoricalImport(bytes);
    return bytes;
  }

  private async readMime<T>(read: () => Promise<T>): Promise<T> {
    const started = this.now();
    try {
      return await read();
    } finally {
      if (this.turn) this.turn.mimeMs += this.now() - started;
    }
  }

  /**
   * Order trial bodies by the provider's receive time before spending the shared fetch budget.
   * Membership and metadata are bounded independently of the UID span. An incomplete metadata
   * turn keeps its index and waits to compare the next page before admitting any bodies.
   */
  private async newestTrialLetters(
    folders: readonly string[], stored: ReadonlyMap<string, FolderCursor>, cursor: ImapCursor,
    limit: number, select: (folder: string) => Promise<{ lock: { release(): void } }>, bodyUids = 0,
  ): Promise<TrialHistoryLetter[] | null | undefined> {
    let top: TrialHistoryLetter[] = [];
    let remainingRows = IMAP_ENUM_MAX_UIDS;
    for (const folder of folders) {
      if (this.dateLookupSpent()) return null;
      let lock: { release(): void };
      try {
        ({ lock } = await select(folder));
      } catch (err) {
        // Before consent a reader has no organizer folders. Leave confirmed absences to the normal scan.
        if (lockListConfirmedMissing(err) && !isProviderRefusal(err)
          && (OHMAIL_FOLDERS as readonly string[]).includes(folder)
          && !this.listedOwnFolders.has(folder) && !this.createdOwnFolders.has(folder)
          && !epochOf(stored.get(folder)?.uidValidity).known) continue;
        throw err;
      }
      try {
        const mailbox = this.client.mailbox;
        if (!mailbox || !epochOf(mailbox.uidValidity).known || mailbox.exists > remainingRows
          || !Number.isSafeInteger(mailbox.uidNext) || mailbox.uidNext < 1) return undefined;
        const { uidValidity, uidNext, exists } = mailbox;
        const epoch = String(uidValidity);
        remainingRows -= exists;
        let index = this.trialHistory.get(folder);
        if (!index || !sameEpoch(epochOf(index.epoch), epochOf(epoch)) || index.uidNext !== uidNext || index.exists !== exists) {
          let uids: number[] | undefined;
          if (index && sameEpoch(epochOf(index.epoch), epochOf(epoch)) && index.uidNext < uidNext && index.exists <= exists
            && uidNext - index.uidNext <= IMAP_ENUM_MAX_UIDS) {
            const added = await this.enumerateUidWindow(index.uidNext, uidNext - 1, folder);
            if (index.exists + added.length === exists) uids = [...index.uids, ...added];
          }
          uids ??= await this.enumerateUids(folder);
          if (uids.length !== exists || mailbox.uidNext !== uidNext || mailbox.exists !== exists
            || uids.some((uid) => uid >= uidNext)) return null;
          index = { epoch, uidNext, exists, uids };
          this.trialHistory.set(folder, index);
        }
        const metadata = this.dateCache.get(folder);
        const dates = index.ordered && metadata && sameEpoch(epochOf(metadata.uidValidity), epochOf(epoch)) ? metadata.dates
          : (await this.arrivalDatesFor(folder, uidValidity, index.uids, index.uids.length, undefined, false, bodyUids)).dates;
        if (!index.ordered) {
          if (index.uids.some((uid) => !dates.has(uid))) return null;
          index.ordered = orderCandidates(index.uids, dates);
        }
        const prev = stored.get(folder);
        const known = new Set(sameEpoch(epochOf(prev?.uidValidity), epochOf(epoch)) ? prev?.known.map((row) => row.uid) : []);
        for (const site of cursor.setAside ?? []) {
          if (site.folder === folder && sameEpoch(epochOf(site.uidValidity), epochOf(epoch))) known.add(site.uid);
        }
        const readPages = new Set<number>();
        const found: TrialHistoryLetter[] = [];
        const windows = cursor.knownWindows;
        for (const uid of index.ordered) {
          if (known.has(uid)) continue;
          if (windows) {
            const from = 1 + Math.floor((uid - 1) / windows.rows) * windows.rows;
            if (!readPages.has(from)) {
              const page = await windows.read(folder, epoch, from, from + windows.rows - 1);
              try {
                for (const row of page.rows) known.add(row.uid);
              } finally { page.release(); }
              readPages.add(from);
            }
            if (known.has(uid)) continue;
          }
          found.push({ folder, uid, at: dates.get(uid) ?? 0 });
          if (found.length >= limit) break;
        }
        top = [...top, ...found].sort((a, b) => b.at - a.at || b.uid - a.uid || a.folder.localeCompare(b.folder)).slice(0, limit);
      } finally { lock.release(); }
    }
    return top;
  }

  private settledTrialPrefix(
    ranked: readonly TrialHistoryLetter[],
    creates: readonly InternalCreate[],
    unanswered: readonly { folder: string; uid: number }[],
    oversize: readonly { folder: string; uid: number }[],
  ): InternalCreate[] {
    const key = (row: { folder: string; uid: number }) => JSON.stringify([row.folder, row.uid]);
    const fetched = new Map(creates.map((row) => [key(row), row]));
    const refused = new Set([...unanswered, ...oversize].map(key));
    const prefix: InternalCreate[] = [];
    for (const letter of ranked) {
      const id = key(letter);
      const row = fetched.get(id);
      if (row) prefix.push(row);
      else if (!refused.has(id)) break;
    }
    return prefix;
  }

  /** A wake is evidence of possible arrivals only. Never infer deletions or
   * advance a cursor from a subset of the live UIDs. The full walk will see
   * the committed locators and skip their bodies, even after a restart. */
  private async inboxArrivals(cursor: ImapCursor, asked: ChangeBudget): Promise<ChangeBatch> {
    const folder = "INBOX";
    const path = this.toServerPath(folder);
    const prev = usableFolderCursor(cursor.folders[folder]);
    const batch: ChangeBatch = {
      creates: [], moves: [], flagChanges: [], deletes: [], newCursor: { folders: {} }, hasBacklog: true,
    };
    const selected = this.client.mailbox && this.client.mailbox.path === path;
    const lock = await this.bounded(this.client.getMailboxLock(path));
    try {
      // A lock on an already selected mailbox can reuse a stale UIDNEXT.
      if (selected) await this.bounded(this.client.mailboxOpen(path), folder);
      const mb = this.client.mailbox;
      if (!mb || !prev || !sameEpoch(epochOf(prev.uidValidity), epochOf(mb.uidValidity))) return batch;
      const next = mb.uidNext;
      const epoch = String(mb.uidValidity);
      if (!Number.isSafeInteger(next) || next < 1) return batch;
      const walk = this.lastInboxWalk;
      const floor = prev.uidNext || (walk && sameEpoch(epochOf(walk.uidValidity), epochOf(epoch)) ? walk.uidNext : 0);
      if (!Number.isSafeInteger(floor) || floor < 1 || floor > next) return batch;
      this.lastInboxSeen = { uidValidity: epoch, uidNext: next };
      if (floor === next) return { ...batch, hasBacklog: false };

      const width = Math.min(4096, cursor.knownWindows?.rows ?? 4096);
      const from = Math.max(floor, next - width);
      const uids = await this.enumerateUidWindow(from, next - 1, folder);
      const page = await cursor.knownWindows?.read(folder, epoch, from, next - 1);
      const known = new Set<number>();
      try {
        for (const row of page?.rows ?? prev.known) if (row.uid >= from) known.add(row.uid);
      } finally { page?.release(); }
      for (const site of cursor.setAside ?? []) {
        if (site.folder === folder && sameEpoch(epochOf(site.uidValidity), epochOf(epoch))) known.add(site.uid);
      }
      const unseen = uids.filter((uid) => !known.has(uid));
      const cap = this.opts.maxBatchMessages ?? DEFAULT_SYNC_BATCH_MAX_MESSAGES;
      const read = await this.fetchCappedKeeping(unseen, folder, mb.uidValidity, {
        messages: Math.min(16, cap, asked.messages ?? cap),
        bytes: this.opts.maxBatchBytes ?? DEFAULT_SYNC_BATCH_MAX_BYTES, allowLargeFirst: true,
      });
      batch.creates = this.createChanges(read.fetched);
      if (read.overrun) {
        const breach = read.overrun;
        batch.overrun = breach.site ? { folder, ...breach.site, breach } : { folder, breach };
      }
      batch.hasBacklog = from > floor || read.truncated || read.budgetSpent || read.unanswered.length > 0
        || read.oversize.length > 0 || read.overrun !== undefined;
      return batch;
    } finally {
      lock.release();
    }
  }

  private async changesSinceInner(cursor: ImapCursor, asked?: ChangeBudget): Promise<ChangeBatch> {
    const caps = await this.capabilities();
    if (asked?.inboxOnly) return this.inboxArrivals(cursor, asked);
    const providerPolicy = historyPolicy(this.config.host, caps.condstore);
    // Gmail also uses this path on hosts that do not distinguish polls from wakes.
    const policy = this.gmail || asked?.startHistorySweep !== undefined
      ? providerPolicy : undefined;
    // ── THE PERSISTED CURSOR IS VALIDATED HERE, NEVER TRUSTED FROM ITS TYPE ─────────────────
    //
    // `ImapCursor` says `known` is always present; the STORED value is JSON written by another
    // build, hand-edited, or partial, and `(p?.known.length ?? 0)` guarded the wrong dereference —
    // it throws for a row that exists without the array, which core's src-only tsconfig cannot
    // see. A folder whose stored shape this
    // build cannot read is re-bootstrapped: no `prev` means cold, which is the one honest reading,
    // and the names are reported on the batch so the caller can say so out loud.
    const stored = new Map<string, FolderCursor>();
    const unreadableCursors: string[] = [];
    for (const [name, value] of Object.entries(cursor.folders ?? {})) {
      const ok = usableFolderCursor(value);
      if (ok) stored.set(name, ok);
      else unreadableCursors.push(name);
    }
    let knownIds: Set<string> | undefined;
    const accountKnownMessageIds = (): ReadonlySet<string> => {
      if (knownIds) return knownIds;
      knownIds = new Set();
      for (const folder of stored.values()) {
        for (const row of folder.known) if (row.messageId) knownIds.add(messageIdKey(row.messageId));
      }
      return knownIds;
    };
    const scanAt = this.observeQuiet ? this.now() : 0;
    // A missing letter may lie in a folder made since the last LIST.
    const scan = asked?.lookAgain ? await this.foldersToScan(true) : this.preparedScan ?? await this.foldersToScan();
    const startProof = this.preparedScan ? this.preparedProof
      : this.observeQuiet ? this.quietSnapshot(scan, scanAt) : undefined;
    this.preparedScan = undefined;
    this.preparedProof = undefined;
    const {
      folders: scanFolders, organizerFoldersSkipped, sent: sentFolder, junk: junkFolder, passive: passiveFolders, status: listStatus,
      listed: listedPaths,
    } = scan;
    if (this.turn?.providerRefusal) throw this.historyCooldownError();
    const uidWindowSize = 4096;
    const initialImport = this.firstImportPending;
    const creates: InternalCreate[] = [];
    const flagChanges: Change[] = [];
    const deletes: InternalDelete[] = [];
    const newFolders: Record<string, PersistedFolderCursor> = {};
    /** UIDs this pass asked for and the server did not return — see {@link ChangeBatch.unanswered}. */
    const unanswered: Array<{ folder: string; uidValidity: string; uid: number; failure?: string }> = [];
    /** UIDs refused pre-fetch on RFC822.SIZE — see {@link ChangeBatch.oversize}. */
    const oversize: Array<{ folder: string; uidValidity: string; uid: number; size: number }> = [];
    // The pass LEADS with the folder the last one's budget stopped at, so a mailbox whose first
    // folders each hold a large message does not re-spend the whole budget on them every pass and
    // leave the tail waiting for days. Nothing else about the order moves: it is the CREATES
    // order, a mail-latency guarantee, and with no stop to resume from it is exactly what it was.
    const resumeAt = cursor.budgetStop ?? this.budgetStop;
    const resumeIndex = resumeAt && (initialImport || resumeAt.uid === 0)
      ? scanFolders.indexOf(resumeAt.folder) : -1;
    let scanOrder = resumeIndex > 0
      ? [...scanFolders.slice(resumeIndex), ...scanFolders.slice(0, resumeIndex)]
      : leadWith(scanFolders, resumeAt?.folder);
    /** Set when a folder is refused for a spent budget — the cursor the NEXT pass leads with. */
    let stoppedAt: BudgetStop | undefined;
    /* THE CALLER'S SET-ASIDE ROWS, by folder: decided against each folder's LIVE epoch below,
       never against a cursor row, which a first pass or a reset does not have. */
    const asideByFolder = new Map<string, MessageSite[]>();
    for (const a of cursor.setAside ?? []) {
      const arr = asideByFolder.get(a.folder) ?? [];
      arr.push(a);
      asideByFolder.set(a.folder, arr);
    }
    const setAsideStale: MessageSite[] = [];
    let overrun: ChangeBatch["overrun"];
    const incompleteFolders: string[] = [];
    let scanFailure: Error | undefined;
    // The pass still holds one shared budget across all folders.
    const exchangeTargetMs = this.exchangeHistoryTarget(asked?.exchangeHistoryTargetMs);
    const exchangeSliceMs = this.exchangeHistoryTarget(asked?.exchangeHistorySliceMs) ?? exchangeTargetMs;
    const messageCap = this.opts.maxBatchMessages
      ?? (exchangeTargetMs !== undefined ? policy?.candidates : undefined) ?? DEFAULT_SYNC_BATCH_MAX_MESSAGES;
    const budget = {
      // The caller's limit only lowers the cap, and never below one message (the drain must progress).
      messages: asked?.messages === undefined || Number.isNaN(asked.messages)
        ? messageCap : Math.max(1, Math.min(Math.floor(asked.messages), messageCap)),
      bytes: this.opts.maxBatchBytes ?? DEFAULT_SYNC_BATCH_MAX_BYTES,
      // …and FLAGS, which had no budget at all at first. See
      // `DEFAULT_SYNC_BATCH_MAX_FLAGS`: this one bounds the worker's serial queue, not memory.
      flags: this.opts.maxBatchFlags ?? DEFAULT_SYNC_BATCH_MAX_FLAGS,
    };
    // The managed worker already sizes a turn from the observed elapsed time. Apply the
    // provider pace as a ceiling on that request so the two controllers do not compound.
    const candidateBase = policy?.candidates ?? budget.messages;
    const pacedCandidates = Math.floor(
      (exchangeTargetMs === undefined ? Math.min(budget.messages, candidateBase) : candidateBase) * (this.pace?.rate ?? 1),
    );
    this.historyCandidates = Math.max(1, Math.min(budget.messages, pacedCandidates));
    // The driver's cached lock may leave the last SELECT's keys in place. Both reads use
    // a fresh SELECT where available, and release the lock if refreshing those keys fails.
    const select = async (folder: string) => {
      const path = this.toServerPath(folder);
      const cached = this.client.mailbox && this.client.mailbox.path === path;
      const start = this.now();
      try {
        if (this.turn && !cached) this.turn.selects++;
        const lock = await this.bounded(this.client.getMailboxLock(path), folder);
        const canRefresh = typeof this.client.mailboxOpen === "function";
        try {
          if (cached && canRefresh) {
            if (this.turn) this.turn.selects++;
            await this.bounded(this.client.mailboxOpen(path), folder);
          }
        } catch (err) {
          lock.release();
          throw err;
        }
        return { lock, freshKeys: !cached || canRefresh };
      } finally {
        if (this.turn) this.turn.selectMs += this.now() - start;
      }
    };
    const trialPending = asked?.newestHistoryFirst && !this.trialHistoryDrained && (initialImport || scanOrder.some((folder) => {
      const prior = stored.get(folder);
      return !prior?.uidNext || (prior.scanNextUid ?? 0) !== 0;
    }));
    const ordered = trialPending
      ? await this.newestTrialLetters(scanOrder, stored, cursor, this.historyCandidates, select, policy?.bodyUids)
      : undefined;
    if (ordered === null) {
      return { creates: [], moves: [], flagChanges: [], deletes: [], newCursor: { folders: {} }, hasBacklog: true };
    }
    const ranked = ordered?.length ? ordered : undefined;
    if (!ranked) {
      this.trialHistoryDrained ||= ordered?.length === 0;
      for (const folder of this.trialHistory.keys()) this.dateCache.delete(folder);
      this.trialHistory.clear();
    }
    const rankedUids = new Map<string, number[]>();
    for (const letter of ranked ?? []) {
      const uids = rankedUids.get(letter.folder) ?? [];
      uids.push(letter.uid);
      rankedUids.set(letter.folder, uids);
    }
    if (ranked) {
      scanOrder = [...rankedUids.keys(), ...scanOrder.filter((folder) => !rankedUids.has(folder))];
    }
    const sentIndex = sentFolder === null ? -1 : scanOrder.indexOf(sentFolder);
    const sentCursor = sentFolder === null ? undefined : stored.get(sentFolder);
    const sentMayOweHistory = !ranked && policy?.provider === "exchange" && sentIndex > 0
      && (sentCursor === undefined || sentCursor.uidNext === 0 || (sentCursor.scanNextUid ?? 0) !== 0);
    // Share the existing pace with Sent. At a one-candidate pace, alternate its reservation.
    const sentHistoryShare = sentMayOweHistory
      ? Math.floor(this.historyCandidates / 2) + Number(this.historyCandidates === 1 && this.exchangeSentLeads) : 0;
    if (sentMayOweHistory && this.historyCandidates === 1) this.exchangeSentLeads = !this.exchangeSentLeads;
    const passMessages = budget.messages;
    const passBytes = budget.bytes;
    let largeFirstBytes = 0;
    const inboxIndex = scanOrder.indexOf("INBOX");
    const peerAfterInbox = !ranked && initialImport && scanOrder.slice(inboxIndex + 1).some((folder) =>
      (listedPaths === null || listedPaths.has(folder)) && listStatus.get(folder)?.messages !== 0);
    const inboxMessages = Math.ceil(passMessages / 2);
    const inboxBytes = Math.ceil(passBytes / 2);
    // Each later listed folder with possible work keeps one slot while a history folder drains.
    const peerSlots = Array.from({ length: scanOrder.length + 1 }, () => 0);
    for (let i = scanOrder.length - 1; i >= 0; i--) {
      const folder = scanOrder[i]!;
      peerSlots[i] = peerSlots[i + 1]! + Number(
        (listedPaths === null || listedPaths.has(folder)) && listStatus.get(folder)?.messages !== 0,
      );
    }
    let hasBacklog = ranked !== undefined;
    /** A folder's creates were truncated this pass — see the remembered-folder question below. */
    let createsOwed = ranked !== undefined;
    /** Reset deletes the whole re-read proved gone — see {@link ChangeBatch.resetGone}. */
    const provedGone = new Set<InternalDelete>();

    // The flag budget is shared, so it needs a SCHEDULE, not a queue. Spending it in
    // `scanFolders` order is FIFO, and FIFO on a shared resource starves the tail — measured: one
    // folder owed 5 101 known UIDs (sixteen cycles of budget) and the five behind it were never
    // reached, so every cursor was held, `hasBacklog` pinned true, and the first-import stamp
    // stayed NULL for days on a mailbox doing no work. Fairness comes from scheduling, never the
    // cursor: ROTATION — `flagCycle` picks which owing folder leads, so no folder is permanently
    // last; OWED SHARE — a folder may take `ceil(remaining / claimants-from-here-on)`, the
    // divisor shrinking so unused share passes backward and the whole budget is spent. The leader
    // is exempt down to `flagFloor` per folder behind it. `scanFolders` order is untouched — it
    // is the CREATES order, a mail-latency guarantee; only the allowance rotates.
    const flagTotal = budget.flags;
    // Eligible: could run a flag pass at all this cycle. With CONDSTORE that means a modseq
    // baseline exists; without it (the FALLBACK — Office 365 advertises no CONDSTORE) it means
    // the known-set carries seen baselines to diff against, and the Sent folder is out — see the
    // fallback block below for both. A folder that never reaches the fetch must not have budget
    // reserved for it, which would be reserving it for nobody.
    const flagEligible = scanFolders.filter((f) => {
      const p = stored.get(f);
      if (caps.condstore) return !!p && p.highestModseq !== "0";
      return f !== sentFolder && p !== undefined && p.known.length > 0;
    });
    // Claimants: the folders KNOWN to owe — before the fetch, "has an in-flight drain".
    // Eligibility is not a claim: every watched folder is eligible on a healthy mailbox, so
    // reserving a share for each would hand INBOX a sixth of the budget on a quiet cycle — held
    // for folders that never spend it, slower than the FIFO it replaced (watched:
    // `imap.changes.flagdrain-starvation.test.ts` reported `['1:*', '6:*', '16:*']` for a drain
    // that must read ten at a time). With nothing in flight this degenerates to FIFO exactly; a
    // folder that then owes more than the budget truncates, records a drain, and is a claimant
    // from the next cycle — the transient is one cycle.
    const flagClaimants = new Set(flagEligible.filter((f) => this.flagDrain.has(f)));
    const rotation = [...flagClaimants];
    const flagLead = rotation.length > 0 ? rotation[this.flagCycle % rotation.length]! : null;
    this.flagCycle++;
    // What every claimant behind a folder keeps whatever that folder does with its turn.
    const flagFloor = Math.max(1, Math.floor(flagTotal / (2 * Math.max(1, flagClaimants.size))));

    /** Folders this pass proved unchanged without reading them — see {@link ChangeBatch.unchanged}. */
    let unchangedFolders = 0;
    /** Folders left closed on the LIST's word, or with new letters left over: {@link ChangeBatch.notSeen}. */
    let notSeen = 0;
    /** While a missing letter is looked for: each folder opened so far, and its epoch and UIDNEXT then. */
    const openedSoFar = new Map<string, string>();
    /** Of those, the ones opened before a folder that a letter came to and left again unseen, if one did. */
    let openedBeforePassing: Map<string, string> | undefined;
    /* THE LARGE MAILBOX'S SKIP (`folder-skip.ts`): only where the letters come in windows, on a host
       that tells a poll from a wake, and never while an import or a ranked read is under way. */
    const folderSkip = cursor.knownWindows && asked?.startHistorySweep !== undefined && caps.condstore
      && !ranked && !initialImport ? this.folderSkip : undefined;
    folderSkip?.begins();
    /** Folders judged by the LIST in this pass; the others were judged by their own SELECT. */
    const judgedByList = new Set<string>();
    const staysClosed = async (folder: string, keys: ReturnType<typeof folderKeysOf>): Promise<boolean> => {
      const prev = stored.get(folder);
      const closed = await folderSkip!.skips(folder, keys, prev, async () => {
        const letters = await cursor.knownWindows?.held?.(folder, prev!.uidValidity);
        const aside = asideByFolder.get(folder) ?? [];
        return letters === undefined || aside.some((a) => !sameEpoch(epochOf(a.uidValidity), epochOf(prev!.uidValidity)))
          ? null : letters + aside.length;
      }, asked?.startHistorySweep === true);
      if (!closed) return false;
      notSeen++;
      newFolders[folder] = {
        uidValidity: prev!.uidValidity, uidNext: prev!.uidNext, highestModseq: prev!.highestModseq,
        serverExists: keys!.messages, scanNextUid: 0,
      };
      unchangedFolders++;
      return true;
    };
    let gmailHistoryFolder: string | undefined;
    // A zero position means this folder has completed the current historical sweep.
    const cleanupUntil = this.now() + IMAP_CYCLE_DEADLINE_MS / 4;
    // A scheduled poll can reopen a completed folder while a peer is still retrying its page.
    // A pass that looks for missing letters goes on with the sweep of the pass before it, and begins none.
    const historicalSweepOpen = asked?.startHistorySweep === undefined
      ? asked?.lookAgain !== undefined || scanOrder.some((folder) => (stored.get(folder)?.scanNextUid ?? 0) !== 0)
      : !asked.startHistorySweep;
    let fetchRefusal: "NO" | "BAD" | null = null;
    /** Why each incomplete folder was not read: a short fixed code, see {@link readFailureKind}. */
    const incompleteReasons: Record<string, string> = {};
    const recordIncomplete = (folder: string, reason: string): void => {
      this.quietReads.delete(folder);
      incompleteFolders.push(folder);
      incompleteReasons[folder] ??= reason;
    };
    const stopAfterReadFailure = (err: unknown, folder: string, index: number): void => {
      const next = scanOrder.slice(index + 1).find((name) =>
        listedPaths?.has(name) || epochOf(stored.get(name)?.uidValidity).known);
      if (next === undefined && creates.length === 0 && deletes.length === 0
        && flagChanges.length === 0 && Object.keys(newFolders).length === 0) throw err;
      recordIncomplete(folder, `stopped_${readFailureKind(err)}`);
      if (this.turn && err instanceof ImapBoundExceeded) this.turn.capReason = "read_bound";
      scanFailure = this.turn?.providerRefusal ? this.historyCooldownError()
        : err instanceof Error ? err : new Error("IMAP connection failed");
      if (next !== undefined) stoppedAt = { folder: next, uidValidity: stored.get(next)?.uidValidity ?? "0", uid: 0 };
    };
    for (const [folderIndex, folder] of scanOrder.entries()) {
      if (initialImport && folderIndex > inboxIndex && (budget.messages <= 0 || budget.bytes <= 0)) {
        // Carry the lead without selecting a folder we have no body budget to read.
        const next = scanOrder.slice(folderIndex).find((name) =>
          listedPaths === null || listedPaths.has(name) || epochOf(stored.get(name)?.uidValidity).known);
        if (next !== undefined) {
          stoppedAt ??= { folder: next, uidValidity: stored.get(next)?.uidValidity ?? "0", uid: 0 };
          hasBacklog = true;
          createsOwed = true;
        }
        break;
      }
      let folderMessages = budget.messages;
      let folderBytes = budget.bytes;
      if (folder === "INBOX" && peerAfterInbox) {
        // Earlier peers may already have spent some of their share.
        folderMessages = Math.min(folderMessages, inboxMessages);
        folderBytes = Math.min(folderBytes, inboxBytes);
      } else if (!ranked && initialImport && folderIndex < inboxIndex) {
        folderMessages = Math.max(0, folderMessages - inboxMessages);
        folderBytes = Math.max(0, folderBytes - inboxBytes);
      }
      const isSent = folder === sentFolder;
      const isPassive = passiveFolders.has(folder);
      const prev = stored.get(folder);
      // A combined reply from this very walk can stand in for a quiet
      // SELECT. Keep INBOX selected and never borrow a stale or partial LIST.
      const status = listStatus.get(folder);
      const listedEpoch = epochOf(status?.uidValidity);
      if (folder !== "INBOX" && !isPassive && caps.condstore && !cursor.knownWindows && !ranked && !asked?.lookAgain
        && prev && prev.scanNextUid === undefined && prev.scanResetAfter === undefined
        && this.passiveStatusPass === this.passiveCycle && listedPaths?.has(folder)
        && listedEpoch.known && status?.messages != null && status.uidNext != null && status.highestModseq != null
        && this.provedQuiet(folder, { ...status, uidValidity: BigInt(listedEpoch.value), uidNext: status.uidNext,
          exists: status.messages }, prev, true, knownPrint(prev.known, asideByFolder.get(folder) ?? []))) {
        newFolders[folder] = {
          uidValidity: prev.uidValidity, uidNext: prev.uidNext, highestModseq: prev.highestModseq, serverExists: status.messages,
        };
        unchangedFolders++;
        notSeen++;
        continue;
      }
      // PROVABLY UNCHANGED PASSIVE FOLDER — not even a SELECT. See {@link unchangedPassive} for the
      // epoch and the three equalities, and why each is required. This is what keeps a mailbox
      // with a hundred customer folders costing one LIST per cycle instead of a hundred SELECTs.
      if (isPassive && !cursor.knownWindows && prev?.scanNextUid === undefined && prev?.scanResetAfter === undefined
        && !asked?.lookAgain && this.unchangedPassive(listStatus.get(folder), prev, caps.condstore)) {
        newFolders[folder] = {
          uidValidity: prev!.uidValidity, uidNext: prev!.uidNext, highestModseq: prev!.highestModseq,
        };
        unchangedFolders++;
        notSeen++;
        continue;
      }
      // INBOX is selected all the time and answers a LIST from that view, so its own SELECT judges it.
      const mayClose = folderSkip !== undefined && asked?.lookAgain === undefined && !this.flagDrain.has(folder);
      const listed = mayClose && status && folder !== "INBOX" && scan.selected !== this.toServerPath(folder)
        ? folderKeysOf(status, status.messages) : undefined;
      if (listed) {
        judgedByList.add(folder);
        if (await staysClosed(folder, listed)) continue;
      }
      let lock: { release(): void };
      let freshKeys: boolean;
      try {
        ({ lock, freshKeys } = await select(folder));
        if (folder !== "INBOX") this.organizerFolderRetry.delete(folder);
      } catch (err) {
        if (this.noteHistoryRefusal(err) || err instanceof ImapBoundExceeded || this.lostConnection(err)
          || (initialImport && isProviderRefusal(err))) {
          stopAfterReadFailure(err, folder, folderIndex);
          break;
        }
        if ((OHMAIL_FOLDERS as readonly string[]).includes(folder)) {
          const known = this.listedOwnFolders.has(folder) || this.createdOwnFolders.has(folder)
            || (prev && epochOf(prev.uidValidity).known);
          // A provider can reply NONEXISTENT or TRYCREATE even while LIST shows the helper.
          // Keep it unreadable until a SELECT succeeds or LIST confirms that it is gone.
          const missing = lockListConfirmedMissing(err);
          if (known && !missing && this.deferOrganizerFolder(folder, err)) {
            // Keep the previous cursor and its messages. A refused SELECT proves no expunges.
            this.quietReads.delete(folder);
            continue;
          }
          if (!known && listedPaths !== null && missing) this.absentOwnFolders.add(folder);
        }
        if (folder === "INBOX" || listedPaths?.has(folder) || (prev && epochOf(prev.uidValidity).known)) {
          recordIncomplete(folder, `select_${readFailureKind(err)}`);
        } else if (!prev) {
          newFolders[folder] = { uidValidity: "0", uidNext: 0, highestModseq: "0" };
        }
        continue;
      }
      let releaseKnown: (() => void) | undefined;
      let readingLocators = false;
      const before: {
        creates: number; deletes: number; flags: number; unanswered: number;
        oversize: number; stale: number; budget: typeof budget; hasBacklog: boolean;
        createsOwed: boolean; drain: FlagDrain | undefined;
      } = {
        creates: creates.length, deletes: deletes.length, flags: flagChanges.length,
        unanswered: unanswered.length, oversize: oversize.length, stale: setAsideStale.length,
        budget: { ...budget }, hasBacklog, createsOwed,
        drain: this.flagDrain.get(folder),
      };
      try {
        const mb = this.client.mailbox as MailboxObject;
        const curUidValidity = mb.uidValidity;
        // The keys AS SELECTED: imapflow mutates `mb` on every untagged EXISTS, so a message
        // arriving after the enumeration would otherwise be written into the record as seen.
        const selected = {
          uidValidity: mb.uidValidity, uidNext: mb.uidNext, exists: mb.exists, highestModseq: mb.highestModseq,
        };
        if (asked?.lookAgain && typeof selected.uidNext === "number") openedSoFar.set(folder, placeOf(selected));
        // PROVED QUIET: this SELECT repeats the keys of a full read that found nothing, so the UID
        // enumeration is skipped. With CONDSTORE (or in Sent, which takes no flag read) the folder
        // is done; without it the flag read still runs this pass, against the known-set.
        const windows = cursor.knownWindows;
        const liveEpoch = epochOf(curUidValidity);
        if (this.turn?.providerRefusal) throw this.historyCooldownError();
        if (mayClose && !listed && freshKeys) {
          readingLocators = true;
          const closed = await staysClosed(folder, folderKeysOf(selected, selected.exists));
          readingLocators = false;
          if (closed) {
            if (folder === "INBOX") {
              this.lastInboxWalk = this.lastInboxSeen = { uidValidity: String(curUidValidity), uidNext: selected.uidNext };
            }
            continue;
          }
        }
        const sameWindowEpoch = prev !== undefined && sameEpoch(epochOf(prev.uidValidity), liveEpoch);
        const gmail = this.gmail;
        let windowed = ranked !== undefined || windows !== undefined || prev?.scanResetAfter !== undefined
          || selected.exists > IMAP_ENUM_MAX_UIDS
          || (gmail ? (!sameWindowEpoch || prev.uidNext === 0 || (prev.scanNextUid ?? 0) !== 0)
            : prev?.scanNextUid !== undefined);
        const storedCount = sameWindowEpoch ? prev.known.length : 0;
        const unpagedExchangeBackfill = prev?.uidNext !== selected.uidNext
          && (this.exchangeMembership.has(folder) || selected.exists - storedCount >= 200);
        // A Sent cursor left by the previous import limit can owe old mail at the current UIDNEXT.
        const firstSentBackfill = isSent && (!sameWindowEpoch || prev.uidNext === 0
          || selected.exists - storedCount - (asideByFolder.get(folder)?.length ?? 0) >= 200);
        const exchangeBackfill = policy?.provider === "exchange" && selected.exists >= 512
          && (windowed ? !sameWindowEpoch || prev.scanNextUid !== 0
            : unpagedExchangeBackfill || firstSentBackfill);
        let exchangeUids: number[] | undefined;
        if (exchangeBackfill && freshKeys && liveEpoch.known && Number.isSafeInteger(selected.uidNext)
          && selected.uidNext > 0) {
          const keys = { uidValidity: liveEpoch.value, uidNext: selected.uidNext, messages: selected.exists };
          exchangeUids = this.exchangeMembership.read(folder, keys, this.now());
          if (exchangeUids === undefined) {
            if (selected.exists <= IMAP_SEARCH_MAX_UIDS
              && this.exchangeMembership.reserve(folder, keys, this.now() + IMAP_QUIET_FULL_READ_MS)) {
              try {
                const found = await this.searchBounded({ all: true }, { uid: true }, folder);
                if (Array.isArray(found) && this.turn) this.turn.uidRows += found.length;
                if (Array.isArray(found) && found.length === selected.exists && mb.exists === selected.exists
                  && mb.uidNext === selected.uidNext && sameEpoch(epochOf(mb.uidValidity), liveEpoch)) {
                  this.exchangeMembership.remember(folder, eachUidOnce(found));
                  exchangeUids = this.exchangeMembership.read(folder, keys, this.now());
                }
              } catch (error) {
                // SELECT and SEARCH are separate commands. A growing folder can cross the SEARCH
                // guard between them. Its bounded windows still work.
                if (!(error instanceof ImapBoundExceeded) || error.bound !== "search_uids") throw error;
              } finally {
                if (exchangeUids === undefined) this.exchangeMembership.drop(folder);
              }
            }
            if (exchangeUids === undefined) windowed = true;
          }
        } else this.exchangeMembership.drop(folder);
        let mailboxHigh = selected.uidNext ?? 0;
        if (windowed && liveEpoch.known && (!Number.isSafeInteger(mailboxHigh) || mailboxHigh < 1)) {
          // No UIDNEXT: the last message's UID, by its sequence number and then as `*`.
          const last = selected.exists > 0
            ? (await this.sequenceUid(selected.exists, folder)) ?? (await this.lastUid(folder)) : undefined;
          if (last !== undefined || selected.exists === 0) {
            mailboxHigh = Math.max((last ?? 0) + 1, sameWindowEpoch ? prev.uidNext : 0);
          }
        }
        if (windowed && (!liveEpoch.known || !Number.isSafeInteger(mailboxHigh) || mailboxHigh < 1)) {
          recordIncomplete(folder, liveEpoch.known ? "read_no_top_uid" : "read_no_uidvalidity");
          continue;
        }
        const resetReady = sameWindowEpoch && prev.scanResetAfter !== undefined && !prev.scanNextUid;
        const savedWatermark = sameWindowEpoch ? prev.uidNext : 0;
        const historyDone = windowed && sameWindowEpoch
          && (resetReady || (historicalSweepOpen && prev.scanNextUid === 0));
        const width = gmail ? Math.min(512, windows?.rows ?? 512) : windows?.rows ?? uidWindowSize;
        const skipGap = async (from: number, high: number): Promise<number> => {
          if (from >= high || (this.cycleDeadline?.remainingMs() ?? Infinity) < IMAP_READ_DEADLINE_MS) return from;
          const first = selected.exists === 0 ? high : await this.firstUidAfter(from - 1, selected.exists, folder);
          if (first === undefined || first <= from) return from;
          if (!windows) {
            let next = Math.min(first, high);
            for (const entry of sameWindowEpoch ? prev.known : []) {
              if (entry.uid >= from && entry.uid < next) next = entry.uid;
            }
            return next;
          }
          readingLocators = true;
          const earliest = await windows.read(folder, String(curUidValidity), from, Math.min(first - 1, high - 1), 1);
          readingLocators = false;
          try { return Math.min(earliest.rows[0]?.uid ?? first, high); }
          finally { earliest.release(); }
        };
        const arrivalsDue = windowed && savedWatermark > 0 && savedWatermark < mailboxHigh;
        const arrivalFrom = !arrivalsDue ? undefined : mailboxHigh - savedWatermark > width
          ? await skipGap(savedWatermark, mailboxHigh) : savedWatermark;
        const arrivalThrough = arrivalFrom === undefined ? undefined : Math.min(mailboxHigh - 1, arrivalFrom + width - 1);
        const historyHigh = arrivalsDue ? savedWatermark : mailboxHigh;
        const scanUid = windowed && sameWindowEpoch ? prev.scanNextUid : undefined;
        // Persist the direction with the position so a restart or a plan change can finish the same range.
        const descending = windowed && ((scanUid ?? 0) < 0
          || (asked?.newestHistoryFirst === true && savedWatermark === 0 && scanUid === undefined));
        const historyTop = scanUid !== undefined && scanUid < 0
          ? Math.min(-scanUid, historyHigh - 1) : historyHigh - 1;
        const fromUid = descending ? Math.max(1, historyTop - width + 1) : scanUid || 1;
        const heldHistory = descending ? -historyTop : fromUid;
        const gmailHistoricalRead = gmail && !historyDone;
        const gmailHistory = gmailHistoricalRead && prev?.scanNextUid !== 0;
        const meteredHistory = gmailHistoricalRead || exchangeBackfill;
        const historyPaused = meteredHistory && this.historyRetryAt > this.now();
        if (historyPaused && this.turn?.capReason === "none") this.turn.capReason = "daily_bytes";
        const chainedGmail = windowed && gmailHistory && fromUid < historyHigh && !historyPaused && !descending;
        if (chainedGmail) gmailHistoryFolder ??= folder;
        const providerHistory = meteredHistory && !historyPaused;
        const sweepBegins = windowed && !historyDone && !historyPaused && !scanUid;
        if (providerHistory && policy && this.turn) {
          this.turn.history = true;
          this.historyDeadline = this.historyTurnStarted + (exchangeSliceMs ?? HISTORY_TURN_MS);
          this.historyBodyUids = policy.bodyUids;
        }
        let throughUid = historyDone || historyPaused ? fromUid - 1
          : descending ? historyTop : windowed ? Math.min(historyHigh - 1, fromUid + width - 1) : Number.MAX_SAFE_INTEGER;
        const pageEnds = [throughUid];
        const arrivals = arrivalFrom !== undefined && arrivalThrough !== undefined && arrivalThrough >= arrivalFrom
          ? { from: arrivalFrom, through: arrivalThrough } : undefined;
        const wideHistory = chainedGmail && gmailHistoryFolder === folder && this.historyCandidates > 0;
        let projection: Awaited<ReturnType<NonNullable<ImapCursor["knownWindows"]>["read"]>> | undefined;
        let owed = 0;
        const knownHistoryUids = new Set<number>();
        if (wideHistory) {
          if (windows) {
            const end = Math.min(historyHigh - 1, fromUid + 4 * width - 1);
            if (end >= fromUid) {
              readingLocators = true;
              projection = await windows.read(folder, String(curUidValidity), fromUid, end,
                end - fromUid + 1, arrivals);
              readingLocators = false;
              releaseKnown = projection.release;
            }
          }
          for (const row of projection?.rows ?? (sameWindowEpoch ? prev.known : [])) knownHistoryUids.add(row.uid);
          for (const site of asideByFolder.get(folder) ?? []) {
            if (sameEpoch(epochOf(site.uidValidity), liveEpoch)) knownHistoryUids.add(site.uid);
          }
        }
        const historyUids = !windowed ? [] : exchangeUids !== undefined
          ? membershipWindow(exchangeUids, fromUid, throughUid)
          : gmailHistory ? await this.gmailHistoryWindow(fromUid, throughUid, folder)
          : await this.enumerateUidWindow(fromUid, throughUid, folder);
        if (wideHistory) {
          // Stop opening pages once enough candidates are available. Keep the original boundaries
          // so a partial body batch advances only the prefix it settled.
          for (const uid of historyUids) if (!knownHistoryUids.has(uid)) owed++;
          while (owed < this.historyCandidates && pageEnds.length < 4 && throughUid + 1 < historyHigh
            && !this.historyTimeSpent()) {
            const nextEnd = Math.min(historyHigh - 1, throughUid + width);
            const uids = await this.gmailHistoryWindow(throughUid + 1, nextEnd, folder);
            for (const uid of uids) if (!knownHistoryUids.has(uid)) owed++;
            historyUids.push(...uids);
            pageEnds.push(nextEnd);
            throughUid = nextEnd;
          }
          if (pageEnds.length === 4 && throughUid + 1 < historyHigh && this.turn) this.turn.capReason = "windows";
        }
        if (projection && projection.rows.length === 0 && historyUids.length === 0) {
          releaseKnown?.();
          releaseKnown = undefined;
        }
        let nextNewestUid = fromUid - 1;
        if (descending && !ranked && !historyPaused && historyUids.length === 0 && nextNewestUid > 0
          && (this.cycleDeadline?.remainingMs() ?? Infinity) >= IMAP_READ_DEADLINE_MS) {
          const serverUid = selected.exists === 0 ? 0 : await this.firstUidAfter(nextNewestUid, selected.exists, folder, "before");
          if (serverUid !== undefined && serverUid < nextNewestUid) {
            readingLocators = true;
            const knownUid = await this.highestKnownUid(
              windows, sameWindowEpoch ? prev.known : [], folder, String(curUidValidity), serverUid + 1, nextNewestUid,
            );
            readingLocators = false;
            nextNewestUid = knownUid ?? serverUid;
          }
        }
        const nextHistoryFrom = descending ? -nextNewestUid
          : !windowed || historyDone || historyPaused || historyUids.length > 0
            || releaseKnown !== undefined || this.historyTimeSpent()
            ? throughUid + 1 : await skipGap(throughUid + 1, historyHigh);
        const moreWindows = windowed && !historyDone && (descending ? nextNewestUid > 0 : nextHistoryFrom < historyHigh);
        let scanResetAfter = windowed && cursor.readPriorEpoch && prev && epochOf(prev.uidValidity).known
          ? sameWindowEpoch ? prev.scanResetAfter : "0:0"
          : undefined;
        const print = windowed ? null : knownPrint(prev?.known ?? [], asideByFolder.get(folder) ?? []);
        const quiet = print !== null && freshKeys && this.provedQuiet(folder, selected, prev, caps.condstore, print);
        if (quiet && (caps.condstore || isSent)) {
          newFolders[folder] = {
            uidValidity: prev!.uidValidity, uidNext: prev!.uidNext, highestModseq: prev!.highestModseq,
            serverExists: mb.exists,
          };
          if (folder === "INBOX") {
            this.lastInboxWalk = this.lastInboxSeen = { uidValidity: String(curUidValidity), uidNext: mb.uidNext ?? 0 };
          }
          unchangedFolders++;
          continue;
        }
        /** The proved-quiet read's clock, kept so the flag read does not restart the bound. */
        const quietSince = quiet ? this.quietReads.get(folder)!.atMs : undefined;
        if (quiet) unchangedFolders++;
        this.quietReads.delete(folder);
        const reportsBefore = {
          deletes: deletes.length, flags: flagChanges.length, stale: setAsideStale.length,
        };
        readingLocators = true;
        const page = projection ?? (windows && (throughUid >= fromUid || arrivals !== undefined)
          ? await windows.read(folder, String(curUidValidity), fromUid, throughUid, undefined, arrivals) : undefined);
        if (projection === undefined) releaseKnown = page?.release;
        readingLocators = false;
        const knownMap = new Map<number, KnownEntry>();
        for (const k of page?.rows ?? prev?.known ?? []) {
          if (!windowed || (k.uid >= fromUid && k.uid <= throughUid)
            || (arrivals && k.uid >= arrivals.from && k.uid <= arrivals.through)) knownMap.set(k.uid, k);
        }
        // A reset is a CONTRADICTION between two named epochs. A cold cursor names none and a
        // silent server names none, and neither is evidence that the folder was recreated — read
        // as strings, the second wiped the known-set every cycle (`"undefined"` matches nothing).
        const uidValidityChanged =
          !!prev && epochVerdict(epochOf(prev.uidValidity), epochOf(curUidValidity)) === "stale";
        // On a UIDVALIDITY change every prior UID is stale: treat the known-set as empty for
        // create/flag detection (so all current UIDs are re-learned) and emit every prior UID as a
        // delete; correlateMoves then re-pairs create↔delete by Message-ID into a single locator refresh.
        const effectiveKnown = uidValidityChanged && !page ? new Map<number, KnownEntry>() : knownMap;
        const canFastPath = !windowed && caps.condstore && !!prev && prev.highestModseq !== "0" && !uidValidityChanged;
        // The fallback: flag changes without CONDSTORE. Office 365 advertises none (measured
        // live), so `canFastPath` is false for ever there — and until this branch existed no flag
        // change was derived: mail read in Outlook stayed bold here permanently. The prior flags
        // are in the known-set (`KnownEntry.seen`), so the fallback fetches FLAGS for the known
        // range, no `changedSince`, and emits a change only where the server DISAGREES with that
        // baseline; agreement is free, so a clean folder costs one flags-only fetch — the price
        // every no-CONDSTORE client pays. SENT is excluded: `pipeline.ts` ingests own-sent mail
        // `seen: true` regardless of the server, so an unflagged Sent row's state is a POLICY,
        // not an observation — diffing it would flip the user's own sent mail unread. The
        // user-wins decision stays in `applyExternalFlag`; this diff is a cost filter.
        const canFlagFallback =
          (windowed || !caps.condstore) && !isSent && !uidValidityChanged && effectiveKnown.size > 0;

        // Enumeration: the whole folder, or the sweep's window. Every watched folder is enumerated
        // end to end, because the known-set diff is what detects creates — and Sent is no longer
        // the exception. It used to be read from a UID watermark over its newest 2 000 letters, for
        // two reasons that no longer hold: COST, which the bounded windows and the history
        // allowance carry for Sent exactly as for INBOX; and `own_copy` writing no row for the Sent
        // twin of a letter we hold, which it does now (`recordInstance`), so a twin is known after
        // one read like every other copy. A mailbox the old bound left short reads its older sent
        // letters on this diff: what it holds is known, so nothing is fetched twice.
        let currentUids: number[];
        let reusedMembership = false;
        if (windowed) {
          currentUids = historyUids;
          if (arrivalFrom !== undefined && arrivalThrough !== undefined) {
            const arrivalUids = exchangeUids === undefined
              ? await this.enumerateUidWindow(arrivalFrom, arrivalThrough, folder)
              : membershipWindow(exchangeUids, arrivalFrom, arrivalThrough);
            currentUids.push(...arrivalUids);
          }
        } else {
          // Proved quiet: the server holds exactly the known-set, so it stands in for the read.
          const previous = this.importMembership;
          if (quiet) currentUids = [...knownMap.keys()];
          else if (exchangeUids !== undefined) currentUids = exchangeUids;
          else if (freshKeys && previous?.folder === folder && previous.uidNext === selected.uidNext
            && sameEpoch(epochOf(previous.epoch), liveEpoch) && previous.uids.length === selected.exists
            && this.now() - previous.atMs < IMAP_QUIET_FULL_READ_MS) {
            currentUids = previous.uids;
            reusedMembership = true;
          } else {
            const initial = freshKeys && !uidValidityChanged && effectiveKnown.size === 0
              ? await this.firstImportUids(folder, mb, folderMessages) : undefined;
            currentUids = initial ?? await this.enumerateUids(folder);
          }
        }
        if (this.turn?.providerRefusal) throw this.historyCooldownError();
        const currentSet = new Set(currentUids);

        // CREATES COME FROM THE KNOWN-SET DIFF ON BOTH PATHS, and only ever through the
        // capped fetch. The fast path used to pull `source: true` for everything with
        // modseq > cursor — which includes known messages whose FLAGS merely changed, whose
        // bodies are then discarded. So "mark thousands of messages read" reproduced the same OOM
        // as a cold sync. The unknown-UID diff is a strict superset of the creates
        // `changedSince` could report, so nothing is lost by sourcing them here instead.
        const asideHere = new Set<number>();
        for (const a of asideByFolder.get(folder) ?? []) {
          const verdict = epochVerdict(epochOf(a.uidValidity), liveEpoch);
          if (verdict === "usable") asideHere.add(a.uid);
          else if (verdict === "stale") setAsideStale.push(a);
        }
        const unknownUids = currentUids.filter(
          (u) => !effectiveKnown.has(u) && !asideHere.has(u),
        );
        // A RESET REPORTS EVERY PRIOR UID AS A DELETE, at its PRIOR epoch. Where the cursor names
        // none, the folder's own is used — and it must be read as an epoch, not spliced into a
        // string: `BigInt` of the `String(undefined)` a silent server persisted THROWS, which is the
        // drain dying mid-cycle on a mailbox whose only fault is a server that does not answer the field.
        const priorEpoch = prev ? epochOf(prev.uidValidity) : UNKNOWN_EPOCH;
        const priorUidValidity = priorEpoch.known ? BigInt(priorEpoch.value) : curUidValidity;
        const resetDeletes: InternalDelete[] = uidValidityChanged && !windowed
          ? [...knownMap].map(([uid, { messageId }]) => ({ folder, uidValidity: priorUidValidity, uid, messageId }))
          : [];
        // A RESET'S DELETE IS SILENCE, UNLESS THE WHOLE FOLDER SAYS OTHERWISE. A remembered
        // Message-ID held by no UID the folder now has is gone; no UID is compared across the two
        // epochs. The read is the whole folder even for Sent, whose creates re-read a window, and it
        // is made BEFORE the bodies: an overrun retires the connection, and a reset whose re-read
        // stops there settles here all the same, so the next pass resumes past what this one
        // re-learned instead of re-reading the folder's newest mail for ever. (A pass whose budget
        // is already spent stops at this folder before any delete, and reads it again next pass.)
        const heldNow = resetDeletes.length > 0 ? await this.messageIdsHeld(folder, currentSet) : null;
        const settleReset = (): void => {
          for (const d of resetDeletes) {
            deletes.push(d);
            if (heldNow !== null && d.messageId !== null && !heldNow.has(messageIdKey(d.messageId))) provedGone.add(d);
          }
        };
        // Budget every history window separately from the live arrival batch.
        const genericHistory = !gmail && providerPolicy?.provider !== "exchange" && moreWindows;
        const knownIds = uidValidityChanged ? undefined : accountKnownMessageIds;
        const unpagedExchange = !windowed && exchangeBackfill;
        const createArrivalFrom = !windowed && (gmail || unpagedExchange) && savedWatermark > 0 ? savedWatermark : arrivalFrom;
        // As long as there is shared capacity, keep an admission for each possible later arrival.
        const reserve = !ranked && (providerHistory || initialImport || createArrivalFrom !== undefined)
          ? Math.min(peerSlots[folderIndex + 1]!, Math.max(0, folderMessages - 1))
          : 0;
        let arrivalBatch: CappedFetch | undefined;
        // Probe a listed UID with prior content, either in storage or from this pass's arrivals.
        // Fetch it again after the refusal. An earlier successful arrival alone proves nothing.
        const knownUid = (excluded: ReadonlySet<number>): number | undefined => {
          let top: number | undefined;
          const offer = (uid: number): void => {
            if (currentSet.has(uid) && !excluded.has(uid) && (top === undefined || uid > top)) top = uid;
          };
          for (const uid of effectiveKnown.keys()) offer(uid);
          for (const arrival of arrivalBatch?.fetched ?? []) {
            if (arrival.oversizeBytes === undefined) offer(arrival.uid);
          }
          return top;
        };
        const index = this.trialHistory.get(folder);
        const orderedHere = ranked
          ? sameEpoch(epochOf(index?.epoch), liveEpoch) ? rankedUids.get(folder) ?? [] : []
          : unknownUids;
        const arrivalUids = createArrivalFrom === undefined ? []
          : orderedHere.filter((uid) => uid >= createArrivalFrom);
        if (arrivalUids.length > 0) {
          // Arrival admission uses its own allowance and stays ahead of older pages, even when the
          // provider's historical byte allowance is exhausted.
          // After the one oversized first literal, ordinary arrivals can still use the normal
          // budget. History stays held, and an arrival using this budget must fit in full.
          const useArrivalFloor = !initialImport && budget.bytes <= 0 && largeFirstBytes > 0;
          const historyDeadline = this.historyDeadline;
          this.historyDeadline = Infinity;
          arrivalBatch = await this.fetchCappedKeeping(
            arrivalUids, folder, curUidValidity,
            {
              messages: folderMessages - reserve,
              bytes: useArrivalFloor ? budget.bytes + largeFirstBytes : folderBytes,
              allowLargeFirst: budget.bytes === passBytes,
              strictBytes: useArrivalFloor,
            },
            undefined, useArrivalFloor ? undefined : knownIds, undefined, false, knownUid,
          );
          this.historyDeadline = historyDeadline;
        }
        const arrivalBytes = arrivalBatch?.fetched.reduce((sum, row) => sum + row.raw.length, 0) ?? 0;
        const arrivalCount = arrivalBatch?.fetched.length ?? 0;
        const arrivalsSettled = arrivalCount + (arrivalBatch?.unanswered.length ?? 0) + (arrivalBatch?.oversize.length ?? 0) > 0;
        const remainingMessages = Math.max(0, folderMessages - reserve - arrivalCount);
        const reservedCandidates = folderIndex < sentIndex ? sentHistoryShare : 0;
        const availableCandidates = this.historyCandidates - reservedCandidates;
        const historyUnknown = arrivalBatch ? orderedHere.filter((uid) => uid < createArrivalFrom!) : orderedHere;
        if (genericHistory && historyUnknown.length > 0 && !arrivalBatch?.overrun) {
          readingLocators = true;
          await this.reserveGenericHistoryBytes(Math.max(passBytes, MAX_RAW_MESSAGE_BYTES + 1));
          readingLocators = false;
        }
        const importRemaining = genericHistory ? this.historicalImportRemaining() : Infinity;
        const fetchBudget = {
          messages: providerHistory ? Math.min(availableCandidates, remainingMessages) : remainingMessages,
          bytes: Math.min(folderBytes - arrivalBytes, importRemaining),
          // The first retained literal alone may borrow beyond a folder's share.
          allowLargeFirst: budget.bytes === passBytes && arrivalBytes === 0,
        };
        const emptyCapped: CappedFetch = { fetched: [], truncated: historyUnknown.length > 0, unanswered: [],
          oversize: [], budgetSpent: false };
        const candidatesSpent = providerHistory && availableCandidates <= 0;
        if (candidatesSpent && historyUnknown.length > 0 && this.turn) this.turn.capReason = "candidates";
        this.chargeHistoryMIME = meteredHistory;
        if (gmailHistoricalRead && !candidatesSpent && !historyPaused && historyUnknown.length > 0 && !arrivalBatch?.overrun) {
          await this.reserveHistoryBytes();
        }
        let capped = emptyCapped;
        if (!historyPaused && !candidatesSpent && !arrivalBatch?.overrun && importRemaining > 0) {
          // Isolating a refusal can select fresh candidates. Keep the reserve out of that read too.
          this.historyCandidates -= reservedCandidates;
          try {
            capped = await this.fetchCappedKeeping(
              historyUnknown, folder, curUidValidity, fetchBudget,
              undefined, knownIds, gmailHistory && !ranked ? pageEnds : undefined, providerHistory, knownUid, arrivalsSettled,
            );
          } finally {
            this.historyCandidates += reservedCandidates;
          }
        }
        this.chargeHistoryMIME = false;
        if (genericHistory && capped.fetched.length > 0) {
          this.accountHistoricalImport(capped.fetched.reduce((sum, row) => sum + row.raw.length, 0));
        }
        if (exchangeBackfill) {
          for (const row of capped.fetched) row.exchangeHistory = true;
        }
        if (arrivalBatch) {
          capped.fetched.unshift(...arrivalBatch.fetched);
          capped.unanswered.unshift(...arrivalBatch.unanswered);
          capped.oversize.unshift(...arrivalBatch.oversize);
          if (arrivalBatch.failures?.size) capped.failures = new Map([...arrivalBatch.failures, ...(capped.failures ?? [])]);
          capped.truncated ||= arrivalBatch.truncated;
          if (arrivalBatch.overrun) capped.overrun ??= arrivalBatch.overrun;
        }
        if (this.turn?.providerRefusal) throw this.historyCooldownError();
        const historyWaitingForPoll = capped.refusedFirst !== undefined;
        if (historyWaitingForPoll) {
          fetchRefusal ??= imapFetchRefusal(capped.refusedFirst);
          recordIncomplete(folder, `read_${readFailureKind(capped.refusedFirst)}`);
        }
        const genericHistoryHeld = genericHistory && historyUnknown.length > 0 && importRemaining <= 0;
        if (genericHistoryHeld && this.turn) this.turn.capReason = "daily_bytes";
        const {
          fetched, truncated, unanswered: withheldUids, oversize: refusedOnSize, budgetSpent,
          overrun: breach, failures: failedAlone,
        } = capped;
        if (exchangeUids && !truncated && !moreWindows) this.exchangeMembership.drop(folder);
        if (!exchangeBackfill && !windowed && !quiet && !reusedMembership && truncated && freshKeys && liveEpoch.known
          && (!initialImport || folder === "INBOX" || this.importMembership?.folder !== "INBOX")
          && selected.exists === currentUids.length && selected.exists === mb.exists && selected.uidNext > 0
          && currentUids.every((uid) => uid < selected.uidNext)) {
          this.importMembership = {
            folder, epoch: liveEpoch.value, uidNext: selected.uidNext, uids: currentUids, atMs: this.now(),
          };
        } else if (this.importMembership?.folder === folder && (!reusedMembership || !truncated)) {
          this.importMembership = undefined;
        }
        creates.push(...fetched);
        const fetchedBytes = fetched.reduce((n, f) => n + f.raw.length, 0);
        if (budget.bytes === passBytes && fetchedBytes > passBytes) {
          largeFirstBytes = fetched.find((row) => row.raw.length > passBytes)?.raw.length ?? 0;
        }
        budget.messages -= fetched.length;
        budget.bytes -= fetchedBytes;
        /* AN OVERRUN ENDS THE PASS HERE AND DISCARDS NOTHING READ: the connection is retired, so
           the pass returns the earlier folders' work and this folder's mail that arrived. A breach
           naming no message (a batch total) sets nothing aside. A folder whose stored cursor names
           its live epoch keeps it, and so does every later folder. One whose cursor does not —
           none yet (Sent, which is not a watched folder, or a customer folder on its first read),
           or one the server renumbered — gets one that names the live epoch and acknowledges no
           UID, as a truncated reset's page does; a reset settles its deletes with it. Without it
           the mail kept here is not known under the epoch the next pass reads, and every pass
           crosses at the same row again. */
        if (breach !== undefined) {
          if (this.turn) this.turn.capReason = "read_bound";
          overrun = breach.site !== undefined
            ? { folder, uidValidity: breach.site.uidValidity, uid: breach.site.uid, breach }
            : { folder, breach };
          if (uidValidityChanged) settleReset();
          if (prev === undefined || uidValidityChanged) {
            newFolders[folder] = { uidValidity: String(curUidValidity), uidNext: 0, highestModseq: "0",
              ...(windowed ? { scanNextUid: heldHistory } : {}),
              ...(scanResetAfter === undefined ? {} : { scanResetAfter }) };
          }
          hasBacklog = true;
          createsOwed = true;
          break;
        }
        // A held folder still owes creates. A rename can only settle after they are read.
        if (truncated) createsOwed = true;
        if (truncated && !meteredHistory && !historyWaitingForPoll && (!genericHistoryHeld || initialImport || arrivalBatch?.truncated === true)) {
          hasBacklog = true;
        }
        // Carry a spent folder's lead without dropping arrivals already read in this folder.
        if (arrivalBatch?.budgetSpent || (budgetSpent && (initialImport || createArrivalFrom === undefined))) {
          hasBacklog = createsOwed = true;
          stoppedAt ??= {
            folder,
            uidValidity: String(curUidValidity),
            // The lowest UID this folder still owes. Not the newest-first front: learning that
            // costs the metadata fetch this refusal exists to skip, and "at or above this, none
            // of it was taken" is the true statement either way.
            uid: minOf(unknownUids, 0),
          };
          // A first import still reports folder counts and gives the other
          // group its share. A held create keeps its watermark below.
          if (!initialImport && createArrivalFrom === undefined && (largeFirstBytes === 0 || budget.messages <= 0)) break;
        }
        // Reported, never swallowed. The cursor written at the bottom of this loop ADVANCES over
        // these UIDs, so the caller owes each one a durable record first — see
        // {@link ChangeBatch.unanswered}, which is where that obligation is stated.
        for (const uid of withheldUids) {
          const failure = failedAlone?.get(uid);
          unanswered.push({ folder, uidValidity: String(curUidValidity), uid, ...(failure ? { failure } : {}) });
        }
        // Same contract, decided from RFC822.SIZE instead of a withheld answer — see
        // {@link ChangeBatch.oversize}: the caller records `mime_too_large` before the cursor
        // crosses these, and the body was deliberately never transferred.
        for (const o of refusedOnSize) {
          oversize.push({ folder, uidValidity: String(curUidValidity), uid: o.uid, size: o.size });
        }

        // A UIDVALIDITY reset makes every remembered UID meaningless, including a drain's
        // resume point. Drop it before anything can read it.
        if (uidValidityChanged) this.flagDrain.delete(folder);

        const drain = this.flagDrain.get(folder);
        let flagsTruncated = false;
        if (canFastPath || canFlagFallback) {
          // Flags only — no bodies, no envelopes: known UIDs are the only ones that can produce a
          // flag change; unknown ones are creates, handled above. Bounded, and resumable by UID:
          // `changedSince` is a fixed query that re-reports the identical set until the cursor
          // moves, so truncating at N without a resume point hands back the same N for ever. The
          // range starts at the drain's resume UID; the modseq stays the one the drain began on.
          // The FALLBACK runs this same loop with two differences: no `changedSince` (the server
          // cannot answer one), and a row is a change only when it diverges from the known-set
          // baseline. The resume machinery is shared, so "mark all read in Outlook" drains across
          // cycles; `sinceModseq`/`advanceTo` are inert in that mode — the folder cursor's
          // `highestModseq` is pinned "0" for a no-CONDSTORE server.
          const from = Math.max(drain?.resumeUid ?? 1, fromUid);
          const since = drain?.sinceModseq ?? prev?.highestModseq ?? "0";
          // The resume point is what this pass EXAMINED, not what it accepted. Seeded at `from -
          // 1` so `resumeUid: lastFlagUid + 1` reads "no progress" when nothing was accepted;
          // seeded at 0 the same expression wrote `resumeUid: 1` — START OVER, discarding every
          // UID earlier cycles reported. That mattered because the budget is shared: a folder
          // reaching this loop with the budget spent by INBOX rewound to 1, and a drain needing
          // four clean cycles, reset every third by an INBOX burst, never finishes — `hasBacklog`
          // true for ever, the first-import stamp never written. The starved-every-cycle residual
          // was real; the schedule above closes it — progress is guaranteed per cycle by
          // `allowance`. `allowance` can be 0 after rounding, so `flagsTruncated` does not imply
          // anything was accepted — a share bounds from above.
          const after = scanOrder.slice(folderIndex + 1).filter((f) => flagClaimants.has(f)).length;
          const unreserved = budget.flags - after * flagFloor;
          const share = flagClaimants.has(folder)
            ? Math.ceil(budget.flags / (after + 1))
            : unreserved;
          const allowance = Math.max(0, Math.min(
            budget.flags,
            folder === flagLead ? Math.max(share, unreserved) : share,
          ));
          let taken = 0;
          let lastFlagUid = from - 1;
          // ── THE FLAG BUDGET COUNTS CHANGES; THIS COUNTS ROWS, AND THEY ARE NOT THE SAME ────
          //
          // `taken` and `budget.flags` bound flag CHANGES. The two dispositions below that are
          // not changes — an unknown UID, and a row agreeing with the baseline — `continue`
          // without spending either, and on a provider whose CHANGEDSINCE is inert (iCloud, as
          // the note below records) EVERY row is one of those. So the drain streamed the whole
          // folder with no ceiling engaged at all. See {@link IMAP_FLAG_SCAN_MAX_ROWS} for why
          // this one truncates instead of refusing: the drain has a resume point, so stopping is
          // a bounded degrade that keeps every flag rather than a failed cycle.
          let examined = 0;
          const flagDeadline = this.readDeadline();
          const flagRanges = [{ from: fromUid, through: throughUid }, ...(arrivals ? [arrivals] : [])]
            .map((range) => ({ ...range, from: Math.max(range.from, from) }))
            .filter((range) => range.from <= range.through);
          const packedFlags = exchangeBackfill || (gmail && windowed) ? [...effectiveKnown]
            .filter(([uid, known]) => (canFastPath || known.seen != null) && currentSet.has(uid)
              && flagRanges.some((range) => uid >= range.from && uid <= range.through))
            .map(([uid]) => uid).sort((a, b) => a - b) : undefined;
          const packed = packedFlags === undefined ? undefined
            : uidSetChunks(exchangeBackfill ? packedFlags.slice(0, 512) : packedFlags, 512, 512);
          const commands = packed ?? [{ set: windowed
            ? flagRanges.map(({ from, through }) => `${from}:${through}`).join(",") : `${from}:*`, uids: [] }];
          let firstUnpaidFlag = exchangeBackfill ? packedFlags?.[512] ?? Infinity : Infinity;
          for (const command of commands) {
            if (this.historyTimeSpent()) {
              firstUnpaidFlag = Math.min(firstUnpaidFlag, command.uids[0] ?? Infinity);
              flagsTruncated ||= command.set !== "";
              break;
            }
            const packedSet = packed && new Set(command.uids);
            const flagRows = command.set ? this.client.fetch(
              command.set, { uid: true, flags: true },
              canFastPath ? { uid: true, changedSince: BigInt(since) } : { uid: true },
            ) : [];
            for await (const m of flagRows) {
              if (this.turn) this.turn.flagRows++;
              flagDeadline.check(folder);
              // This used to truncate, and the premise was false. It set `flagsTruncated` and
              // broke, arguing the drain's resume point keeps every flag — the resume point is
              // real; the stopping was not. Breaking out of an ImapFlow generator does not cancel
              // the FETCH: the driver keeps draining and the next folder's SELECT queues behind a
              // response nobody is reading, so a server willing to stream for ever wedged the cycle
              // while the pass reported a tidy truncation. A breach is now what it is: this server
              // sent an unreasonable number of rows, the connection is finished, this mailbox's
              // cycle fails. The ordinary truncation below (`taken >= allowance`) is untouched — a
              // response the server is finishing normally is a different event.
              if (++examined > IMAP_FLAG_SCAN_MAX_ROWS) {
                const becauseFlags = new ImapBoundExceeded(
                  "flag_scan_rows", IMAP_FLAG_SCAN_MAX_ROWS, examined, folder,
                );
                this.retireConnection(becauseFlags);
                throw becauseFlags;
              }
              // NOT A SKIP — an unknown UID was EXAMINED, and unknown-ness is the answer. It is a
              // create, sourced by the known-set diff above with its flags attached, so this pass
              // owes it nothing; leaving the cursor behind it only re-reads it from the server on
              // every later pass of the same drain. Safe to step over for the same reason it is
              // safe to ignore: `advanceTo` is the modseq observed when the drain STARTED, so it
              // is at or above this UID's modseq, and a flag change on it after the drain ends is
              // re-reported by the ordinary `changedSince` on the next cycle.
              if (packedSet && (!packedSet.has(m.uid) || m.flags === undefined)) continue;
              if (windowed && !flagRanges.some(({ from, through }) => m.uid >= from && m.uid <= through)) continue;
              const known = effectiveKnown.get(m.uid);
              if (!known) { lastFlagUid = m.uid; continue; }
              const seen = hasSeenFlag(m.flags);
              // Agreement with the baseline is not a change, on BOTH paths. A baseline the repo
              // could not state (`seen` null) is the only split: the fallback skips it — inventing
              // a divergence adopts a value nobody observed; the fast path reports it — CONDSTORE
              // named the row. This used to exempt the CONDSTORE path, a claim about the server
              // that is false on one people use: iCloud's CHANGEDSINCE is INERT, answering the
              // folder's own HIGHESTMODSEQ with every message, so every row was a "change", every
              // folder truncated every cycle, and the first-import stamp was unreachable for ever.
              // Why this cannot lose a flag: `KnownEntry.seen` IS `flag_state.observed_seen`, what
              // `applyExternalFlag` compares against — a suppressed row is one whose application
              // would answer `changed: false`. Monotone: it only suppresses no-ops.
              if (known.seen == null ? !canFastPath : known.seen === seen) {
                lastFlagUid = m.uid;
                continue;
              }
              // BOTH bounds. `taken` is this folder's share, `budget.flags` the cycle's hard cap —
              // the share is derived from the cap, so the second can only bite if a share was
              // rounded up past what was left.
              if (taken >= allowance || budget.flags <= 0) {
                flagsTruncated = true;
                if (!packedSet) break;
                firstUnpaidFlag = Math.min(firstUnpaidFlag, m.uid);
                continue;
              }
              flagChanges.push({
                type: "flag",
                locator: { folder, ref: makeRef(curUidValidity, m.uid) },
                seen,
              });
              budget.flags--;
              taken++;
              lastFlagUid = m.uid;
            }
          }
          if (packed) {
            flagsTruncated = Number.isFinite(firstUnpaidFlag);
            if (flagsTruncated) lastFlagUid = firstUnpaidFlag - 1;
          }
          if (flagsTruncated) {
            if (this.turn && this.turn.capReason === "none") this.turn.capReason = "flags";
            hasBacklog = true;
            this.flagDrain.set(folder, {
              resumeUid: lastFlagUid + 1,
              sinceModseq: since,
              // Captured ONCE, when the drain starts. See `FlagDrain.advanceTo`.
              advanceTo: drain?.advanceTo ?? String(mb.highestModseq ?? 0n),
            });
          } else {
            this.flagDrain.delete(folder);
          }
        }
        if (this.turn?.providerRefusal) throw this.historyCooldownError();
        // A UID given out since the last read with no letter behind it: one came and went. It may be the
        // letter being looked for, on its way to a folder this pass has read already.
        if (asked?.lookAgain && typeof selected.uidNext === "number") {
          const since = sameWindowEpoch && prev.uidNext > 0 ? prev.uidNext : 1;
          const here = currentUids.filter((uid) => uid >= since && uid < selected.uidNext!).length;
          if (selected.uidNext - since > here) {
            openedBeforePassing = new Map(openedSoFar);
            openedBeforePassing.delete(folder);
          }
        }
        // Deletes: previously-known UIDs that are gone, at their PRIOR epoch — or, on a UIDVALIDITY
        // change, every prior UID with the whole-folder proof read above.
        if (uidValidityChanged) settleReset();
        else {
          for (const [uid, { messageId }] of knownMap) {
            if (!currentSet.has(uid)) {
              deletes.push({ folder, uidValidity: priorUidValidity, uid, messageId });
            }
          }
        }

        // Read a page at a time, the letters the last pass missed may lie outside this pass's page.
        const missed = windowed && !uidValidityChanged ? asked?.lookAgain?.get(folder) ?? [] : [];
        if (missed.length > 0) {
          releaseKnown?.();
          releaseKnown = undefined;
          const reported = new Set(deletes.slice(before.deletes).map((d) => d.uid));
          const wanted = new Set(missed.filter((uid) => !reported.has(uid)));
          for (const uids = [...wanted].sort((a, b) => a - b); uids.length > 0;) {
            const from = uids[0]!;
            const through = uids.splice(0, uids.filter((uid) => uid < from + width).length).at(-1)!;
            const present = new Set(await this.enumerateUidWindow(from, through, folder));
            readingLocators = true;
            const page = await windows?.read(folder, String(curUidValidity), from, through);
            readingLocators = false;
            for (const { uid, messageId } of page?.rows ?? prev?.known ?? []) {
              if (wanted.delete(uid) && !present.has(uid)) deletes.push({ folder, uidValidity: priorUidValidity, uid, messageId });
            }
            page?.release();
          }
        }

        // The cursor is held PER FIELD — the three fields are held for different reasons.
        // `uidValidity`: an identity, not a watermark — held while anything is owed; the "0" → V
        // promotion in `sync.ts` is a first-time set. `uidNext`: held whenever creates were
        // truncated — the mail-safety one: Sent reads it, and a watermark above unfetched mail is
        // mail never enumerated again while `own_copy` guarantees no row exists to notice; the
        // only safe watermark is min(unknown UID not fetched). `highestModseq`: held only when
        // the FLAG pass truncated (or no CONDSTORE) — holding it for creates-truncation meant no
        // first baseline was ever published and no flag pass ever ran. A completed drain advances
        // only to where it BEGAN (`FlagDrain.advanceTo`). Residual: a `\Seen` toggled between a
        // create and the first baseline is never reported.
        if (resetReady && scanResetAfter !== undefined && cursor.readPriorEpoch) {
          releaseKnown?.();
          releaseKnown = undefined;
          const limit = 32;
          readingLocators = true;
          const prior = await cursor.readPriorEpoch(folder, String(curUidValidity), scanResetAfter, limit);
          readingLocators = false;
          let examined = 0;
          try {
            for (const row of prior.rows) {
              const id = row.messageId?.replace(/[<>]/g, "").trim();
              let gone = row.hasCurrentCopy;
              if (!gone && id) {
                if (this.now() >= cleanupUntil
                  || (this.cycleDeadline?.remainingMs() ?? Infinity) < IMAP_READ_DEADLINE_MS) break;
                let found: number[] | false;
                try {
                  found = await this.searchBounded({ header: { "message-id": id } }, { uid: true }, folder);
                } catch (err) {
                  if (err instanceof ImapBoundExceeded || this.lostConnection(err)
                    || (initialImport && isProviderRefusal(err))) {
                    stopAfterReadFailure(err, folder, folderIndex);
                  } else recordIncomplete(folder, `search_${readFailureKind(err)}`);
                  break;
                }
                if (found === false) {
                  recordIncomplete(folder, "search_unanswered");
                  break;
                }
                gone = found.length === 0;
              }
              scanResetAfter = makeRef(BigInt(row.uidValidity), row.uid);
              examined++;
              if (gone) {
                const deletion = { folder, uidValidity: BigInt(row.uidValidity), uid: row.uid, messageId: row.messageId };
                deletes.push(deletion);
                provedGone.add(deletion);
              }
            }
          } finally { prior.release(); }
          if (prior.rows.length < limit && examined === prior.rows.length) scanResetAfter = undefined;
        }
        let historyTruncated = truncated;
        let arrivalsTruncated = truncated;
        if (truncated && createArrivalFrom !== undefined) {
          const settled = new Set([...fetched.map((m) => m.uid), ...withheldUids, ...refusedOnSize.map((m) => m.uid)]);
          historyTruncated = unknownUids.some((uid) => uid < createArrivalFrom && !settled.has(uid));
          arrivalsTruncated = unknownUids.some((uid) => uid >= createArrivalFrom && !settled.has(uid));
        }
        if (ranked) historyTruncated = true;
        const waitingForBytes = meteredHistory && (historyPaused || this.historyRetryAt > this.now());
        const windowHeld = windowed && (historyTruncated || flagsTruncated || historyPaused);
        if (waitingForBytes && (historyTruncated || (windowed && fromUid < historyHigh))) createsOwed = true;
        if ((arrivalsTruncated && createArrivalFrom !== undefined) ||
          (meteredHistory && historyTruncated && !waitingForBytes && !historyWaitingForPoll)) {
          hasBacklog = createsOwed = true;
        }
        let heldFrom = heldHistory;
        if (pageEnds.length > 1 && historyTruncated && !flagsTruncated) {
          const settled = new Set([...fetched.map((m) => m.uid), ...withheldUids, ...refusedOnSize.map((m) => m.uid)]);
          const unpaid = minOf(unknownUids.filter((uid) => !settled.has(uid)), throughUid + 1);
          for (const end of pageEnds) if (end < unpaid) heldFrom = end + 1;
        }
        if (moreWindows) {
          createsOwed = true;
          if (!waitingForBytes && !historyWaitingForPoll && (!genericHistoryHeld || initialImport || arrivalBatch?.truncated === true)) hasBacklog = true;
        }
        if (scanResetAfter !== undefined && (resetReady || !waitingForBytes) && !incompleteFolders.includes(folder)) {
          hasBacklog = true;
        }
        // Advancing the live watermark cannot also acknowledge the older UIDs. Give the held
        // history its own cursor so it stays metered after the membership cache is gone.
        const nextUnpagedWatermark = unpagedExchange && liveEpoch.known
          && Number.isSafeInteger(mailboxHigh) && mailboxHigh >= Math.max(1, savedWatermark)
          && (savedWatermark === 0 || (createArrivalFrom !== undefined && !arrivalsTruncated))
          ? mailboxHigh : undefined;
        const scanNextUid = !windowed ? (nextUnpagedWatermark !== undefined && historyTruncated ? 1 : undefined)
          : !historyDone && windowHeld ? heldFrom : moreWindows ? nextHistoryFrom : scanResetAfter === undefined ? 0 : undefined;
        // THE FIRST WATERMARK SITS ABOVE THE LETTERS ALREADY STORED, NOT AT UIDNEXT. A folder whose
        // window sweep began after a newest-first import holds its newest letters already; placed at
        // UIDNEXT, the watermark turned every letter received since then into history, read at the
        // very end of the sweep. Above the highest stored letter, the gap is read as arrivals on the
        // next passes while the sweep goes on below it, including in Sent.
        let firstWatermark = mailboxHigh;
        const canPublishFirstWatermark = !windowHeld || descending || gmail || providerPolicy?.provider === "exchange";
        if (windowed && !descending && savedWatermark === 0 && canPublishFirstWatermark && moreWindows && sameWindowEpoch) {
          readingLocators = true;
          const stored = await this.highestKnownUid(windows, prev.known, folder, String(curUidValidity), throughUid + 1, mailboxHigh - 1);
          readingLocators = false;
          if (stored !== undefined) firstWatermark = stored + 1;
        }
        const nextWatermark = !windowed ? nextUnpagedWatermark
          : savedWatermark === 0 ? (canPublishFirstWatermark ? firstWatermark : 0)
          : arrivalThrough === undefined || arrivalsTruncated || flagsTruncated ? savedWatermark : arrivalThrough + 1;
        if (createArrivalFrom !== undefined ? arrivalsTruncated : truncated && !windowed) notSeen++;
        if (arrivalThrough !== undefined && arrivalThrough + 1 < mailboxHigh) {
          notSeen++;
          hasBacklog = true;
          createsOwed = true;
        }
        // For the folder skip the row keeps the value of the SELECT that BEGAN the sweep. A later one
        // would cover a flag changed in a window already read, and the folder would look unchanged.
        const sweptFrom = this.folderSkip === undefined || !windowed || !caps.condstore ? undefined
          : sweepBegins ? String(selected.highestModseq ?? 0n) : sameWindowEpoch ? prev.highestModseq : "0";
        const advanceTo = drain && !flagsTruncated
          ? drain.advanceTo
          : String(mb.highestModseq ?? 0n);
        newFolders[folder] = {
          // ── THE EPOCH IS NOT A PROGRESS CURSOR, AND HOLDING IT BACK IS A WEDGE ────────────
          //
          // A truncated page holds `uidNext` and `highestModseq` because a cursor that advances
          // past unread work loses mail. UIDVALIDITY is not that kind of value: it names WHICH
          // numbering the other two live in. Held back across a reset, the next cycle sees the
          // change again, empties the known-set again, re-emits every prior UID as a delete
          // again — the same slice for ever. Publishing it means the
          // two epoch-scoped cursors must go cold with it: `prev.uidNext` counts UIDs that no
          // longer exist, and the Sent watermark reads it, so carrying it into a new epoch would
          // strand every message below it.
          ...(scanNextUid === undefined ? {} : { scanNextUid }),
          ...(scanResetAfter === undefined ? {} : { scanResetAfter }),
          uidValidity: windowed || nextUnpagedWatermark !== undefined || uidValidityChanged || !(truncated || flagsTruncated)
            ? String(curUidValidity)
            : (prev?.uidValidity ?? "0"),
          uidNext: nextWatermark ?? (uidValidityChanged && truncated ? 0 : truncated ? (prev?.uidNext ?? 0) : mb.uidNext),
          // …AND THE MODSEQ BASELINE IS EPOCH-SCOPED TOO, which the uidNext line above learned
          // first. A modseq remembered under the old epoch names nothing in the new one, and it
          // is the value `canFastPath` asks `changedSince` for — so it goes cold with the epoch
          // exactly where `prev` would otherwise be carried. A value read from the SERVER THIS
          // PASS is fine and is published unchanged.
          highestModseq: sweptFrom ?? (flagsTruncated || !caps.condstore
            ? (uidValidityChanged ? "0" : (prev?.highestModseq ?? "0"))
            : advanceTo),
          // THE SERVER'S OWN COUNT, which this SELECT already answered and which was discarded
          // here for the whole life of the adapter . It is deliberately NOT held back
          // under truncation the way the three cursors above are: a cursor that advances past
          // unread work loses mail, so truncation must hold it — but a COUNT is just what the
          // folder holds right now, and reporting last cycle's total for a folder that is
          // visibly growing is the one thing a progress strip must not do.
          ...(typeof mb.exists === "number" ? { serverExists: mb.exists } : {}),
        };
        if (folderSkip) {
          if (sweepBegins) folderSkip.began(folder);
          if (asked?.lookAgain === undefined) folderSkip.found(folder, {
            arrived: creates.length > before.creates, gone: deletes.length > before.deletes,
            flagged: flagChanges.length > before.flags,
          });
        }
        // What the SERVER said about INBOX at the moment this scan read it — NOT the cursor value
        // above, which deliberately holds back under truncation. {@link rearmWatch} compares the
        // re-arm SELECT's uidNext against this to close the scan→re-arm blind window: a message
        // that arrives after this read and before the visit's last folder op emits `exists` into
        // whatever folder is then selected (or into nothing), and the re-arm's own SELECT absorbs
        // it into a fresh baseline — silently, without this record to diff against.
        if (folder === "INBOX") {
          this.lastInboxWalk = this.lastInboxSeen = { uidValidity: String(curUidValidity), uidNext: mb.uidNext ?? 0 };
        }
        // A full read that found NOTHING is the only one a later SELECT may stand in for: every
        // report this folder could make is empty, its cursor advanced whole, and the keys exist.
        const foundNothing = print !== null && !uidValidityChanged && !truncated && !flagsTruncated
          && unknownUids.length === 0 && withheldUids.length === 0 && refusedOnSize.length === 0
          && deletes.length === reportsBefore.deletes && flagChanges.length === reportsBefore.flags
          && setAsideStale.length === reportsBefore.stale
          && typeof selected.uidNext === "number" && typeof selected.exists === "number"
          && (!caps.condstore || selected.highestModseq != null);
        if (foundNothing && print !== null) {
          this.quietReads.set(folder, {
            uidValidity: String(selected.uidValidity), uidNext: selected.uidNext!, exists: selected.exists,
            modseq: caps.condstore ? String(selected.highestModseq) : null,
            cursor: newFolders[folder]!, print, atMs: quietSince ?? this.now(),
          });
        }
        if (scanFailure) break;
      } catch (err) {
        if (readingLocators) throw err;
        const stopRead = this.noteHistoryRefusal(err) || err instanceof ImapBoundExceeded || this.lostConnection(err)
          || (initialImport && isProviderRefusal(err));
        creates.length = before.creates;
        deletes.slice(before.deletes).forEach((d) => provedGone.delete(d));
        deletes.length = before.deletes;
        flagChanges.length = before.flags;
        unanswered.length = before.unanswered;
        oversize.length = before.oversize;
        setAsideStale.length = before.stale;
        Object.assign(budget, before.budget);
        hasBacklog = before.hasBacklog;
        createsOwed = before.createsOwed;
        if (before.drain) this.flagDrain.set(folder, before.drain);
        else this.flagDrain.delete(folder);
        if (stopRead) {
          stopAfterReadFailure(err, folder, folderIndex);
          break;
        }
        fetchRefusal ??= imapFetchRefusal(err);
        recordIncomplete(folder, `read_${readFailureKind(err)}`);
      } finally {
        releaseKnown?.();
        this.historyDeadline = Infinity;
        this.historyBodyUids = 0;
        this.chargeHistoryMIME = false;
        lock.release();
      }
    }

    // A REMEMBERED FOLDER AN ANSWERED LIST LEFT OUT IS ASKED BY NAME, and it goes only on the
    // server's own statement that it does not exist. An EMPTY one is asked too: the folder list is
    // read from these rows, so a folder with no letters that is never asked stays listed for ever.
    // Letters need their epoch to be believed; an empty folder carries none. A folder the rule
    // excludes or the ceiling passes over is still LISTED, so never asked; Sent-shaped names never
    // are either. Held while creates are owed: a folder renamed elsewhere must meet its new
    // folder's creates in this pass, or it reads as a delete.
    const organizerFoldersUnread = organizerFoldersSkipped || OHMAIL_FOLDERS.some((folder) => {
      const known = this.listedOwnFolders.has(folder) || this.createdOwnFolders.has(folder)
        || epochOf(stored.get(folder)?.uidValidity).known
        || (folder === NEWS_FOLDER && epochOf(stored.get(LEGACY_NEWS_FOLDER)?.uidValidity).known);
      return known && (this.organizerFolderRefused(folder) || !scanFolders.includes(folder));
    });
    const foldersGone: string[] = [];
    if (!organizerFoldersUnread && listedPaths !== null && !this.turn?.providerRefusal
      && stoppedAt === undefined && !createsOwed && incompleteFolders.length === 0) {
      const scanned = new Set(scanFolders);
      /* PAST THE CEILING the same holds: a folder renamed to a name the cap leaves unread never
         meets its creates, so a vanished folder WITH letters is unknown while any listed folder
         goes unread, and is asked again next pass. An empty one has nothing to lose and still goes. */
      const unread = this.passiveOverflow.length > 0;
      for (const [name, prev] of stored) {
        if (scanned.has(name) || listedPaths.has(name)
          || (OHMAIL_FOLDERS as readonly string[]).includes(name)) continue;
        if (SENT_SHAPED_PATHS.includes(name.toLowerCase())) continue;
        if (unread && (cursor.knownWindows !== undefined || prev.known.length > 0)) continue;
        const epoch = epochOf(prev.uidValidity);
        if (prev.known.length > 0 && !epoch.known) continue;
        // Ask for the legacy News name itself. The resolver would point to News.
        const path = name === LEGACY_NEWS_FOLDER ? this.toServerPathRaw(name) : this.toServerPath(name);
        if (!(await this.folderStatedGone(path))) continue;
        foldersGone.push(name);
        if (epoch.known) {
          for (const k of prev.known) {
            deletes.push({ folder: name, uidValidity: BigInt(epoch.value), uid: k.uid, messageId: k.messageId });
          }
        }
        // Carried, so the cycle's epoch guard believes these deletes at the epoch they name.
        newFolders[name] = { uidValidity: prev.uidValidity, uidNext: prev.uidNext, highestModseq: prev.highestModseq };
      }
    }

    // Did anything arrive, while this pass went on, in a folder opened before one a letter passed through?
    // A pass cut short has not seen everything as it is, and its connection may be gone.
    const cutShort = stoppedAt !== undefined || scanFailure !== undefined || overrun !== undefined;
    // Where folders may stay closed, a LIST with an old STATUS has kept one closed before: each is opened and asked itself.
    const askItself = folderSkip === undefined ? undefined : async (folder: string) => {
      const { lock } = await select(folder);
      try {
        return placeOf(this.client.mailbox as MailboxObject);
      } finally {
        lock.release();
      }
    };
    if (openedBeforePassing && !cutShort && notSeen === 0
      && await this.arrivedSince(openedBeforePassing, listedPaths, askItself)) notSeen++;

    // THE FOLDER SKIP'S CHECK ON ITSELF: does the server state NOW what was just found in a folder it
    // called unchanged? Asked the way the folder was judged, and of no folder while it is selected.
    const suspects = folderSkip?.suspects ?? [];
    if (folderSkip && suspects.length > 0) {
      let restated: ReadonlyMap<string, FolderStatus> = new Map();
      try {
        if (suspects.some((folder) => judgedByList.has(folder))) {
          if (this.client.mailbox && this.client.mailbox.path !== this.toServerPath("INBOX")) (await select("INBOX")).lock.release();
          restated = new Map((await this.listBounded({
            statusQuery: { messages: true, uidNext: true, highestModseq: true, uidValidity: true },
          })).flatMap((entry) => (entry.status ? [[this.toCanonical(entry.path), entry.status] as const] : [])));
        }
      } catch { /* no answer: the question stays unresolved */ }
      for (const folder of suspects) {
        const status = judgedByList.has(folder) ? restated.get(folder) : undefined;
        let keys = status && folderKeysOf(status, status.messages);
        if (!judgedByList.has(folder)) {
          try {
            const { lock } = await select(folder);
            const mb = this.client.mailbox as MailboxObject;
            keys = folderKeysOf(mb, mb.exists);
            lock.release();
          } catch { /* as above */ }
        }
        folderSkip.settle(folder, keys);
      }
    }

    // Hosts that distinguish polls from wakes retain the completed sweep across both and across restarts.
    // So does a pass that missed a letter for the first time, for the one that looks for it: else that
    // one would sweep everything again.
    const lookFollows = cursor.knownWindows !== undefined
      && deletes.some(({ folder, uid }) => asked?.lookAgain?.get(folder)?.includes(uid) !== true);
    if (asked?.startHistorySweep === undefined && !hasBacklog && stoppedAt === undefined && !lookFollows) {
      for (const fc of Object.values(newFolders)) {
        if (fc.scanNextUid === 0) delete fc.scanNextUid;
      }
    }

    // Cleared when the pass reached the end, so a completed first sync stops leading with a
    // folder that owes nothing.
    this.budgetStop = stoppedAt;
    if (fetchRefusal && !scanFailure) {
      try { this.opts.onFetchRefused?.(fetchRefusal); } catch { /* diagnostics do not affect the scan */ }
    }
    const orderedCreates = ranked ? this.settledTrialPrefix(ranked, creates, unanswered, oversize) : creates;
    const correlated = correlateMoves(orderedCreates, deletes);
    const asDelete = (d: InternalDelete): Change => ({
      type: "delete", locator: { folder: d.folder, ref: makeRef(d.uidValidity, d.uid) },
    });
    // A proved-gone delete that paired with a create elsewhere is a move and is not in this list.
    const resetGone = correlated.deletes.filter((d) => provedGone.has(d));
    // A clean walk publishes the same cursors it started with. Even one changed
    // cursor, deferred folder or new known set needs a confirming walk.
    if (startProof && !cursor.knownWindows && !hasBacklog && !stoppedAt && !overrun && !scanFailure
      && !unanswered.length && !oversize.length && !creates.length && !deletes.length && !flagChanges.length
      && !incompleteFolders.length && !foldersGone.length && !unreadableCursors.length && !this.flagDrain.size
      && scanFolders.every(name => {
        const next = newFolders[name];
        const prev = stored.get(name);
        return next && prev && next.scanNextUid === undefined && next.scanResetAfter === undefined
          && sameEpoch(epochOf(next.uidValidity), epochOf(prev.uidValidity)) && next.uidNext === prev.uidNext
          && next.highestModseq === prev.highestModseq
          && this.unchangedPassive(listStatus.get(name),prev,caps.condstore);
      })) this.published = startProof;
    return {
      // `ownAuthored` is stamped HERE, on pure creates only, and not inside `correlateMoves`.
      // A create the correlator paired with a delete is a MOVE into Sent — the
      // user filed an existing message there from another folder — and the existing
      // `adopt_external` path is the right answer for that. Tagging it would route it through
      // `own_copy`, which writes nothing, leaving the row pointing at a UID that no longer
      // exists.
      creates: this.createChanges(correlated.creates, sentFolder, passiveFolders, junkFolder),
      moves: correlated.moves,
      flagChanges,
      deletes: correlated.deletes.filter((d) => !provedGone.has(d)).map(asDelete),
      newCursor: { folders: newFolders },
      hasBacklog,
      ...(this.historyRetryAt > this.now() ? { historyRetryAt: this.historyRetryAt } : {}),
      ...(incompleteFolders.length > 0 ? { incompleteFolders, incompleteReasons } : {}),
      ...(organizerFoldersUnread ? { organizerFoldersUnread: true as const } : {}),
      ...(scanFailure ? { scanFailure } : {}),
      ...(stoppedAt ? { budgetStop: stoppedAt } : {}),
      unanswered,
      oversize,
      ...(unreadableCursors.length > 0 ? { rebootstrapped: unreadableCursors } : {}),
      ...(foldersGone.length > 0 ? { foldersGone } : {}),
      ...(resetGone.length > 0 ? { resetGone: resetGone.map(asDelete) } : {}),
      ...(overrun !== undefined ? { overrun } : {}),
      ...(setAsideStale.length > 0 ? { setAsideStale } : {}),
      ...(initialImport || ranked ? {}
        : { notSeen: notSeen + Number(cutShort) }),
      ...(folderSkip ? { flagApplied: (folder: string) => folderSkip.applied(folder) } : {}),
      ...(unchangedFolders === scanOrder.length && creates.length === 0 && deletes.length === 0
        && flagChanges.length === 0 && setAsideStale.length === 0 && !hasBacklog
        && stoppedAt === undefined && overrun === undefined && unreadableCursors.length === 0
        ? { unchanged: true } : {}),
    };
  }

  /**
   * Has one of these folders, none of them selected, given out a UID or been made anew since, or has a folder been made
   * that `listed` does not know? No answer reads as yes.
   */
  private async arrivedSince(
    opened: ReadonlyMap<string, string>, listed: ReadonlySet<string> | null,
    askItself?: (folder: string) => Promise<string>,
  ): Promise<boolean> {
    try {
      const withStatus = this.client.capabilities?.has?.("LIST-STATUS") ?? false;
      const now = new Map((await this.listBounded(withStatus ? {
        statusQuery: { messages: true, uidNext: true, highestModseq: true, uidValidity: true },
      } : undefined)).map((entry) => [this.toCanonical(entry.path), entry.status && placeOf(entry.status)] as const));
      if ([...now.keys()].some((folder) => !listed?.has(folder))) return true;
      for (const [folder, place] of opened) {
        if (askItself) {
          if (await askItself(folder) !== place) return true;
          continue;
        }
        const answer = withStatus ? undefined : await this.folderKeys(folder, { fresh: true });
        if ((answer?.k === "keys" ? placeOf(answer.keys) : now.get(folder)) !== place) return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  private createChanges(
    rows: InternalCreate[], sentFolder: string | null = null,
    passiveFolders: ReadonlySet<string> = new Set(), junkFolder: string | null = null,
  ): Change[] {
    return rows.map((c): Change => ({
        type: "create",
        locator: {
          folder: c.folder, ref: makeRef(c.uidValidity, c.uid),
          ...(c.rfc822Size !== undefined ? { rfc822Size: c.rfc822Size } : {}),
        },
        raw: c.raw,
        seen: c.seen,
        // The server's receive time, for the pipeline's screening cutoff. Only on pure creates:
        // a correlated MOVE is the user filing an existing message and never reaches the gate.
        ...(c.internalDate ? { internalDate: c.internalDate } : {}),
        ...(c.exchangeHistory ? { exchangeHistory: true } : {}),
        ...(sentFolder !== null && c.folder === sentFolder ? { ownAuthored: true } : {}),
        // Passive presence, stamped by the only component that knows. `Change.passive` is on
        // `ownAuthored`'s precedent: the pipeline cannot derive it, because "is this one of the
        // customer's own folders" is a fact about the server's folder inventory and this class is
        // the only thing that has LISTed it — guessing from the folder name would re-implement
        // `passiveFolderExclusion` and get Sent wrong on every no-SPECIAL-USE server. Stamped on
        // pure creates only: a correlated MOVE into a passive folder is the customer filing mail
        // we already hold, and `adopt_external` already answers that — it follows their hand and
        // writes `last_set_by = 'external'` itself.
        ...(passiveFolders.has(c.folder) ? { passive: true } : {}),
        ...(junkFolder !== null && c.folder === junkFolder ? { junk: true } : {}),
        ...(c.oversizeBytes !== undefined ? { oversizeBytes: c.oversizeBytes } : {}),
        ...(c.structure !== undefined ? { structure: c.structure } : {}),
        ...(c.fingerprintV2 !== undefined ? { fingerprintV2: c.fingerprintV2 } : {}),
        ...(c.useFingerprintV2 === true ? { useFingerprintV2: true } : {}),
        ...(c.attachments !== undefined ? { attachments: c.attachments } : {}),
      }));
  }

  /**
   * Re-read named UIDs of one folder — see {@link MailboxAdapter.fetchByUid}; these notes are
   * mechanics. Every named UID gets an answer: `creates ∪ absent ∪ oversize` is exactly the set
   * asked about, `absent` derived by subtraction because RFC 3501 lets a `UID FETCH` return fewer
   * with no signal. Not through `fetchCapped`, deliberately: that is the worker's memory bound,
   * and a handful of retry UIDs would evict `arrivalDatesFor`'s cache, making the next
   * `changesSince` re-fetch metadata for the whole unknown set. The size pre-check is not an
   * optimisation: a UID over `opts.maxBytes` is reported without its body — the reachable
   * failures are deterministic in the raw bytes.
   */
  async fetchByUid(
    folder: string, uids: readonly number[], opts: FetchByUidOptions = {},
  ): Promise<TargetedFetch> {
    if (this.organizerFolderRefused(folder)) throw this.organizerFolderError();
    const wanted = [...new Set(uids)].filter((u) => Number.isInteger(u) && u > 0);
    // The Sent path BEFORE the lock: `findSentForScan` may issue LIST, and imapflow's mailbox lock
    // is not re-entrant. Resolved DIRECTLY rather than through `foldersToScan`, whose LIST-STATUS
    // arm re-lists the whole folder inventory on every call — a caller that fetches in chunks
    // (the junk-restore pass) was paying one full LIST per four messages for a
    // value `findSentForScan` memoises for the connection's life. The watched-set guard is
    // `foldersToScan`'s own, byte for byte, so the `ownAuthored` stamp below is unchanged.
    const nowMs = Date.now();
    // A POSITIVE resolution the adapter already holds OUTRANKS a cached negative: the scan or
    // the send path can learn the Sent folder inside the TTL window, and a retry from that
    // folder must reach `planChange` WITH the `ownAuthored` stamp — un-stamped, the user's own
    // outbound mail routes as inbound (round 4's finding). `findSentForScan` answers a known
    // positive from its fields without a LIST, so honouring it costs nothing.
    const knownPositive = this.sentFolder ?? this.scanSentFolder;
    let sent: string | null;
    if (knownPositive !== null || this.targetedSent === null
      || nowMs - this.targetedSent.at > ImapAdapter.TARGETED_SENT_TTL_MS) {
      const resolvedSent = await this.findSentForScan();
      sent = resolvedSent !== null && !(WATCHED_FOLDERS as readonly string[]).includes(resolvedSent)
        ? resolvedSent : null;
      this.targetedSent = { value: sent, at: nowMs };
    } else {
      sent = this.targetedSent.value;
    }
    if (wanted.length === 0) return { uidValidity: "0", creates: [], absent: [], oversize: [] };

    const lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(folder)));
    try {
      const mb = this.client.mailbox as MailboxObject;
      const curUidValidity = mb.uidValidity;
      const oversize: number[] = [];
      const take: number[] = [];
      const seen = new Set<number>();
      const sizes = new Map<number, number>();
      const asked = new Set(wanted);
      for await (const m of this.client.fetch(
        [...wanted], { uid: true, size: true }, { uid: true },
      )) {
        // Existence only: a server that states no size keeps its letters. A stated size is never
        // overwritten by a flag change, which states none.
        if (!askedRow(m, asked, "uid")) continue;
        seen.add(m.uid);
        if (askedRow(m, asked, "size")) sizes.set(m.uid, m.size as number);
        else if (!sizes.has(m.uid)) sizes.set(m.uid, 0);
      }
      for (const uid of wanted) {
        if (!seen.has(uid)) continue;
        if (opts.maxBytes !== undefined && (sizes.get(uid) ?? 0) > opts.maxBytes) oversize.push(uid);
        else take.push(uid);
      }

      const creates: Change[] = [];
      /* THE RE-READ IS BYTE-ACCOUNTED AS THE PASS IS: a body past its own declared size's
         ceiling retires the connection and names its message, in both body loops below. */
      const overrunGuard = (m: FetchMessageObject): void => {
        const arrived = sourceBytes(m).length;
        const ceiling = messageOverrunCeiling(sizes.get(m.uid));
        if (arrived <= ceiling) return;
        const because = new ImapBoundExceeded(
          "body_overrun", ceiling, arrived, folder, { uidValidity: String(curUidValidity), uid: m.uid },
        );
        this.retireConnection(because);
        throw because;
      };
      /** The UIDs a create was made for — `fetchSized`'s rule: the first reply with its bytes. */
      const answered = new Set<number>();
      if (take.length > 0) {
        const taken = new Set(take);
        for await (const m of this.client.fetch(
          take,
          { uid: true, flags: true, envelope: true, source: true, internalDate: true, bodyStructure: true },
          { uid: true },
        )) {
          overrunGuard(m);
          if (!askedRow(m, taken, "source") || answered.has(m.uid)) continue;
          answered.add(m.uid);
          creates.push({
            type: "create",
            locator: { folder, ref: makeRef(curUidValidity, m.uid), ...(sizes.has(m.uid) ? { rfc822Size: sizes.get(m.uid) } : {}) },
            raw: sourceBytes(m),
            seen: hasSeenFlag(m.flags),
            // Same stamp, same guard as `changesSince` — a re-read must reach the gate with the
            // same age evidence the first read did, or a retry would route differently.
            ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
              ? { internalDate: m.internalDate }
              : {}),
            // The SAME stamp `changesSince` applies, from the same resolution. Omitting it would
            // route a retried Sent message through `new` instead of `own_copy` and file the user's
            // own reply as an inbound message.
            ...(sent !== null && folder === sent ? { ownAuthored: true } : {}),
            ...wholeSourceFields(sourceBytes(m), m.bodyStructure, sizes.get(m.uid)),
          });
        }
      }
      // A UID the body fetch withheld is not necessarily gone. This used to read "expunged
      // between the two commands" and let the subtraction drop it into `absent` — a durable lie:
      // `sync.ts` closes an `absent` UID as `gone_from_server` and deletes its failure row, so a
      // message still on the server stops being owed by anything. The premise is false on a real
      // server: iCloud answers `RFC822.SIZE` for a quoted-string `Message-ID` and omits that
      // message from any fetch requesting ENVELOPE. So ask again without the field, as the batch
      // path does; only a UID still missing after the envelope-free retry is treated as gone — it
      // failed two different commands, the strongest evidence this protocol offers.
      const withheld = take.filter((u) => !answered.has(u));
      if (withheld.length > 0) {
        const again = new Set(withheld);
        const retried = (m: FetchMessageObject): void => {
          overrunGuard(m);
          if (!askedRow(m, again, "source") || answered.has(m.uid)) return;
          answered.add(m.uid);
          creates.push({
            type: "create",
            locator: { folder, ref: makeRef(curUidValidity, m.uid), ...(sizes.has(m.uid) ? { rfc822Size: sizes.get(m.uid) } : {}) },
            raw: sourceBytes(m),
            seen: hasSeenFlag(m.flags),
            ...(m.internalDate instanceof Date && Number.isFinite(m.internalDate.getTime())
              ? { internalDate: m.internalDate }
              : {}),
            ...(sent !== null && folder === sent ? { ownAuthored: true } : {}),
            ...wholeSourceFields(sourceBytes(m), m.bodyStructure, sizes.get(m.uid)),
          });
        };
        for await (const m of this.client.fetch(
          withheld,
          { uid: true, flags: true, source: true, internalDate: true, bodyStructure: true },
          { uid: true },
        )) retried(m);
        const bare = withheld.filter((u) => !answered.has(u));
        if (bare.length > 0) {
          for await (const m of this.client.fetch(bare, STRUCTURE_FREE_LAST_RESORT, { uid: true })) retried(m);
        }
      }
      // Asked for: a UID over the MIME ceiling comes back as its header block, as in `changesSince`.
      const overCeiling = oversize.flatMap((uid) => {
        const size = sizes.get(uid) ?? 0;
        return size > MAX_RAW_MESSAGE_BYTES ? [{ uid, size }] : [];
      });
      const heads = opts.oversizeHeads === true ? await this.oversizeHeads(folder, curUidValidity, overCeiling) : [];
      for (const h of heads) {
        creates.push({
          type: "create",
          locator: { folder, ref: makeRef(curUidValidity, h.uid) },
          raw: h.raw,
          seen: h.seen,
          oversizeBytes: h.oversizeBytes!,
          ...(h.internalDate ? { internalDate: h.internalDate } : {}),
          ...(sent !== null && folder === sent ? { ownAuthored: true } : {}),
        });
      }
      const headed = new Set(heads.map((h) => h.uid));
      const refused = oversize.filter((u) => !headed.has(u));
      const returned = new Set(creates.map((c) => parseRef(c.locator.ref).uid));
      return {
        uidValidity: String(curUidValidity),
        creates,
        absent: wanted.filter((u) => !seen.has(u) || (!returned.has(u) && !refused.includes(u))),
        oversize: refused,
      };
    } finally {
      lock.release();
    }
  }

  /**
   * The fingerprint of a message's raw bytes, or null when they could not be parsed.
   *
   * Used ONLY by {@link move}'s no-COPYUID fallback to tell our message from another that shares
   * its Message-ID. A parse failure is null rather than a throw: a candidate we cannot fingerprint
   * simply is not a match, which is the safe direction — it produces a {@link MoveVerifyError}
   * instead of a wrong locator.
   */
  private static async fingerprintOf(raw: Buffer | string | null | undefined): Promise<string | null> {
    if (raw == null) return null;
    try {
      return messageFingerprint(await normalizeMime(raw));
    } catch {
      return null;
    }
  }

  /**
   * Everything the destination can tell us about a message we are about to put there, read under
   * one destination lock: the UID validity, the UIDs sharing the message's `Message-ID`, and the
   * subset that are byte-for-byte OUR message by full fingerprint. `candidates` and `matches` are
   * returned separately because the gap between them is the whole signal: a shared `Message-ID`
   * means nothing (anyone may name one the mailbox holds), a fingerprint match covers every field
   * a sender chooses. With `sourceFingerprint` null, `matches` is empty by construction — the
   * safe direction at both call sites: a refusal rather than a guess.
   */
  private async destinationLook(
    dstPath: string, messageId: string | null, sourceFingerprint: string | null, beforeWrite: string | null = null,
  ): Promise<{ uidValidity: bigint; candidates: number[]; matches: number[] }> {
    const lock = beforeWrite === null
      ? await this.bounded(this.client.getMailboxLock(dstPath), dstPath)
      : await this.destinationLock(dstPath, beforeWrite);
    try {
      const uidValidity = (this.client.mailbox as MailboxObject).uidValidity;
      const inner = messageId ? messageId.replace(/[<>]/g, "").trim() : "";
      const found = inner
        ? await this.searchBounded({ header: { "message-id": inner } }, { uid: true }, dstPath)
        : [];
      const candidates = Array.isArray(found) ? found : [];
      const matches: number[] = [];
      if (sourceFingerprint !== null) {
        // The worst count-to-bytes multiplier in this file: the loop below fetches a full message
        // body per candidate. Message-IDs are meant to be unique, so the honest count is 0 or 1 —
        // but the count comes from a SEARCH the server answers, and ten thousand UIDs turn one
        // move into ten thousand body downloads on the worker's shared connection. {@link
        // IMAP_SEARCH_MAX_UIDS} bounds the array and is far too loose to bound this, hence the
        // second, tighter ceiling ({@link IMAP_CANDIDATE_BODY_PROBES_MAX}). Past it the move
        // REFUSES rather than adopting a prefix: with more identically-identified candidates than
        // the probe budget, the pre-check cannot establish which message it is looking at.
        if (candidates.length > IMAP_CANDIDATE_BODY_PROBES_MAX) {
          throw new ImapBoundExceeded(
            "candidate_body_probes", IMAP_CANDIDATE_BODY_PROBES_MAX, candidates.length, dstPath,
          );
        }
        // And the count ceiling alone is not enough, because one body is unbounded: a candidate
        // count of ONE satisfies the ceiling and says nothing about bytes, and `fetchOne(..., {
        // source: true })` materialises the whole literal before this code sees it. `download`
        // with `maxBytes` instead — {@link fetchRaw}'s instrument, for the same reason: it stops
        // at a CHUNK boundary, the loop declines to ask for the next one, the socket stays clean.
        // A body that reaches the ceiling cannot be the message we are looking for (ours was
        // refused above that size before it was stored), so it is skipped rather than
        // fingerprinted — a truncated body would fingerprint to a value that matches nothing, the
        // same outcome by accident, and an accident is not a guard.
        for (const candidate of candidates) {
          // `+ 1`, and it is the difference between a ceiling and a silent truncation. Asking for
          // exactly `MAX_RAW_MESSAGE_BYTES` makes the driver emit exactly that many bytes and
          // stop, so `total > MAX` can never be true and the read looks complete. The truncated
          // prefix is then fingerprinted — and a prefix can MATCH: a source whose meaningful
          // content ends before the cap fingerprints identically to its own truncation. The
          // consequence is not a slow move but the WRONG one: `move` adopts a stranger's
          // destination UID and then expunges the real source. One extra byte makes saturation
          // observable, and a saturated read is treated as UNVERIFIABLE rather than as evidence.
          const probe = await this.bounded(this.client.download(
            String(candidate), undefined, { uid: true, maxBytes: MAX_RAW_MESSAGE_BYTES + 1 },
          ), dstPath);
          if (!probe || !probe.content) continue;
          const chunks: Buffer[] = [];
          let total = 0;
          let over = false;
          for await (const chunk of probe.content) {
            const buf = chunk as Buffer;
            total += buf.length;
            if (total > MAX_RAW_MESSAGE_BYTES) { over = true; break; }
            chunks.push(buf);
          }
          // Drained to the end even when already over, exactly as `fetchRaw` argues: draining is
          // what leaves the connection usable, and it is bounded by the ceiling. Saturation is
          // `over`, and nothing else — the `+ 1` above makes that exact. This read `>=
          // MAX_RAW_MESSAGE_BYTES` for one round, reasoning a read stopping AT the cap might be
          // cut short; with the limiter asked for `MAX + 1` a genuine body of exactly the maximum
          // ends normally with a byte still available, so it is COMPLETE and `normalizeMime`
          // accepts that size. Discarding it made a legitimate 64 MiB message permanently
          // unverifiable — and on the COPY fallback every retry would leave the source in place
          // and add another 64 MiB copy.
          if (over) continue;
          const declared = probe.meta?.expectedSize;
          if (typeof declared === "number" && declared > MAX_RAW_MESSAGE_BYTES) continue;
          const fp = await ImapAdapter.fingerprintOf(Buffer.concat(chunks));
          if (fp !== null && fp === sourceFingerprint) matches.push(candidate);
        }
      }
      return { uidValidity, candidates, matches };
    } finally {
      lock.release();
    }
  }

  /** The destination lock before any write: a folder the server says is gone is {@link DestinationMissingError}. */
  private async destinationLock(
    dstPath: string, toFolder: string, verifyHelper = false,
  ): Promise<{ release(): void }> {
    const select = () => this.bounded(this.client.getMailboxLock(dstPath), dstPath);
    const canonical = canonicalDestination(toFolder);
    if (verifyHelper) return this.organizerFolderAccess(canonical).select(select);
    const own = (OHMAIL_FOLDERS as readonly string[]).includes(canonical);
    if (own) this.organizerFolderAccess(canonical).check();
    try {
      return await select();
    } catch (err) {
      if (lockSaysMissing(err)) throw new DestinationMissingError(toFolder);
      if (own && this.deferOrganizerFolder(canonical, err)) throw this.organizerFolderError(err);
      throw err;
    }
  }

  /**
   * A MOVE or COPY answered `false` with the letters still at the source: one STATUS of the
   * destination, and a folder that is not there is {@link DestinationMissingError} (imapflow keeps
   * the `[TRYCREATE]` to its logger).
   */
  private async refusedForMissing(dstPath: string, toFolder: string): Promise<void> {
    const at = await this.statusAt(dstPath, toFolder, IMAP_READ_DEADLINE_MS);
    if (at.k === "absent") throw new DestinationMissingError(toFolder);
  }

  /**
   * The source message's fingerprint, fetched on its own.
   *
   * Only reached when the destination pre-check found candidates and the first probe did not pull
   * the body — a server advertising UIDPLUS, where the bytes are normally never needed. Paying a
   * body fetch here keeps the common path (no candidates at the destination) at one SEARCH.
   *
   * A vanished source answers null rather than throwing: the caller is mid-decision and its own
   * existence probe already ran, so the honest answer is "nothing to compare", which refuses.
   */
  private async sourceFingerprintOf(locator: NativeLocator, srcPath: string, uid: number): Promise<string | null> {
    const lock = await this.bounded(this.client.getMailboxLock(srcPath));
    try {
      // THE THIRD SOURCE SELECTION, and it is a locator-consuming read like any other — see
      // {@link assertLocatorEpoch}. `move` releases its lock to look at the destination and
      // re-acquires it here, so a folder recreated in that window would be fingerprinted at the
      // recycled UID. The later step-3/step-5 checks would still refuse the WRITE, so nothing
      // lands on the wrong message either way; what this stops is the ADOPT/REFUSE decision
      // being taken against a stranger's bytes — and it is what makes "under every source lock"
      // true rather than nearly true.
      this.assertLocatorEpoch(locator);
      const one = await this.client.fetchOne(
        String(uid), { uid: true, source: true }, { uid: true },
      );
      return one ? await ImapAdapter.fingerprintOf(one.source as Buffer | undefined) : null;
    } finally {
      lock.release();
    }
  }

  /**
   * A UID names a message only within one UIDVALIDITY epoch — the one epoch guard for every
   * locator-consuming command, called UNDER THE LOCK for `locator.folder`: `this.client.mailbox`
   * is the epoch the next command runs against. A recreated folder re-issues UIDs, so a ref
   * committed under epoch V addresses a different message under V′ — unguarded, a move, flag,
   * expunge or body read lands on somebody else's mail. The refusal is {@link MessageGoneError};
   * adoption re-finds the message. An epoch that is unnamed on EITHER side — unreported, zero, or
   * a ref that carries no epoch — refuses with {@link EpochUnknownError}: unknown identity fails
   * closed, and it is not a contradiction. Unconditional, no opt-out.
   */
  private assertLocatorEpoch(locator: NativeLocator): void {
    const verdict = this.locatorEpochVerdict(locator);
    if (verdict === "unknown") throw new EpochUnknownError(locator);
    if (verdict === "stale") {
      const mb = this.client.mailbox as MailboxObject | false;
      const live = epochOf(mb ? mb.uidValidity : null);
      throw new MessageGoneError(locator, false, live.known ? live.value : null);
    }
  }

  /**
   * The same comparison as {@link assertLocatorEpoch}, as a question rather than a refusal —
   * for {@link moveMany}, whose contract is to DECLINE a group it cannot prove equivalent
   * (`declined`) rather than to throw one error for fifty messages. Same call discipline:
   * only meaningful under the lock for `locator.folder`.
   */
  private locatorEpochStale(locator: NativeLocator): boolean {
    return this.locatorEpochVerdict(locator) !== "usable";
  }

  /**
   * The three answers the comparison can have, kept apart because they want different refusals:
   * `usable` (both epochs named and agreeing), `stale` (both named and contradicting — the
   * message is not at this locator), `unknown` (either side unnamed, so nothing can be proved).
   * Both sides go through {@link epochOf}, which is the whole representation decision: a `0`, an
   * absent field and a `String(undefined)` are one state — UNKNOWN — and an unknown can neither
   * match nor contradict. See {@link assertLocatorEpoch} for why the last is not the second.
   */
  private locatorEpochVerdict(locator: NativeLocator): "usable" | "stale" | "unknown" {
    const mb = this.client.mailbox as MailboxObject | false;
    return epochVerdict(epochOfRef(locator.ref), epochOf(mb ? mb.uidValidity : null));
  }

  /**
   * Ordered around two silent defects in the no-COPYUID fallback. It adopted the attacker's bytes
   * — the destination UID came from a Message-ID search and `Math.max(...found)`, and a
   * Message-ID is sender-chosen; candidates are now verified by FULL FINGERPRINT, ambiguity
   * raises {@link MoveVerifyError}. And it expunged the source before knowing where the copy went
   * — the delete now runs in phase 3, so a failed verify leaves a reconciled duplicate. The
   * destination is read FIRST: one fingerprint match — skip the COPY, go to the expunge; two or
   * more, or no source fingerprint — refuse without copying; nothing of ours — copy as normal.
   * Needed on UIDPLUS too: COPYUID says where a copy landed, not that none was made.
   */
  async move(locator: NativeLocator, toFolder: string, door: WriteDoor): Promise<NativeLocator> {
    const srcPath = this.toServerPath(locator.folder);
    const dstPath = this.toServerPath(toFolder);
    if (srcPath === dstPath) throw new SameFolderMoveError(locator, toFolder);
    const caps = await this.capabilities();
    const { uid } = parseRef(locator.ref);

    let messageId: string | null = null;
    let sourceFingerprint: string | null = null;
    let dstUidValidity: bigint | null = null;
    let dstUid: number | null = null;
    // The source still exists and is owed an expunge once the destination UID is known. True on
    // the COPY branch, and true on the adopt path below — where nothing was written at all, so the
    // source is necessarily still there. Only an atomic MOVE leaves it already gone.
    let sourceAwaitingDelete = false;
    // The COPY ran in THIS call, so the door already admitted the pair: the DELETE is its second
    // half and is not asked again — a half pair is mail in two places.
    let copiedHere = false;

    /**
     * The epoch guard, called UNDER EVERY SOURCE LOCK this move takes — see
     * {@link assertLocatorEpoch}.
     *
     * Once is not enough: the locks are released between steps (imapflow locks are not
     * re-entrant across the destination look), so a folder deleted and recreated mid-move would
     * pass a step-1-only check and still reach `messageMove`/`messageDelete` addressing a
     * recycled UID. Each re-acquisition re-opens the mailbox, so each check reads the epoch the
     * NEXT command will actually run against.
     */
    const assertEpoch = (): void => this.assertLocatorEpoch(locator);

    // Step 1: under the SOURCE lock — probe existence and capture identity. NOTHING is written
    // here any more; the decision to write comes after the destination has been read.
    {
      const lock = await this.bounded(this.client.getMailboxLock(srcPath));
      try {
        assertEpoch();
        const one = await this.client.fetchOne(
          String(uid),
          // The body is pulled only when the fallback could need it to tell two candidates apart.
          { uid: true, envelope: true, ...(caps.uidplus ? {} : { source: true }) },
          { uid: true },
        );
        if (!one) throw new MessageGoneError(locator, true);
        messageId = one.envelope?.messageId ?? null;
        sourceFingerprint = await ImapAdapter.fingerprintOf(one.source as Buffer | undefined);
      } finally {
        lock.release();
      }
    }

    // Step 2: the destination PRE-CHECK. Separate lock, after releasing the source lock —
    // imapflow locks are not re-entrant on one connection.
    let look = await this.destinationLook(dstPath, messageId, sourceFingerprint, toFolder);
    // Something is there and we did not pull the body. Pay for it now and look again: this is the
    // rare path by construction, so the common move still costs one SEARCH and no fetch.
    if (look.candidates.length > 0 && sourceFingerprint === null) {
      sourceFingerprint = await this.sourceFingerprintOf(locator, srcPath, uid);
      look = await this.destinationLook(dstPath, messageId, sourceFingerprint, toFolder);
    }
    dstUidValidity = look.uidValidity;

    // Ambiguous, or unverifiable with something present. Refuse BEFORE writing — see the header.
    if (look.matches.length > 1) throw new MoveVerifyError(locator, toFolder);
    if (look.candidates.length > 0 && sourceFingerprint === null) {
      throw new MoveVerifyError(locator, toFolder);
    }

    if (look.matches.length === 1) {
      // Our copy is already there. The expunge is all that is outstanding.
      dstUid = look.matches[0]!;
      sourceAwaitingDelete = true;
    } else {
      // Step 3: nothing of ours at the destination, so write. Under the SOURCE lock again —
      // and under the epoch guard again, because the lock was released in between.
      const lock = await this.bounded(this.client.getMailboxLock(srcPath));
      try {
        assertEpoch();
        if (caps.move) {
          this.admitWrite(door, "move");
          const res = await this.client.messageMove([uid], dstPath, { uid: true });
          if (res && typeof res !== "boolean") {
            dstUidValidity = res.uidValidity ?? dstUidValidity;
            dstUid = caps.uidplus ? (res.uidMap?.get(uid) ?? null) : null;
          } else if ((res as unknown) !== true) await this.assertNotTaken(locator, toFolder, uid, res, dstPath);
        } else {
          // The pair's one ask: once this COPY has run, the DELETE below follows unasked.
          this.admitWrite(door, "move");
          const res = await this.client.messageCopy([uid], dstPath, { uid: true });
          if (res && typeof res !== "boolean") {
            dstUidValidity = res.uidValidity ?? dstUidValidity;
            dstUid = caps.uidplus ? (res.uidMap?.get(uid) ?? null) : null;
          } else if ((res as unknown) !== true) await this.assertNotTaken(locator, toFolder, uid, res, dstPath);
          // NOT deleted here. See the header: the expunge is last, after the verify.
          sourceAwaitingDelete = true;
          copiedHere = true;
        }
      } finally {
        lock.release();
      }

      // Step 4 (fallback): no COPYUID → find the copy in the destination and PROVE it is ours.
      // EXACTLY ONE. Zero means the copy is not visible yet (or is not ours); more than one means
      // the destination holds two messages we cannot distinguish, which is the ambiguity
      // `Math.max` used to resolve in the attacker's favour.
      if (dstUid == null || dstUidValidity == null) {
        const after = await this.destinationLook(dstPath, messageId, sourceFingerprint);
        dstUidValidity = after.uidValidity;
        dstUid = after.matches.length === 1 ? after.matches[0]! : null;
      }
    }

    if (dstUid == null || dstUidValidity == null) throw new MoveVerifyError(locator, toFolder);

    // Step 5: the destination UID is established, so the source may go. A failure here leaves a
    // duplicate rather than a dangling locator, and the next reconcile pass retries the whole
    // move — which the pre-check above now makes convergent instead of amplifying.
    if (sourceAwaitingDelete) {
      const lock = await this.bounded(this.client.getMailboxLock(srcPath));
      try {
        assertEpoch(); // the expunge is the destructive half — never against a recycled UID
        // imapflow NEVER rejects here: `messageDelete` is STORE-then-EXPUNGE, both command
        // wrappers catch their own error and answer `false`, and it returns the EXPUNGE's verdict
        // alone — so a refused STORE under an accepted EXPUNGE resolves `true` having removed
        // nothing. Discarding that reported a half-done move as done and left the mailbox holding
        // the message twice. A refusal is a failure exactly as a rejection is (the rule
        // `makeLeaseIo#removeClaims` already applies), and a `true` is proved by CUSTODY: the uid
        // must be gone. One extra fetch, on this branch only — an atomic MOVE never reaches it.
        const expunged = await this.removeCopied(srcPath, [uid], door, "expunge", async () => {
          if (!copiedHere) this.admitWrite(door, "expunge");
          if (await this.client.messageDelete([uid], { uid: true }) !== true) return false;
          const survivor = await this.client.fetchOne(String(uid), { uid: true }, { uid: true });
          if (survivor) throw new MoveIncompleteError(locator, toFolder, "survived");
          return survivor === false;
        });
        if (!expunged) throw new MoveIncompleteError(locator, toFolder, "refused");
      } finally {
        lock.release();
      }
    }
    return { folder: canonicalDestination(toFolder), ref: makeRef(dstUidValidity, dstUid) };
  }

  /**
   * imapflow answered a MOVE or COPY with `false` (it caught the server's tagged NO) or `undefined`
   * (nothing was sent): NOT a move. Re-probed under the caller's source lock: a letter still there
   * refuses with {@link MoveRefusedError}, and a dropped connection throws its own transport error
   * here. A source already gone falls through to the destination look, which finds the copy.
   */
  private async assertNotTaken(
    locator: NativeLocator, toFolder: string, uid: number, res: unknown, dstPath: string,
  ): Promise<void> {
    const still = await this.client.fetchOne(String(uid), { uid: true }, { uid: true });
    if (!still) return;
    if (res === false) await this.refusedForMissing(dstPath, toFolder);
    throw new MoveRefusedError(locator, toFolder, res === false ? "refused" : "not_sent");
  }

  /**
   * File a GROUP sharing a source folder and destination in a handful of round trips instead of
   * per message — see {@link MailboxAdapter.moveMany} and {@link FILING_BATCH_MAX}. Measured:
   * {@link move} is five commands per message — 1 137 decisions took 583 s of IMAP time; a batch
   * pays the five once per chunk. It refuses (`declined`, nothing written, before the `UID
   * MOVE`) whenever it cannot prove equivalence: no MOVE or UIDPLUS; a destination Message-ID
   * hit; COPYUID not naming every message. Crash states are exactly `move`'s: a
   * moved-but-uncommitted message turns up in `gone` and `changesSince` adopts it. The Message-ID
   * search is one `OR HEADER` tree — ~70 KB at 1 137 ids, which capping hosts refuse.
   */
  async moveMany(
    locators: readonly NativeLocator[], toFolder: string, door: WriteDoor,
  ): Promise<MoveManyResult> {
    // DECLINED is the answer before anything is written; UNMAPPED is the answer after `UID MOVE`
    // has run and the server has not named where the mail landed. They used to be one value, so a
    // caller told "nothing was written" re-filed mail that had moved.
    const empty: MoveManyResult = { outcome: "declined", moved: new Map(), gone: [] };
    const movedUnmapped: MoveManyResult = { outcome: "moved_unmapped", moved: new Map(), gone: [] };
    if (locators.length === 0) return { outcome: "batched", moved: new Map(), gone: [] };
    if (locators.length > FILING_BATCH_MAX) {
      throw new Error(`moveMany: ${locators.length} exceeds FILING_BATCH_MAX (${FILING_BATCH_MAX}); the caller must chunk`);
    }
    const srcFolder = locators[0]!.folder;
    if (locators.some((l) => l.folder !== srcFolder)) {
      throw new Error("moveMany: every locator must share one source folder");
    }
    const srcPath = this.toServerPath(srcFolder);
    const dstPath = this.toServerPath(toFolder);
    if (srcPath === dstPath) throw new SameFolderMoveError(locators[0]!, toFolder);

    const caps = await this.capabilities();
    // No atomic MOVE ⇒ a per-message COPY/EXPUNGE window. No UIDPLUS ⇒ no COPYUID, so the
    // destination UIDs would have to be recovered per message by fingerprint. Either way the
    // per-message path is the correct one and this refuses before touching anything.
    if (!caps.move || !caps.uidplus) return empty;

    const wanted = new Map<number, NativeLocator>();
    for (const loc of locators) wanted.set(parseRef(loc.ref).uid, loc);

    // The batch is one UID set, so it is one epoch or it is not a batch: `UID MOVE 1,2,3`
    // addresses whatever the SELECTed mailbox currently numbers, so a set from two epochs cannot
    // be right about more than one — and a member whose epoch nobody named cannot be proved to
    // belong to the one the others agree on. Any unknown member, or two known epochs, declines
    // (`declined`) rather than throwing: the caller re-files one at a time and `move`'s
    // guard gives each row its own verdict. The old precheck FILTERED the unknown members out
    // before looking, so `{0:10, 8:11}` moved uid 10 on uid 11's agreement and an all-unknown
    // chunk moved with no comparison at all. Every member now carries the same named epoch, so
    // any one speaks for all.
    let epochRep: NativeLocator | undefined;
    {
      const epochs = new Set<string>();
      for (const l of locators) {
        const e = epochOfRef(l.ref);
        if (!e.known) return empty;
        epochs.add(e.value);
      }
      if (epochs.size > 1) return empty;
      epochRep = locators[0];
    }

    // Step 1: the existence probe and the Message-IDs, for the whole set, under one source lock.
    const present = new Map<number, string | null>();
    {
      const lock = await this.bounded(this.client.getMailboxLock(srcPath));
      try {
        // UNDER THE LOCK, BEFORE THE FETCH — the group shares one real epoch (above), so checking
        // the representative checks the set. A mismatch here means every ref in the chunk is stale.
        if (epochRep && this.locatorEpochStale(epochRep)) return empty;
        const rows = await this.client.fetchAll(
          [...wanted.keys()].join(","), { uid: true, envelope: true }, { uid: true },
        );
        /** Wanted UIDs seen only through rows without an envelope (another session's flag change). */
        const unread = new Set<number>();
        for (const r of rows) {
          if (!askedRow(r, wanted, "uid")) continue;         // a server answering outside the set it was asked
          // A flag change never writes the Message-ID the destination check below searches for.
          if (!askedRow(r, wanted, "envelope")) { if (!present.has(r.uid)) unread.add(r.uid); continue; }
          unread.delete(r.uid);
          present.set(r.uid, r.envelope?.messageId ?? null);
        }
        // Here, but under which Message-ID is unread: the per-message path answers for it.
        if (unread.size > 0) return empty;
      } finally {
        lock.release();
      }
    }
    // A UID the server did not return is GONE — the batch's {@link MessageGoneError}, reported
    // rather than thrown because one vanished message must not cost the other forty-nine.
    const gone = [...wanted.keys()].filter((uid) => !present.has(uid)).map((uid) => wanted.get(uid)!);
    if (present.size === 0) return { outcome: "batched", moved: new Map(), gone };

    // Step 2: the destination pre-check, asked ONCE for the whole group. See the header.
    const ids = [...present.values()]
      .filter((id): id is string => typeof id === "string" && id.trim() !== "")
      .map((id) => id.replace(/[<>]/g, "").trim())
      .filter((id) => id !== "");
    let dstUidValidity: bigint;
    {
      const lock = await this.destinationLock(dstPath, toFolder);
      try {
        dstUidValidity = (this.client.mailbox as MailboxObject).uidValidity;
        if (ids.length > 0) {
          const found = await this.searchBounded(
            ids.length === 1
              ? { header: { "message-id": ids[0]! } }
              : { or: ids.map((id) => ({ header: { "message-id": id } })) },
            { uid: true },
            dstPath,
          );
          // ANY hit sends the whole chunk back to the per-message path — see the header.
          if (Array.isArray(found) && found.length > 0) return empty;
        }
      } finally {
        lock.release();
      }
    }

    // Step 3: one `UID MOVE` for the set. Atomic per message, so there is no window in which a
    // message exists in both folders and no expunge of our own to get wrong.
    const uids = [...present.keys()];
    const moved = new Map<string, NativeLocator>();
    {
      const lock = await this.bounded(this.client.getMailboxLock(srcPath));
      try {
        // THE RECHECK, for `move`'s reason one folder over: the source lock was released while
        // the destination was inspected, and imapflow re-selects the mailbox on each
        // re-acquisition — so this reads the epoch `UID MOVE` will actually run against. A step-1
        // check alone would let a folder recycled in that window take the write.
        if (epochRep && this.locatorEpochStale(epochRep)) return empty;
        // After the whole preflight, before the command: a claim that lapsed or stood down while
        // the source and destination were read sends nothing (`WriteDeclinedError`).
        this.admitWrite(door, "move");
        const res = await this.client.messageMove(uids, dstPath, { uid: true });
        // imapflow answers a tagged NO with `false` and an unsent command with `undefined`: no
        // move unless the source says so. Re-probed under this lock — the whole set still there is
        // a refusal (`refused`, recorded per member); a set some of which went is unmapped.
        if (res === false || res === undefined || res === null) {
          const left = await this.client.fetchAll(uids.join(","), { uid: true }, { uid: true });
          const still = new Set<number>();
          for (const r of left) if (askedRow(r, wanted, "uid")) still.add(r.uid);
          if (uids.every((u) => still.has(u))) {
            if (res === false) await this.refusedForMissing(dstPath, toFolder);
            return { outcome: "refused", moved: new Map(), gone: [] };
          }
          return movedUnmapped;
        }
        // FROM HERE THE MAIL HAS MOVED, so every refusal below answers `moved_unmapped`, never
        // the pre-write fallback: a server that reports the move as a bare `true`, or a `uidMap`
        // that does not name every message, leaves us unable to say WHERE each landed — which is
        // a reason not to record anything, and no reason at all to move it a second time.
        if (typeof res === "boolean") return movedUnmapped;
        const map = res.uidMap;
        // A map that does not name every message cannot say where the unnamed ones landed. The
        // per-message path can recover that by fingerprint; this one refuses instead — and it may,
        // because the messages HAVE moved and the caller commits nothing, so the next pass sees
        // them gone from the source and adopts them through `changesSince`.
        if (!map || map.size !== uids.length) return movedUnmapped;
        const validity = res.uidValidity ?? dstUidValidity;
        for (const uid of uids) {
          const dstUid = map.get(uid);
          if (dstUid == null) return movedUnmapped;
          moved.set(wanted.get(uid)!.ref, { folder: canonicalDestination(toFolder), ref: makeRef(validity, dstUid) });
        }
      } finally {
        lock.release();
      }
    }
    return { outcome: "batched", moved, gone };
  }

  /**
   * Write `\Seen` on one message — see {@link MailboxAdapter.setFlags}. One `getMailboxLock`
   * around the whole thing: one folder, and imapflow's locks are not re-entrant. THE EXISTENCE
   * PROBE IS NOT BELT-AND-BRACES: GreenMail answers `true` to a `UID STORE` whose UID set matched
   * nothing — measured, and RFC 3501 permits it. `!ok` alone would report success for a message
   * never touched, the reconciler would flip `observed_seen` to a value no server confirmed, and
   * the row would read converged for ever. `fetchOne` costs one round trip under a held lock and
   * raises the {@link MessageGoneError} the reconciler's skip-and-retry branch is written for.
   * imapflow resolves `!ok` both for a refusal and for an answer a closed socket lost, so `usable`
   * tells {@link StoreRefusedError} from {@link StoreUnansweredError}.
   */
  async setFlags(locator: NativeLocator, flags: { seen: boolean }, door: WriteDoor): Promise<void> {
    const { uid } = parseRef(locator.ref);
    const canonical = canonicalDestination(locator.folder);
    const select = () => this.bounded(this.client.getMailboxLock(this.toServerPath(locator.folder)));
    const lock = (OHMAIL_FOLDERS as readonly string[]).includes(canonical)
      ? await this.organizerFolderAccess(canonical, { allowMissingOnSelect: true }).select(select) : await select();
    try {
      // UNDER THE LOCK, BEFORE THE PROBE — see {@link assertLocatorEpoch}. A recycled folder
      // re-issues low UIDs, and `UID STORE` on a stale ref marks a STRANGER'S message read (or
      // unread) in the user's own mailbox. One lock, so one check is enough here: unlike `move`
      // there is no window in which it is released.
      this.assertLocatorEpoch(locator);
      const present = await this.bounded(
        this.client.fetchOne(String(uid), { uid: true }, { uid: true }));
      if (!present) throw new MessageGoneError(locator);
      this.admitWrite(door, "seen");
      const ok = await (flags.seen
        ? this.client.messageFlagsAdd([uid], ["\\Seen"], { uid: true })
        : this.client.messageFlagsRemove([uid], ["\\Seen"], { uid: true }));
      if (!ok) {
        if ((this.client as unknown as { usable?: unknown }).usable === true) throw new StoreRefusedError(locator);
        throw new StoreUnansweredError(locator);
      }
    } finally {
      lock.release();
    }
  }

  /** Sampled by worker health. Other commands legitimately interrupt IDLE, so
   * pause the grace period during work. A periodic visit must not erase a gap. */
  inboxIdleMissing(visiting: boolean): boolean {
    const client = this.client as ImapFlow & { connectionBusy?: () => boolean };
    if (!this.watchArmed || this.pollingInbox || this.closing ||
        (client.idling && client.mailbox && client.mailbox.path === this.toServerPath("INBOX"))) {
      this.idleGap = null;
      return false;
    }
    const gap = this.idleGap ??= { last: null, elapsed: 0 };
    if (visiting || (!client.idling && client.connectionBusy?.())) {
      gap.last = null;
    } else {
      const now = this.now();
      if (gap.last !== null) gap.elapsed += Math.max(0, now - gap.last);
      gap.last = now;
    }
    return gap.elapsed >= 60_000;
  }

  /**
   * The wake channel is `exists`-on-INBOX, and nothing else. It listened to `exists` + `flags` +
   * `expunge` with no path filter, and both halves were wrong: imapflow emits for the CURRENT
   * mailbox only and every cycle re-selects, so the "INBOX watch" watched the last folder a scan
   * touched (the measured p50 of 194 s arrival to mirror); and `flags`/`expunge` turned our own
   * reconciliation into wakes, spending the revisit budget on echoes of our own writes. Other
   * devices' flag changes reach the mirror at the poll cadence, as before; a Not-junk rescue into
   * INBOX still counts. Selection goes through `getMailboxLock`; `idle()` starts explicitly
   * because auto-idle waits 15 s. {@link rearmWatch} re-arms after each visit.
   */
  async watch(
    onSignal: (reason?: "arrival") => void, options: { idle?: boolean; active?: () => Promise<boolean>; onProbe?: () => void } = {},
  ): Promise<() => Promise<void>> {
    const inboxPath = this.toServerPath("INBOX");
    const signal = (history = false): void => {
      this.nextTurnQueuedAt ??= this.now();
      onSignal(history ? undefined : "arrival");
    };
    const handler = (info?: { path?: string }): void => {
      if (info?.path === inboxPath) signal();
    };
    this.client.on("exists", handler);
    this.pollingInbox = options.idle === false || !this.client.capabilities.has("IDLE");
    const client = this.client as ImapFlow & {
      maxIdleTime: number; options?: { disableAutoIdle?: boolean }; autoidle?: () => void;
    };
    client.maxIdleTime = 25 * 60_000;
    // Do not run the driver's own automatic loop beside the adaptive check.
    if (this.pollingInbox && client.options) {
      client.options.disableAutoIdle = true;
      client.autoidle?.();
    }
    this.idleGap = null;
    if (this.opts.onSocketState && this.client.capabilities?.has("IDLE")) this.opts.onSocketState("watch");
    this.watchArmed = true;
    this.watchSignal = signal;
    this.armHistoryWake();
    const lock = await this.bounded(this.client.getMailboxLock(inboxPath));
    lock.release();
    if (!this.pollingInbox) this.startIdle();
    // Gmail can deliver an unsolicited EXISTS well after the new UID is readable.
    if (this.pollingInbox || (this.gmail && options.active)) {
      // The poll checks signal identity to stop when this watch is replaced.
      this.pollInbox(inboxPath, signal, options.active, options.onProbe);
    }
    return async () => {
      clearTimeout(this.pollTimer);
      this.opts.onSocketState?.("unwatch");
      this.cancelIdleRetry();
      this.quietGeneration++;
      this.observeQuiet = false;
      this.finishQuietScan();
      this.watchArmed = false;
      this.watchSignal = null;
      clearTimeout(this.historyWake);
      this.client.removeListener("exists", handler);
    };
  }

  /**
   * Put the connection back where {@link watch} left it — INBOX selected, IDLE running — and ring
   * the wake callback ourselves if INBOX grew unheard. Called at the end of every cycle visit:
   * the visit's folder work re-SELECTs elsewhere, after which an INBOX arrival emits nothing. One
   * SELECT per visit; a no-op until `watch` is established. The blind-window catch-up: imapflow's
   * SELECT handler seeds fresh state WITHOUT emitting `exists`, so the SELECTed uidNext is
   * compared against {@link lastInboxSeen}; growth under the same UIDVALIDITY rings {@link
   * watchSignal} once and the baseline moves. Throws what the SELECT throws — connection trouble.
   */
  private inboxGrew(mb: Pick<FolderStatus,"uidValidity" | "uidNext">) {
    const seen = this.lastInboxSeen;
    if (!seen || !sameEpoch(epochOf(mb.uidValidity),epochOf(seen.uidValidity))
      || typeof mb.uidNext !== "number" || mb.uidNext <= seen.uidNext) return false;
    this.lastInboxSeen = {uidValidity:seen.uidValidity,uidNext:mb.uidNext};
    return true;
  }

  async rearmWatch(): Promise<void> {
    if (!this.watchArmed) return;
    this.assertUsable();
    // The one throwing path that still has to notify, because its caller swallows.
    // `retireConnection` is silent for throwing paths — the throw is the report — but the worker
    // catches `rearmWatch()` and only logs, expecting the adapter's own close listener to detach.
    // A silent retirement here therefore reports to nobody: the connection is dead, the runtime
    // still holds it, and the mailbox is poll-only until something unrelated notices. It stays
    // silent about failure counting, which is the point of the split: this notifies as a
    // connection that ENDED, detaching without walking the mailbox toward `status=error` — a
    // re-arm that could not SELECT is not evidence against the mailbox.
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath("INBOX")));
    } catch (err) {
      if (err instanceof ImapBoundExceeded) this.retireConnection(err);
      throw err;
    }
    let grew = false;
    try {
      const mb = this.client.mailbox as MailboxObject | false;
      grew = !!mb && this.inboxGrew(mb);
    } finally {
      lock.release();
    }
    this.startIdle();
    if (grew) this.watchSignal?.();
  }

  /** At most one command, on the same free connection. Never change the
   * selected folder behind the organizer or let a slow poll stack timers. */
  private pollInbox(
    path: string, signal: () => void, active?: () => Promise<boolean>, onProbe?: () => void,
  ): void {
    const client = this.client as ImapFlow & {
      connectionBusy?: () => boolean; currentLock?: unknown; locks?: unknown[]; requestQueue?: unknown[];
    };
    const live = () => this.watchSignal === signal && this.isLive();
    const supplement = !this.pollingInbox;
    const steady = 10_000;
    let quiet = 0;
    let failures = 0;
    const schedule = (ms: number) => {
      if (!live()) return;
      this.pollTimer = setTimeout(check, ms);
      (this.pollTimer as { unref?: () => void }).unref?.();
    };
    const check = async () => {
      if (!live()) return;
      // If the activity lookup fails, keep the conservative delay.
      let interval = 30_000;
      let interrupted = false;
      try {
        // Activity speeds up checks. Losing that hint must not silence the only arrival watch.
        const recent = active && await active().catch(() => false);
        if (!live()) return;
        if (recent) interval = steady;
        else {
          quiet = 0;
          if (supplement) return schedule(steady);
          // Some servers drop a silent selected socket after thirty seconds.
          // Leave room for the activity lookup and the command itself.
          interval = active ? 24_000 : 29_000;
        }
        const cooldown = this.historyWait();
        if (cooldown > 0) return schedule(cooldown);
        // IDLE itself counts as a request. Only interrupt that one.
        const busy = client.idling
          ? client.currentLock || client.locks?.length || client.requestQueue?.length
          : client.connectionBusy?.();
        if (busy || !client.mailbox || client.mailbox.path !== path) {
          // A busy visit can consume the keepalive slot. Retry promptly
          // without interrupting a lock or increasing the Gmail check rate.
          return schedule(2_000);
        }
        interrupted = supplement;
        const { uidNext, exists, uidValidity } = client.mailbox;
        const status = await this.bounded(client.status(path, { messages: true, uidNext: true, uidValidity: true }), "INBOX");
        // STATUS already emits EXISTS on a count change. A delete and an
        // arrival can cancel out in that count while UIDNEXT still advances.
        const before = epochOf(uidValidity);
        const after = epochOf(status.uidValidity);
        const reset = before.known && after.known && !sameEpoch(before, after);
        const arrived = status.uidNext != null && status.uidNext > uidNext;
        if (live() && status.messages === exists && (arrived || reset)) {
          onProbe?.();
          signal();
        }
        if (recent && !supplement) {
          quiet = arrived || reset || status.messages !== exists ? 0 : Math.min(6, quiet + 1);
          if (quiet < 6) interval = 4_000;
        }
        failures = 0;
      } catch (error) {
        if (error instanceof ImapBoundExceeded) this.retireConnection(error);
        failures = Math.min(5, failures + 1);
        interval = Math.max(interval, providerRefusal(error)?.wait ?? 0, Math.min(60_000, 4_000 * 2 ** failures));
      } finally {
        if (interrupted && live() && client.mailbox && client.mailbox.path === path) this.startIdle();
      }
      schedule(interval);
    };
    schedule(supplement ? steady : 2_500);
  }

  private idleRetry?: ReturnType<typeof setTimeout>;
  private declinedRounds = 0;

  private cancelIdleRetry() {
    clearTimeout(this.idleRetry);
    this.idleRetry = undefined;
  }

  /** Keep retries out of the command queue and tied to this watch. */
  private tryIdle() {
    this.cancelIdleRetry();
    const watchId = this.quietGeneration;
    const client = this.client as ImapFlow & {
      connectionBusy?: () => boolean; currentLock?: unknown; locks?: unknown[];
      currentRequest?: unknown; requestQueue?: unknown[];
    };
    const delays = [250, 1000, 2000];
    const attempt = (index: number) => {
      this.idleRetry = undefined;
      if (client !== this.client || watchId !== this.quietGeneration || !this.watchArmed ||
        this.closing || !this.established || this.pollingInbox || client.idling) return;
      if (client.connectionBusy?.() || client.currentLock || client.currentRequest ||
        client.locks?.length || client.requestQueue?.length) {
        if (this.declinedRounds >= 3) return;
        if (index === delays.length) {
          this.declinedRounds++;
          return;
        }
        this.idleRetry = setTimeout(() => attempt(index + 1), delays[index]);
        this.idleRetry.unref?.();
        return;
      }
      if (client.mailbox && client.mailbox.path === this.toServerPath("INBOX"))
        void client.idle().catch(() => { /* handled by the socket listeners */ });
    };
    this.idleRetry = setTimeout(() => attempt(0), 0);
    this.idleRetry.unref?.();
  }

  /** Start IDLE now instead of waiting out imapflow's 15 s auto-idle inactivity delay. */
  private startIdle(): void {
    if (this.pollingInbox) return;
    if (this.opts.idleRearm) return this.tryIdle();
    // Fire-and-forget: `idle()` resolves only when the NEXT command interrupts it, so awaiting
    // it here would hang the visit that called this. It no-ops when IDLE is already running,
    // and a failure is the connection dying — which the `close`/`error` listeners own.
    /* BEHIND THE CLIENT'S OWN BUSY GUARD, asked a turn later. Started at once, an IDLE queued
       behind a command another pass had just sent (the lease read's LIST) and landed before that
       caller's next command (its LSUB), which waited until a heartbeat NOOP broke it: 15 s at a
       press. A busy connection declines; its work re-arms auto-IDLE, and the next visit asks
       again. */
    const timer = setTimeout(() => {
      // `connectionBusy` is the client's own guard (its auto-IDLE asks it) and is not in its types.
      const client = this.client as ImapFlow & { connectionBusy?: () => boolean };
      if (!this.watchArmed || this.closing || client.connectionBusy?.() === true || client.idling) return;
      void this.client.idle().catch(() => { /* the connection's own listeners handle it */ });
    }, 0);
    (timer as { unref?: () => void }).unref?.();
  }

  /**
   * The Sent folder for a WRITE — creating one is the LAST resort, after both lookups fail. It
   * used to be SPECIAL-USE then `mailboxCreate("Sent")`: creating a folder is the most
   * destructive thing on this path, and it was the FIRST fallback — while the read path matched
   * names, so one adapter could find `Sent Mail` to read and create `Sent` to write. Both now ask
   * {@link findSent}, so the create below runs only where no flag, stored folder or name answers.
   */
  private async resolveSentFolder(): Promise<string> {
    if (this.sentFolder) return this.sentFolder;
    const list = await this.listBounded();
    // The read path's decision (`findSent`), `\Noselect` excluded: a node that cannot be APPENDed
    // to would turn "this server files sent mail oddly" into a failed send.
    const found = this.findSent(list);
    if (found) { this.sentFolder = found; return found; }
    // Nothing to reuse. Compare CANONICALLY and case-insensitively before creating — the old
    // check was `f.path === "Sent"` against the raw server path, so a server that answers
    // `sent` would have been given a second one.
    const fallback = "Sent";
    if (!list.some((f) => this.toCanonical(f.path).toLowerCase() === fallback.toLowerCase())) {
      try { await this.client.mailboxCreate(this.toServerPath(fallback)); } catch { /* already exists */ }
    }
    this.sentFolder = fallback;
    return fallback;
  }

  async send(msg: OutboundMessage, opts: SendOptions = {}): Promise<SendResult> {
    if (!this.transporter) throw new Error("send(): SMTP not configured (ImapConfig.smtp is required)");
    const messageId = msg.messageId ?? `<${randomUUID()}@${this.config.sentDomain ?? "trafficflow.ch"}>`;
    // ONE options object drives BOTH the SMTP delivery and the Sent-folder copy, on purpose: the
    // envelope nodemailer computes for `sendMail` and the raw bytes `buildRaw` appends to Sent are
    // built from the same `bcc`, so a bcc recipient is on the RCPT list AND absent from the Sent
    // copy's headers — there is no way for the two to disagree about who was blind-copied.
    // One Date for every compile: each stamped its own, and a slow submission dated the copies apart.
    const mail = outboundToMail(msg, messageId, new Date(this.now()));
    // Read by `releaseGatePlugin`; `armed` stays false on a transporter built without it.
    let preparedCopy: Buffer | undefined;
    const beforeRelease: ReleaseGate["beforeRelease"] = opts.copy === "caller" && opts.prepareSentCopy === true
      ? async () => {
        preparedCopy = await buildRaw(mail).catch(() => undefined);
        if (gate.settled || gate.stopped) throw new Error("the send had already ended");
        await opts.beforeRelease?.(preparedCopy);
      }
      : opts.beforeRelease;
    const gate: ReleaseGate = { armed: false, released: false, settled: false, beforeRelease };
    (mail as Record<symbol, unknown>)[RELEASE_GATE] = gate;
    const stop = (): void => {
      gate.stopped = true;
      if (!gate.released) gate.stream?.destroy(new Error("the upload was stopped before its end"));
      // Released: the wait for the 250 ends with the socket, and the outcome stays ambiguous.
      else for (const sink of gate.sinks ?? []) sink.destroy(new Error("the send was stopped at its ceiling"));
    };
    if (opts.signal?.aborted === true) stop();
    else opts.signal?.addEventListener("abort", stop, { once: true });

    // OAUTH SMTP IS A PER-MESSAGE OVERRIDE, NOT TRANSPORTER STATE. The transporter (built at
    // `connect()`) carries NO static auth for an OAuth config — see `smtpTransportOptions`, whose
    // `auth` is undefined when `smtp.auth` is — because a transporter outlives any access token. A
    // token is fetched HERE, at send time, and handed to nodemailer as message-level auth
    // (`mail.data.auth`, honoured by `smtp-transport` `getAuth`), which issues XOAUTH2 for this one
    // send. A password config leaves the transporter's static auth in place and adds nothing.
    if (isOAuthAuth(this.config.auth)) {
      // No token, no session: a throw here offered nothing, so it is a definite non-delivery.
      let accessToken: string;
      try {
        accessToken = await this.config.auth.fetchAccessToken();
      } catch (err) {
        throw new SendNotSubmitted("token", err);
      }
      (mail as MailWithOAuth).auth = { type: "OAuth2", user: this.config.auth.user, accessToken };
    }

    try {
      await this.transporter.sendMail(mail);
    } catch (err) {
      // A session that never got past securing or login offered nothing: a definite non-delivery.
      const step = submissionNeverOffered(err);
      if (step !== null) throw new SendNotSubmitted(step, err);
      // The end-of-data mark was never released, so the server cannot have accepted the message.
      if (gate.armed && !gate.released) throw new SendNotSubmitted("data", err);
      // It read the whole message and refused it for a reason it named: the outcome is known.
      if (refusedAtEndOfData(err)) throw new SendNotSubmitted("data", err);
      throw err;
    } finally {
      gate.settled = true;
      opts.signal?.removeEventListener("abort", stop);
    }
    if (opts.copy === "caller") {
      let unfiledCopy: Buffer;
      try { unfiledCopy = preparedCopy ?? await buildRaw(mail); } catch (err) { throw new SentCopyAppendFailed(messageId, err); }
      return { providerMessageId: messageId, sentLocator: null, raw: null, unfiledCopy };
    }
    // A server that filed the submission itself already holds the one Sent copy: find it, never
    // add a second. Not found in time ⇒ no locator, and the Sent-folder pass writes the row.
    if (this.serverFilesSubmissions()) {
      const found = await this.findServerSentCopy(messageId);
      return found
        ? { providerMessageId: messageId, sentLocator: found.locator, raw: found.raw }
        : { providerMessageId: messageId, sentLocator: null, raw: null };
    }
    // FROM HERE THE MESSAGE HAS LEFT. A fault in building or appending the Sent copy is not a
    // fault of the delivery, so it is raised as `SentCopyAppendFailed` carrying the delivered
    // id — the send service finalizes `sent` and names the missing copy, never `unverified`.
    let raw: Buffer;
    let sentCanonical: string;
    let appended: Awaited<ReturnType<ImapFlow["append"]>>;
    try {
      raw = await buildRaw(mail);
      sentCanonical = await this.resolveSentFolder();
      // Under the read deadline like every other wait on the server: an APPEND the server never
      // answers would otherwise hold this connection — and a released connection is kept for the
      // next press, so a hang here would be handed on. A breach retires it; the keeper reads it
      // dead and dials again.
      appended = await this.bounded(
        this.client.append(this.toServerPath(sentCanonical), raw, ["\\Seen"]), sentCanonical,
      );
    } catch (err) {
      throw new SentCopyAppendFailed(messageId, err);
    }
    const sentLocator: NativeLocator = appended && typeof appended !== "boolean" && appended.uid != null && appended.uidValidity != null
      ? { folder: sentCanonical, ref: makeRef(appended.uidValidity, appended.uid) }
      : { folder: sentCanonical, ref: "0:0" };

    // `raw` rides out with the locator. Both halves are needed together and neither is
    // reconstructable afterwards: the UID is only in the APPEND response, and the bytes are what
    // decides the message's identity. See {@link SendResult.raw}.
    return { providerMessageId: messageId, sentLocator, raw };
  }

  /**
   * File a delivered message's Sent copy (`send` with `copy: "caller"`). `look`: search Sent for
   * the Message-ID first and append only when absent, so a retry adds no second copy. A server that
   * files submissions itself is only looked in. `null`: the copy is there with nothing to project.
   * Throws when the connection is gone or the APPEND fails.
   */
  async fileSentCopy(
    raw: Buffer, messageId: string, opts: { look?: boolean } = {},
  ): Promise<{ locator: NativeLocator; raw: Buffer } | null> {
    this.assertUsable();
    if (this.connectionGone()) throw connectionGoneError();
    if (this.serverFilesSubmissions()) {
      const found = await this.findServerSentCopy(messageId);
      if (found === null && this.connectionGone()) throw connectionGoneError();
      return found;
    }
    const sentCanonical = await this.resolveSentFolder();
    if (opts.look === true) {
      const inner = messageId.replace(/[<>]/g, "").trim();
      const clock = ImapDeadline.in(SERVER_SENT_COPY_FIND_MS, "read_deadline", () => this.now());
      const found = inner ? await this.serverCopyAt(sentCanonical, inner, messageId, clock) : undefined;
      if (found !== undefined) return found;
    }
    const appended = await this.bounded(
      this.client.append(this.toServerPath(sentCanonical), raw, ["\\Seen"]), sentCanonical,
    );
    const locator: NativeLocator = appended && typeof appended !== "boolean" && appended.uid != null && appended.uidValidity != null
      ? { folder: sentCanonical, ref: makeRef(appended.uidValidity, appended.uid) }
      : { folder: sentCanonical, ref: "0:0" };
    return { locator, raw };
  }

  /**
   * THE SERVER'S WORD ON ONE UID, asked after a read came back empty: imapflow answers an absent
   * UID, a throttled FETCH and one with no mailbox selected alike. `UID SEARCH UID n` does not:
   * an array is an answer, anything else is none. No selection is a lost connection.
   */
  private async uidAnswer(uid: number, folder: string): Promise<"present" | "absent" | "unanswered"> {
    if (this.connectionGone() || !this.client.mailbox) throw connectionGoneError();
    const found = await this.searchBounded({ uid: String(uid) }, { uid: true }, folder);
    return !Array.isArray(found) ? "unanswered" : found.includes(uid) ? "present" : "absent";
  }

  /** The connection is known dead: closed, retired, or the driver's own `usable` cleared. */
  private connectionGone(): boolean {
    return !this.established || this.closing || this.retiredBecause !== null
      || (this.client as unknown as { usable?: unknown } | undefined)?.usable === false;
  }

  /** Did this failure come from a connection that is gone? Then no folder's absence may be read from it. */
  private lostConnection(err: unknown): boolean {
    const code = (err as { code?: unknown } | null)?.code;
    return this.connectionGone() || (typeof code === "string" && LOST_CONNECTION_CODES.has(code));
  }

  /** Does this server file every SMTP submission into Sent itself? See {@link FILES_SUBMISSIONS_CAPABILITIES}. */
  private serverFilesSubmissions(): boolean {
    const auth = this.config.auth;
    if ("fetchAccessToken" in auth && auth.provider === "microsoft") return true;
    const caps = this.client?.capabilities;
    return FILES_SUBMISSIONS_CAPABILITIES.some((c) => caps?.has?.(c) === true);
  }

  /**
   * The server's own Sent copy of a submission it filed: looked for by Message-ID on the schedule
   * in {@link SERVER_SENT_COPY_LOOK_WAITS_MS}, then fetched, because the bytes AT the locator are the
   * only admissible fingerprint source ({@link SendResult}). `null` when no look finds it, when the
   * hit is not this id or not fully readable, or on any fault — the message has left either way,
   * and the answer to every one of them is the same: no locator, and no APPEND.
   */
  private async findServerSentCopy(messageId: string): Promise<{ locator: NativeLocator; raw: Buffer } | null> {
    const inner = messageId.replace(/[<>]/g, "").trim();
    if (!inner) return null;
    const clock = ImapDeadline.in(SERVER_SENT_COPY_FIND_MS, "read_deadline", () => this.now());
    try {
      // Read-only: a look never creates a folder.
      const sentCanonical = await this.findSentForScan();
      if (sentCanonical === null) return null;
      for (let look = 0; look <= SERVER_SENT_COPY_LOOK_WAITS_MS.length; look++) {
        if (look > 0) {
          const wait = SERVER_SENT_COPY_LOOK_WAITS_MS[look - 1]!;
          if (clock.remainingMs() <= wait) return null;
          await new Promise((r) => setTimeout(r, wait));
        }
        const found = await this.serverCopyAt(sentCanonical, inner, messageId, clock);
        if (found !== undefined) return found;
      }
      return null;
    } catch {
      return null;
    }
  }

  /** One look: the copy, `null` for a hit that cannot be used, `undefined` for nothing there yet. */
  private async serverCopyAt(
    sentCanonical: string, inner: string, messageId: string, clock: ImapDeadline,
  ): Promise<{ locator: NativeLocator; raw: Buffer } | null | undefined> {
    const lock = await this.bounded(
      this.client.getMailboxLock(this.toServerPath(sentCanonical)), sentCanonical, clock);
    try {
      const hits = await this.searchBounded(
        { header: { "message-id": inner } }, { uid: true }, sentCanonical, clock);
      if (!Array.isArray(hits) || hits.length === 0) return undefined;
      const uid = Math.min(...hits);
      const mb = this.client.mailbox as MailboxObject | false;
      const epoch = epochOf(mb ? mb.uidValidity : undefined);
      if (!epoch.known) return null;
      // `+ 1` so a copy over the ceiling is seen as over, and drained rather than abandoned: the
      // read is bounded by the ceiling and the connection stays usable (the candidate probe's rule).
      const dl = await this.bounded(this.client.download(
        String(uid), undefined, { uid: true, maxBytes: MAX_RAW_MESSAGE_BYTES + 1 },
      ), sentCanonical, clock);
      if (!dl || !dl.content) return null;
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of dl.content) {
        try { clock.check(sentCanonical); } catch (err) {
          if (err instanceof ImapBoundExceeded) this.retireConnection(err);
          throw err;
        }
        total += (chunk as Buffer).length;
        if (total <= MAX_RAW_MESSAGE_BYTES) chunks.push(chunk as Buffer);
      }
      const declared = dl.meta?.expectedSize;
      if (total > MAX_RAW_MESSAGE_BYTES || (typeof declared === "number" && total < declared)) return null;
      const raw = Buffer.concat(chunks);
      if (messageIdFromRaw(raw) !== normalizeMessageId(messageId)) return null;
      return { locator: { folder: sentCanonical, ref: makeRef(epoch.value, uid) }, raw };
    } finally {
      lock.release();
    }
  }

  /**
   * Verify-by-Sent: is a message with this Message-ID (RFC 5322)
   * present in the Sent folder? Used for crash recovery — a same-key retry that
   * finds a stale `pending` reservation searches Sent for the pre-minted id to
   * decide FOUND → reconcile to `sent` (no resend) vs NOT FOUND → `unverified`.
   * Mirrors the `uidInFolder` header search: strips `<>` and queries
   * `HEADER message-id`. A missing/unselectable Sent folder ⇒ false (not found).
   */
  async messageInSent(messageId: string): Promise<boolean> {
    const inner = messageId.replace(/[<>]/g, "").trim();
    if (!inner) return false;
    const sentCanonical = await this.resolveSentFolder();
    let lock: { release(): void };
    try {
      lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(sentCanonical)));
    } catch (err) {
      // A CEILING BREACH IS NOT "THIS FOLDER IS NOT THERE". The arm below turns any SELECT
      // failure into an honest "no such folder / nothing to do" answer, which is right for a
      // missing or unselectable mailbox and WRONG for a deadline: it would report a server that
      // stopped answering as an empty result, which is the silent degrade this whole file exists
      // to replace with a refusal. See `imap-bounds.ts`. A dead connection is the same: no answer.
      if (err instanceof ImapBoundExceeded || this.connectionGone()) throw err;
      return false;
    }
    try {
      const found = await this.searchBounded(
        { header: { "message-id": inner } }, { uid: true }, sentCanonical,
      );
      return Array.isArray(found) && found.length > 0;
    } finally {
      lock.release();
    }
  }

  /**
   * Fetch ONE MIME part's decoded bytes on-demand. `partId` is the
   * IMAP body-part number captured at ingest (mailparser's `partId`); a null part
   * (single-part message) falls back to "1". Streams the part under a mailbox lock
   * and buffers it in memory — the bytes are returned to the caller and NEVER
   * persisted server-side (§13.2/§14). `imapflow.download` decodes the
   * content-transfer-encoding, so the bytes are the real file.
   */
  async fetchPart(locator: NativeLocator, partId: string | null, opts: FetchPartOptions = {}): Promise<FetchedPart> {
    const chunks: Buffer[] = [];
    const meta = await this.streamPart(locator, partId, opts, (buf) => { chunks.push(buf); });
    return { ...meta, body: new Uint8Array(Buffer.concat(chunks)) };
  }

  /**
   * {@link fetchPart} without the buffer: each decoded chunk goes to `sink` as it arrives, awaited,
   * so a slow sink holds the stream back and memory stays one chunk deep. The same lock, epoch
   * guard and in-loop ceiling; the answer carries the size and sha256 of what the sink was given.
   */
  async fetchPartTo(
    locator: NativeLocator, partId: string | null, sink: (chunk: Uint8Array) => Promise<void> | void,
    opts: FetchPartOptions = {},
  ): Promise<StreamedPart> {
    const hash = createHash("sha256");
    let bytes = 0;
    const meta = await this.streamPart(locator, partId, opts, async (buf) => {
      hash.update(buf);
      bytes += buf.length;
      await sink(buf);
    });
    return { ...meta, bytes, sha256: hash.digest("hex") };
  }

  private async streamPart(
    locator: NativeLocator, partId: string | null, opts: FetchPartOptions,
    onChunk: (buf: Buffer) => Promise<void> | void,
  ): Promise<{ contentType: string; filename: string | null }> {
    const { uid } = parseRef(locator.ref);
    const serverPath = this.toServerPath(locator.folder);
    const part = partId ?? "1";
    const lock = await this.bounded(this.client.getMailboxLock(serverPath));
    try {
      // Not a mutation, and it is here for the same reason all the same — see
      // {@link assertLocatorEpoch}. A recycled folder makes this download part `n` of whatever
      // message now wears the UID, and there is no witness downstream: the bytes go straight to
      // the requester as their own attachment. `move` and `setFlags` corrupt the mailbox; this
      // one hands one person's file to another.
      this.assertLocatorEpoch(locator);
      const dl = await this.bounded(this.client.download(String(uid), part, { uid: true, chunkSize: PART_CHUNK_BYTES }));
      // Present and empty is a missing section (gone, the door's repair route) only when the
      // server's tree lacks it; a section the tree declares with bytes is a throttled read.
      if (!dl || !dl.content) {
        const answer = await this.uidAnswer(uid, locator.folder);
        if (answer === "unanswered" || (answer === "present" && await this.declaresSection(uid, part, locator))) {
          throw new ReadNotAnsweredError(locator);
        }
        throw new MessageGoneError(locator);
      }
      // COUNT AS WE GO, and stop the moment the ceiling is crossed.
      //
      // The check has to be INSIDE the loop. Buffering the whole part and measuring afterwards
      // would enforce the same limit on paper while doing none of the work the limit exists for:
      // the memory is already spent, and — worse here — `getMailboxLock` is held for the entire
      // transfer, so a single 90 MB part would hold this mailbox's lock for the whole download and
      // every later fetch on this connection would queue behind it. That is the shape of the bug
      // where one bad message stopped all later mail for a mailbox; the fix is to never start
      // paying for bytes past the ceiling, not to notice afterwards that we did.
      let total = 0;
      for await (const chunk of dl.content) {
        const buf = chunk as Buffer;
        total += buf.length;
        if (opts.maxBytes !== undefined && total > opts.maxBytes) {
          // Abandon the stream. This poisons the connection (see AttachmentTooLargeError) — the
          // caller closes it; that is cheaper than draining bytes we have already refused.
          throw new AttachmentTooLargeError(locator, opts.maxBytes, total);
        }
        await onChunk(buf);
      }
      // A CUT READ ENDS LIKE A WHOLE ONE: imapflow stops without an error when a chunk FETCH comes
      // back empty, which is what GreenMail and Dovecot answer once another session has moved or
      // expunged the UID. The witness is the UID itself, asked once more: a session never shows an
      // expunged UID again, so a UID still here was here for every chunk, and one gone may have
      // cut this read. Gone is the door's re-resolved retry, never a short part handed on as whole.
      if (total >= CUT_PART_READ_FLOOR) {
        const still = await this.bounded(this.client.fetchOne(String(uid), { uid: true }, { uid: true }));
        const answer = still ? "present" : await this.uidAnswer(uid, locator.folder);
        if (answer === "unanswered") throw new ReadNotAnsweredError(locator);
        if (answer === "absent") throw new MessageGoneError(locator, true);
      }
      return {
        contentType: dl.meta?.contentType ?? "application/octet-stream",
        filename: dl.meta?.filename ?? null,
      };
    } finally {
      lock.release();
    }
  }

  /**
   * The message's BODYSTRUCTURE, for the attachment door's repair — see {@link
   * MailboxAdapter.fetchStructure}. Under the mailbox lock and the epoch guard, as {@link
   * fetchPart} is: a recycled folder must not describe a stranger's message to a door about to
   * rewrite a row from it. `null` when the server holds no such UID or answered no structure.
   */
  async fetchStructure(locator: NativeLocator): Promise<MimeStructure | null> {
    const { uid } = parseRef(locator.ref);
    const lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(locator.folder)));
    try {
      this.assertLocatorEpoch(locator);
      const m = await this.bounded(this.client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true }));
      if (m) return structureOf(m.bodyStructure) ?? null;
      if (await this.uidAnswer(uid, locator.folder) === "absent") return null;
      throw new ReadNotAnsweredError(locator);
    } finally {
      lock.release();
    }
  }

  /**
   * Does the server's tree for a message still at its UID declare `section` with bytes? Asked under
   * the caller's lock after an empty part read; an empty structure answer is itself not now.
   */
  private async declaresSection(uid: number, section: string, locator: NativeLocator): Promise<boolean> {
    const m = await this.bounded(this.client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true }));
    if (!m) throw new ReadNotAnsweredError(locator);
    const tree = structureOf(m.bodyStructure);
    const node = tree && enumerateSections(tree)?.find((s) => s.section === section)?.node;
    return (node?.size ?? 0) > 0;
  }

  /** Compare provider-issued immutable message IDs, when available, without reading any MIME. */
  async proveServerMessageIdentity(previous: NativeLocator, current: NativeLocator): Promise<boolean | null> {
    if (!this.gmail || !(this.client.capabilities.has("X-GM-EXT-1") || this.client.capabilities.has("OBJECTID"))) return null;
    const before = await this.identityMessageId(previous);
    if (before === null) return null;
    const after = await this.identityMessageId(current);
    return after === null ? null : before === after;
  }

  private async identityMessageId(locator: NativeLocator): Promise<string | null> {
    const lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(locator.folder)), locator.folder);
    try {
      this.assertLocatorEpoch(locator);
      const { uid } = parseRef(locator.ref);
      const row = await this.bounded(this.client.fetchOne(String(uid), { uid: true }, { uid: true }), locator.folder);
      return row && row.uid === uid && typeof row.emailId === "string" && row.emailId.length > 0
        && row.emailId.length <= 128 ? row.emailId : null;
    } finally {
      lock.release();
    }
  }

  /** A single complete source at its known epoch, with a bounded fallback for servers lacking message IDs. */
  async readIdentitySource(locator: NativeLocator): Promise<Buffer | null> {
    const maximum = Math.min(MAX_RAW_MESSAGE_BYTES, messageOverrunCeiling(locator.rfc822Size)) + 1;
    // Proof reads are optional. The normal history scan tracks the allowance and its wake-up.
    if (this.gmail && this.pace && maximum > this.historicalImportRemaining()) return null;
    const lock = await this.bounded(this.client.getMailboxLock(this.toServerPath(locator.folder)), locator.folder);
    try {
      this.assertLocatorEpoch(locator);
      if (this.gmail && this.pace) {
        await this.reserveHistoryBytes(maximum);
        // A supplemental witness is optional. The historical pass accounts for its own wait.
        if (maximum > this.historicalImportRemaining()) return null;
      }
      const { uid } = parseRef(locator.ref);
      // Until the command returns, a recovery must assume all requested bytes crossed the wire.
      const grant = this.historyGrant;
      if (grant) grant.spent = maximum;
      const row = await this.bounded(this.client.fetchOne(
        String(uid), { uid: true, source: { start: 0, maxLength: maximum } }, { uid: true },
      ), locator.folder);
      const bytes = row && sourceBytes(row);
      if (grant) grant.spent = bytes ? bytes.length : 0;
      else if (this.gmail && bytes) this.accountHistoricalImport(bytes.length);
      if (bytes && bytes.length > maximum) {
        const error = new ImapBoundExceeded("body_overrun", maximum, bytes.length, locator.folder);
        this.retireConnection(error);
        throw error;
      }
      return row && row.uid === uid && bytes && bytes.length > 0 && bytes.length < maximum ? bytes : null;
    } finally {
      lock.release();
      await this.settleHistoryBytes();
    }
  }

  /**
   * Re-read one message in full, exactly as the server holds it — see {@link
   * MailboxAdapter.fetchRaw}; this note is mechanics. The ceiling is the DRIVER's (`maxBytes` to
   * `download`): `fetchPart` throws out of its own `for await`, destroying the stream mid-literal
   * — affordable per-request, fatal on the worker's long-lived IDLE connection, the only
   * caller's. `maxBytes` stops at a CHUNK boundary, so the socket stays clean; the cost is silent
   * truncation, exactly what this method must not do, so the size is checked afterwards against
   * `RFC822.SIZE` and a truncated read becomes a refusal. The stream is drained to its end even
   * when already over — draining leaves the connection clean, bounded by the ceiling.
   */
  async fetchRaw(locator: NativeLocator, opts: FetchRawOptions = {}): Promise<Uint8Array> {
    const maxBytes = opts.maxBytes ?? DEFAULT_FETCH_RAW_MAX_BYTES;
    const { uid } = parseRef(locator.ref);
    const serverPath = this.toServerPath(locator.folder);
    const lock = await this.bounded(this.client.getMailboxLock(serverPath));
    try {
      // Both callers of this method WRITE what it returns into the message's own row
      // (`redacted-restore.ts`, `sensitive-backfill.ts`), so a stale-epoch read is how one
      // person's mail gets stored as another message's body. Both already refuse on their own
      // `isSameMessage` witness AFTER the fetch; this refuses BEFORE it, which costs the round
      // trip rather than spending it — and, unlike the witness, it also covers a message whose
      // recycled twin happens to look identical. Defence in depth, not a replacement:
      // {@link assertLocatorEpoch} is blind whenever the server does not report `uidValidity`,
      // and the witness is what covers that.
      this.assertLocatorEpoch(locator);
      // `undefined` for the part is what makes this a source fetch, and a source fetch is what
      // makes it `BODY.PEEK[]`. Not `""` — an empty string reaches the same branch by being
      // falsy, which is a property of the driver rather than a thing it promises.
      const dl = await this.bounded(
        this.client.download(String(uid), undefined, { uid: true, maxBytes }));
      if (!dl || !dl.content) {
        if (await this.uidAnswer(uid, locator.folder) === "absent") throw new MessageGoneError(locator);
        throw new ReadNotAnsweredError(locator);
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of dl.content) {
        const buf = chunk as Buffer;
        total += buf.length;
        chunks.push(buf);
      }
      // `expectedSize` is the server's RFC822.SIZE. A missing one (a server that did not answer
      // the item) is treated as "the read is as long as it is": there is nothing to compare
      // against, and refusing every message on such a server would be worse than trusting a
      // complete-looking read the driver reports no limit on.
      const expected = dl.meta?.expectedSize;
      if (typeof expected === "number" && expected > maxBytes) {
        throw new RawMessageTooLargeError(locator, maxBytes, expected);
      }
      if (typeof expected === "number" && total < expected) {
        // Short of the size the server itself declared, with no ceiling to explain it. Something
        // ended the transfer early; returning these bytes would hand the caller a message whose
        // tail is missing and nothing to notice it by.
        throw new RawMessageTooLargeError(locator, maxBytes, expected);
      }
      return new Uint8Array(Buffer.concat(chunks));
    } finally {
      lock.release();
    }
  }
}

/**
 * An {@link OutboundMessage} as the nodemailer options that build the delivered message AND the
 * Sent-folder copy — pulled out of {@link ImapAdapter.send} so the BCC-envelope-only invariant is
 * testable without a socket. The load-bearing lines are `cc` and `bcc`: both reach the SMTP RCPT
 * list (`sendMail`'s envelope is `to + cc + bcc`), and bcc stays blind through nodemailer's
 * default `keepBcc: false`, relied on rather than restated — the compiled message carries `Cc:`
 * and no `Bcc:`. `keepBcc` is never set here: doing so would write the blind recipients into the
 * delivered headers. The Cc/Bcc round-trip test asserts both halves and was watched to go red on
 * `keepBcc: true`.
 */
/**
 * `Mail.Options` plus the per-message `auth` nodemailer honours at runtime (`mail.data.auth`) but
 * `@types/nodemailer` omits from the message-options type. Narrowed to the XOAUTH2 shape we set.
 */
type MailWithOAuth = Mail.Options & { auth?: { type: "OAuth2"; user: string; accessToken: string } };

export function outboundToMail(msg: OutboundMessage, messageId: string, date: Date): Mail.Options {
  return {
    date,
    from: msg.from,
    to: msg.to,
    ...(msg.cc !== undefined ? { cc: msg.cc } : {}),
    ...(msg.bcc !== undefined ? { bcc: msg.bcc } : {}),
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    messageId,
    inReplyTo: msg.inReplyTo,
    references: msg.references,
    // Spread rather than assigned, so a message with no extra headers produces byte-identical
    // options to the ones this function produced before the field existed — `headers: undefined`
    // and an absent key are the same to MailComposer, but not to a test comparing the object.
    ...(msg.headers !== undefined ? { headers: { ...msg.headers } } : {}),
    // ── ATTACHMENTS, zero at rest ────────────────────────────────────────────────────────
    //
    // Mapped onto nodemailer's own `attachments` so the SAME compiled message is what
    // `transporter.sendMail` delivers AND what `buildRaw` turns into the Sent-folder append —
    // there is no second assembly of the bytes and no way for the delivered copy and the Sent
    // copy to carry different files. The bytes live only in `msg.attachments` for this call; they
    // are never written to any table (see `OutboundMessage.attachments`). Omitted entirely when
    // absent so a plain send builds byte-identical options to before this field existed.
    ...(msg.attachments && msg.attachments.length
      ? {
          attachments: msg.attachments.map((a) => ({
            filename: a.filename,
            content: Buffer.from(a.content),
            contentType: a.contentType,
            ...(a.cid ? { cid: a.cid } : {}),
            // A message/* part goes out base64. From nodemailer 7 it would go 8bit and as it is, and a
            // forward re-attaches somebody else's bytes: a NUL, a bare CR or a line over 998 octets
            // would reach SMTP DATA and the Sent copy unencoded.
            ...(/^message\//i.test(a.contentType) ? { contentTransferEncoding: "base64" as const } : {}),
          })),
        }
      : {}),
    // ── A CALENDAR PART: an invitation's answer, an alternative of the body ──────────────────
    //
    // Literal keys onto nodemailer's `alternatives`, never the caller's object: a `path`, `href`
    // or `raw` there would have nodemailer read a file or fetch an address. Not `icalEvent`, which
    // also attaches the text as a file. Omitted when absent: every other letter is unchanged.
    ...(msg.calendar !== undefined
      ? { alternatives: [{ contentType: `text/calendar; charset=utf-8; method=${msg.calendar.method}`, content: msg.calendar.text }] }
      : {}),
  };
}

/** Where a send hangs its {@link ReleaseGate} on the mail options; nodemailer copies it to `mail.data`. */
const RELEASE_GATE = Symbol("ohmail.releaseGate");

interface ReleaseGate {
  /** The plugin put the gate on this message's stream. */
  armed: boolean;
  /** `beforeRelease` resolved and the end-of-data mark may follow. */
  released: boolean;
  /** `sendMail` has returned; a late flush releases nothing. */
  settled: boolean;
  beforeRelease?: (() => Promise<void>) | undefined;
  /** The gated stream, so a stop can end the upload before its mark. */
  stream?: Transform;
  /** The socket under the DATA stream, held at the release, so a stop after it can end the session. */
  sinks?: Writable[];
  stopped?: boolean;
}

/** The gate hands on at most this much per write, so the pipe's backpressure keeps the rest here. */
const GATE_PIECE_BYTES = 16 * 1024;

/** A stream's pipe destinations (Node and readable-stream keep them on `_readableState.pipes`). */
function pipesOf(s: unknown): Array<Readable & Writable> {
  const pipes = (s as { _readableState?: { pipes?: unknown } } | null)?._readableState?.pipes;
  return (Array.isArray(pipes) ? pipes : pipes ? [pipes] : []) as Array<Readable & Writable>;
}

/** Bytes still queued in user space below the gate: in the DATA stream and the socket it writes to. */
function queuedBelow(gated: Readable): number {
  let queued = 0;
  for (const data of pipesOf(gated)) {
    queued += (data.writableLength ?? 0) + (data.readableLength ?? 0);
    for (const sink of pipesOf(data)) queued += sink.writableLength ?? 0;
  }
  return queued;
}

function connectionGoneError(): Error {
  return Object.assign(new Error("the connection to the mail server is closed"), { code: "NoConnection" });
}

/**
 * THE END-OF-DATA MARK WAITS FOR THE CALLER. A pass-through transform, last on the message stream,
 * whose flush waits until the socket has taken every byte (nothing left queued in user space below
 * the gate) and then for `beforeRelease`; nodemailer writes the `.` only after it. A session that
 * ends before then provably delivered nothing, and a rejected `beforeRelease` refuses the release.
 * What the OS send buffer still holds at the release is out of sight.
 */
function releaseGatePlugin(
  mail: { data: Record<symbol, unknown>; message: { processFunc(fn: (input: Readable) => Readable): void } },
  done: (err?: Error | null) => void,
): void {
  const gate = mail.data[RELEASE_GATE] as ReleaseGate | undefined;
  if (gate !== undefined) {
    gate.armed = true;
    mail.message.processFunc((input) => {
      const gated = new Transform({
        // An attachment arrives as one chunk; whole, the socket would queue all of it at once.
        transform(chunk: Buffer, _enc, cb) {
          for (let i = 0; i < chunk.length; i += GATE_PIECE_BYTES) this.push(chunk.subarray(i, i + GATE_PIECE_BYTES));
          cb();
        },
        flush(cb) {
          const refuse = (err: unknown): void => { cb(err instanceof Error ? err : new Error(String(err))); };
          const release = (): void => {
            if (gate.settled || gate.stopped === true) { refuse(new Error("the send had already ended")); return; }
            (gate.beforeRelease ?? (async () => undefined))().then(() => {
              if (gate.settled) { refuse(new Error("the send had already ended")); return; }
              gate.released = true;
              cb();
            }, refuse);
          };
          // Small messages fit the stream buffers before DATA is accepted: wait for the consumer.
          const drained = (): void => {
            if (gated.destroyed || gate.settled) { refuse(new Error("the send had already ended")); return; }
            if (gated.readableFlowing === true && gated.readableLength === 0 && queuedBelow(gated) === 0) {
              gate.sinks = pipesOf(gated).flatMap((data) => pipesOf(data));
              release();
              return;
            }
            setTimeout(drained, 5);
          };
          drained();
        },
      });
      input.on("error", (err) => gated.destroy(err));
      gate.stream = gated;
      if (gate.stopped === true) gated.destroy(new Error("the upload was stopped before its end"));
      return input.pipe(gated);
    });
  }
  done();
}

function buildRaw(mail: Mail.Options): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Composed outside the transport, so it takes the transport's two switches itself.
    new MailComposer({ ...mail, disableFileAccess: true, disableUrlAccess: true }).compile().build((err: Error | null, message: Buffer) => {
      if (err) reject(err); else resolve(message);
    });
  });
}
