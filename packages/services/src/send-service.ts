import { cleanDisplayName } from "@trafficflow/core/mailbox-address";
import type { DraftForwardSource, EmailAddress } from "@ohmail/wire";
import { FORWARD_MAX_RAW_BYTES, SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, notExists, or, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  checkBackgroundWrite,
  accountSettings, accountSyncState, attachments, CERT_CODES, contacts, drafts, endDraftFiles, isSafeMailboxErrorDetail, mailboxes, messageBodies, messages, outboundSends,
  outboundSendFingerprints, outboundSentCopies, readAccountErasedAt, reclaimSpace, recordChange,
  SERVER_UNAVAILABLE_RESPONSE_CODES, threads, type LedgerTx, type Tx,
} from "@trafficflow/db";
import {
  createLogger, cutFileParts, HTML_TRUNCATION_MARKER, htmlWords, isMessageGone, mintMessageId, normalizeMessageId, normalizeMime,
  prepareHtmlForStorage, recordSentMessage, SendNotSubmitted, SentCopyAppendFailed, spliceFileParts, type SentCopyFilePart,
  type AppendedSent, type Logger, type NativeLocator, type OutboundAddress, type OutboundMessage,
  type OpenSendAdapter, type RepoPort, type RoutingPort, type SendAdapter, type SentStoragePolicy,
} from "@trafficflow/core/mail";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import type { WorkerRepo } from "@trafficflow/core/adapters/drizzle-repo";

/** The Sent projection's transaction repo: the ports it writes through, plus the conditional
 *  folder completion `commitChange` requires (the plan is older than the transaction) and the
 *  read-state door its INBOX-copy arm writes through. */
type SentTxRepo = RepoPort & RoutingPort & Pick<WorkerRepo, "completeFolderState" | "adoptFolderState" | "applyExternalFlag">;
import { bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { appointedClock, appointedName, requireDraftContentRevision, requireSenderName } from "./draft-revision.js";
import {
  draftFilesChanged, namedDraftFiles, refuseUncarried, type DraftFilesSeen, type DraftFileSource, type HeldDraftFile,
} from "./draft-files-of-letter.js";
import { publishSentReaderChanges } from "./sent-reader-audience.js";
import { requireDraftForwardAttachments } from "./forward-draft-sources.js";
import { scheduledFilesMeta, type ScheduledFileMeta } from "./scheduled-send-files.js";
import {
  inLetterOrder, readerFor, repairedPart, REPAIRS_PER_REQUEST, type FetchedBytes, type OpenAdapter, type RepairBudget,
} from "./attachments-service.js";
import { ServiceError, SettleFailed, TransientDialRefusal } from "./errors.js";
import { headerPeople } from "./dto/header-people.js";
import { answerEnvelopeRefusal, isInvitationAnswerDraft, threadHeadersFit, type AnswerCalendar } from "./invitation-answer-draft.js";
import { requireUuid } from "./ids.js";
import { draftForwardSourceTuples, hasEditedQuotedHistory, repairLegacyDraftHtml } from "@trafficflow/core/outbound-text";
import { drawnCids, htmlToPlainText, prepareOutboundDelivery, sanitizeQuotedHtml } from "./outbound-html.js";
import { forwardedDate } from "./reader-clock.js";
import { carryDialect, dialect } from "@trafficflow/db/dialect";
import { RUN_AGAIN_WAITS_MS, delay, runAgain } from "./run-again.js";

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

/**
 * The default sink for the ONE thing on this path that is reported and never raised — a
 * record-at-send projection that failed. See {@link SendService.projectSentCopy}.
 *
 * Module scope because it is three closures and an object, and overridable through
 * {@link SendDeps.log} so a test can read the line rather than watch stdout.
 */
const defaultLog = createLogger({ service: "send" });

/** The domain of an email identity (`user@host` → `host`), for minting the id. */
function domainOf(address: string | null | undefined): string {
  const at = (address ?? "").lastIndexOf("@");
  return at >= 0 ? address!.slice(at + 1).trim() : "";
}

/**
 * Do two locators name the same physical message?
 *
 * Both halves, and the `ref` half is the one that carries the epoch (`${uidvalidity}:${uid}`), so
 * this is also what tells a re-adopted message from a merely re-read row. Used to decide whether a
 * re-read locator is worth a second fetch — see {@link SendService.streamForwardOriginal}.
 */
function sameLocator(a: NativeLocator, b: NativeLocator): boolean {
  return a.folder === b.folder && a.ref === b.ref;
}

/** Escape the five characters that would let a header value break out of an html quote. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * THE QUOTED ORIGINAL of a forward — a text block always, an html block when the draft is rich or
 * the original has html a reader sees (`ownHtml`). The header is the conventional forwarded-message
 * banner (From / Date / Subject). The original's stored html is RE-SANITIZED before quoting
 * (attacker-authored, and this is the last touch before the wire); a plain original is escaped
 * into `<br>`-joined text. THE BLOCK CARRIES NO SEPARATOR — `forwardJoin` owns that: a forward
 * may be sent with NO note, and a baked-in gap became the first thing in the mail (two blank lines
 * above the banner, a rule floating over nothing). A separator between two things belongs to the
 * join; the block starts on the banner.
 */
function forwardedQuote(
  orig: { from: string; date: Date | null; subject: string },
  originalText: string,
  originalHtml: string | null,
  clock: { zone?: string; locale?: string } = {},
  cids: ReadonlySet<string> = new Set(),
): { text: string; html: string; ownHtml: boolean } {
  // The date as the SENDER reads it, both parts: a raw ISO instant was what every forward carried.
  const dateStr = orig.date ? forwardedDate(orig.date, clock.zone, clock.locale) : "";
  const headerLines = [
    "---------- Forwarded message ----------",
    `From: ${orig.from}`,
    ...(dateStr ? [`Date: ${dateStr}`] : []),
    `Subject: ${orig.subject}`,
  ];
  // An html-only original stores no text or its html's words (no link targets); the plain
  // alternative then derives from the sanitized html, or a text-first reader loses the links.
  const safeHtml = originalHtml ? sanitizeQuotedHtml(originalHtml, cids) : null;
  const derived = originalHtml !== null && originalText !== "" && originalText === htmlWords(originalHtml);
  const plain = originalText.trim() !== "" && !derived ? originalText : safeHtml ? htmlToPlainText(safeHtml) : "";
  const text = `${headerLines.join("\n")}\n\n${plain}`;
  // The html is quoted only when a reader sees something in it and the store holds it whole;
  // otherwise the words are (a remote-pictures-only letter, a body cut at the stored cap).
  const shows = safeHtml !== null && !originalHtml!.endsWith(HTML_TRUNCATION_MARKER)
    && (/<img\b/i.test(safeHtml) || safeHtml.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/gi, " ").trim() !== "");
  const bodyHtml = shows ? safeHtml : plainAsHtml(plain);
  const html =
    `<div>---------- Forwarded message ----------</div>` +
    `<div>From: ${escapeHtml(orig.from)}</div>` +
    (dateStr ? `<div>Date: ${escapeHtml(dateStr)}</div>` : "") +
    `<div>Subject: ${escapeHtml(orig.subject)}</div>` +
    `<blockquote>${bodyHtml}</blockquote>`;
  return { text, html, ownHtml: shows };
}

/** Plain text as html: escaped, line breaks as `<br>`, no formatting added. */
const plainAsHtml = (s: string): string => escapeHtml(s).replace(/\n/g, "<br>");

/** What could pass for an address beside the real one, or turn it round on the screen. */
const NO_PLAIN_NAME = /[@<>\p{Cc}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u;
/** The original's sender on one line, `Name <address>`; the address alone without a name, or where the name could mislead. */
function namedSender(orig: { fromAddress: string; fromName: string | null }): string {
  const name = cleanDisplayName(orig.fromName?.replace(/\s+/g, " "));
  return name === "" || NO_PLAIN_NAME.test(name) ? orig.fromAddress : `${name} <${orig.fromAddress}>`;
}

/** Use the same original words in both alternatives of an ordinary reply. */
function composeReply(
  note: { text: string; html: string | null },
  original: { fromAddress: string; fromName: string | null; date: Date | null; locale: string | null },
  words: string,
  zone: string | undefined,
): { text: string; html: string } {
  const sender = original.fromName?.replace(/\s+/g, " ").trim() || original.fromAddress;
  const german = original.locale?.split("-")[0] === "de";
  const date = original.date ? forwardedDate(original.date, zone, german ? "de" : "en") : null;
  const attribution = german
    ? (date ? `Am ${date} schrieb ${sender}:` : `${sender} schrieb:`)
    : (date ? `On ${date}, ${sender} wrote:` : `${sender} wrote:`);
  const quoted = words.split("\n").map((line) => line === "" ? ">" : `> ${line}`).join("\n");
  const blankNote = note.text.trim() === "";
  const noteHtml = note.html || (blankNote ? "" : `<p>${plainAsHtml(note.text)}</p>`);
  return {
    text: forwardJoin(note.text, `${attribution}\n${quoted}`, "\n\n", blankNote),
    html: `${noteHtml}<p>${escapeHtml(attribution)}</p><blockquote>${plainAsHtml(words)}</blockquote>`,
  };
}

/** A Content-ID as a `cid:` url names it: no angle brackets. */
const bareCid = (contentId: string): string => contentId.replace(/[<>]/g, "");

/** The Content-IDs of the inline parts a forward carries: the pictures its quote may keep in place. */
function inlineCids(parts: ReadonlyArray<{ inline: boolean | null; contentId: string | null }>): Set<string> {
  return new Set(parts.flatMap((p) => (p.inline && p.contentId ? [bareCid(p.contentId)] : [])));
}

/**
 * THE AUTHOR'S NOTE ABOVE A QUOTED ORIGINAL — the separator only where there are two things.
 * `note` is the draft's own body (or its sanitized html); `quote` is `forwardedQuote`'s
 * separator-free block; `gap` stands between them in this part's syntax. A BLANK note — absent,
 * empty, or whitespace — yields the quote alone: the forwarded mail, opening on its own banner.
 * Blankness is judged on the PLAIN note in both arms, so the two parts of a multipart forward
 * cannot disagree about whether a note exists — the same `trim()` emptiness the client's Send
 * lock exempts (`mail-send.ts#canSend`).
 */
function forwardJoin(note: string, quote: string, gap: string, blankNote: boolean): string {
  return blankNote ? quote : note + gap + quote;
}

/** Per-call send deps: the INJECTED adapter factory (prod = makeSendAdapter; tests = a fake/GreenMail spy). */
export interface SendDeps {
  openSendAdapter: OpenSendAdapter;
  /**
   * THE ACCOUNT'S MANAGED STORAGE CAP, for the sent-copy projection — resolved lazily (per send,
   * inside the projection's own try): the cap is per-account and this bag is built per request.
   * The hosted API resolves it from the subscription row; the local engine and self-host server
   * type `UNMETERED_STORAGE_CAP` — a value somebody WROTE. ABSENT means REFUSAL, never unmetered:
   * `projectSentCopy` substitutes a resolver that throws, which costs exactly the projection
   * (swallowed and logged; the send answered `sent` long before), and the worker's Sent-folder
   * pass writes the row on its next cycle. A host nobody read gets a loud log line per send — and
   * can never get uncapped storage.
   */
  resolveStorageCap?: (ctx: ServiceContext) => Promise<SentStoragePolicy>;
  /**
   * THE PLATFORM CEILING OF THE HOST SERVING THIS SEND, in raw attachment bytes — and `undefined`
   * is not a fourth spelling of `null`. A NUMBER: this host's pipeline refuses a body above it,
   * so the send must stay under it (the hosted API passes `SEND_ATTACHMENT_MAX_TOTAL_BYTES`).
   * `null`: this host has NO platform ceiling — the local engine hands the message straight to
   * SMTP, so the only limit is the mail server's own. ABSENT: nobody said — resolved to
   * `SEND_ATTACHMENT_MAX_TOTAL_BYTES`, the STRICTER branch, deliberately: a host that forgets to
   * declare itself must not thereby acquire an unbounded one. See `effectiveAttachmentCap`.
   */
  surfaceMaxTotalBytes?: number | null;
  /**
   * Opens a per-mailbox handle to STREAM a forwarded message's original attachments from IMAP at
   * send time — the same `AttachmentAdapter` the byte routes use (`makeOpenAdapter`). Optional: a
   * plain send never touches it, and a caller that supplies none simply forwards no original files.
   */
  openFetchAdapter?: OpenAdapter;
  /**
   * THE STAGED-BYTES SOURCE — present only on a host that has object storage behind it.
   *
   * ABSENT is the local engine and every test that does not exercise staging, and a request that
   * names staged references on such a host is REFUSED rather than silently sent without its files.
   * That refusal is the whole reason this is an injected capability and not a module import: "the
   * standalone door never stages" is then a fact about what the host composed, provable from the
   * absence, instead of a rule somebody has to keep obeying.
   */
  stagedAttachments?: StagedAttachmentSource;
  /** Where the bytes of a draft's files come from (mail 0257); absent on a host that keeps none, and a send naming some is refused. */
  draftFiles?: DraftFileSource;
  /**
   * Where a RECORD-AT-SEND failure is reported. Absent ⇒ {@link defaultLog}, i.e. stdout, which is
   * the drain an operator reads on both hosts.
   *
   * It exists so the guard for that failure can assert the line rather than the absence of a
   * throw: "the send still succeeded" and "somebody can find out why the row is late" are two
   * different claims and a swallowed exception only makes the first one.
   */
  log?: Logger;
  /**
   * Override {@link SEND_ATTEMPT_CEILING_MS} for this attempt. A TEST SEAM, and it is the only
   * way the two ceiling outcomes can be driven: the alternative is a suite that waits twenty
   * real seconds per case, which is not a suite anybody runs.
   *
   * It is deliberately not a per-host configuration knob. The ceiling is a statement about how
   * long a person will watch a button, and that is the same number on every door.
   */
  attemptCeilingMs?: number;
  /**
   * OFFER A PASSING PRE-SMTP FAILURE AGAIN UNDER ITS KEY. Set by `POST /drafts/:id/send` alone,
   * whose clients replay a retryable answer under the same key once the wait it names has passed. A
   * transient refusal of a send holding its content claim, within {@link SEND_MAX_ATTEMPTS} and
   * {@link SEND_REARM_WINDOW_MS}, is then recorded re-armable and answered retryable. Absent, as on
   * the scheduled pass (nobody replays it), every failure stays final with its sentence on the row.
   */
  rearmTransient?: boolean;
  /**
   * THE HOST OUTLIVES THE ANSWER (the local engine, self-host): the Sent copy is waited for at most
   * {@link SEND_COPY_GRACE_MS} and then retried in memory until it lands. Absent (Cloud), the copy
   * is filed inside the request, bounded by {@link SEND_COPY_DEADLINE_MS}.
   */
  copyOutlivesAnswer?: boolean;
  /**
   * KEEP THE OWED COPY IN THE STORE: a delivered send's bytes are recorded before the first APPEND
   * and deleted once the copy is in Sent, so a quit, a crash, a restart or a long outage leaves it
   * for a late pass. `true` is the local engine (every letter, filed by {@link SendService.fileOwedCopies},
   * space reclaimed after); a server door names its {@link OwedCopyPolicy} and is filed by
   * `runOwedSentCopyPass`. Absent: the copy is owed in memory only.
   */
  keepOwedCopy?: boolean | OwedCopyPolicy;
  /**
   * How long after the reservation an upload may still end, on a host that keeps running (the
   * local engine sets {@link SEND_SUBMISSION_CEILING_MS}). Past it an upload is stopped before its
   * end-of-data mark and the send fails. Absent: no ceiling beyond the socket deadlines.
   */
  submissionCeilingMs?: number;
  /**
   * THE HOST IS LEAVING (the local engine's quit), asked once the press's transport has opened,
   * right before the offer. True holds the press: nothing is offered and nothing recorded, so its
   * reservation stays unoffered for the next start to forget (a Send again is held again), and the
   * answer is retryable, so the window keeps the press and sends it under its key then. The Sent
   * copy's re-dial never asks. Absent: never held.
   */
  holdOffer?: () => boolean;
  /** The copy's clock, {@link SEND_COPY_TIMING} by default. A test seam, never a host knob. */
  copyTiming?: Partial<SendCopyTiming>;
}

/** The Sent copy's waits: the grace a long-lived host waits, Cloud's deadline, and the retry back-off. */
export interface SendCopyTiming { graceMs: number; deadlineMs: number; waitsMs: readonly number[] }

/** Cloud waits for the copy inside the request: the 20 s ceiling + this + the finalize stay under 60 s. */
export const SEND_COPY_DEADLINE_MS = 25_000;
/** A long-lived host answers after this, with the copy still being retried. */
export const SEND_COPY_GRACE_MS = 3_000;
/** The back-off between copy attempts after the first, each on a fresh connection that looks first. */
export const SEND_COPY_RETRY_WAITS_MS: readonly number[] = [0, 5_000, 30_000, 120_000, 600_000];
export const SEND_COPY_TIMING: SendCopyTiming = {
  graceMs: SEND_COPY_GRACE_MS, deadlineMs: SEND_COPY_DEADLINE_MS, waitsMs: SEND_COPY_RETRY_WAITS_MS,
};
/** Owed copies filed per {@link SendService.fileOwedCopies} call: each is a whole message's bytes. */
export const SEND_COPY_OWED_BATCH = 2;
/** The wait after the n-th failed late filing (the last repeats): 1 min, 10 min, 1 h, 6 h, 24 h. */
export const SEND_COPY_OWED_WAITS_MS: readonly number[] = [60_000, 600_000, 3_600_000, 21_600_000, 86_400_000];
/**
 * A FULL MAILBOX IS ASKED AGAIN WITHIN THIS, however far its ladder has climbed: a person who frees
 * space there finds the copies in Sent minutes later, not a day later.
 */
export const SEND_COPY_OWED_FULL_WAIT_MS = 10 * 60 * 1000;
/** Refused late filings, each the copy's own, before an owed copy is given up: about three days. */
export const SEND_COPY_OWED_MAX_ATTEMPTS = 8;
/**
 * `attempts` carries the copy's own refused filings (below {@link SEND_COPY_OWED_MAX_ATTEMPTS}), and
 * in multiples of this the server pass's counts (`runOwedSentCopyPass`): its mailbox's run of
 * refusals of every copy, the ladder, and above it the copy's turn. The local engine writes only the first.
 */
export const SEND_COPY_OWED_MAILBOX_UNIT = 100;
/** The mailbox's run of refusals stays below this, in `attempts`' hundreds; the copy's turn sits above it. */
export const SEND_COPY_OWED_RUN_SPAN = 100;
/** The copy's own refused filings, out of an owed row's `attempts`. */
export function ownAttempts(attempts: number): number {
  return attempts % SEND_COPY_OWED_MAILBOX_UNIT;
}
/** The owed bytes are written and read in pieces of this many base64 characters, one row each: the
 *  desktop's store (PGlite) fails one value of about 17 MB in a single message, and the failure ends
 *  the store. A multiple of 4, so each piece decodes on its own. */
export const SEND_COPY_OWED_PIECE_CHARS = 4 * 1024 * 1024;

/**
 * A SERVER DOOR'S OWED COPY. `files`: a letter carrying files is kept in full. `endsWithAnswer`: the host
 * may be suspended once it answers, so the request's own IMAP work ends at its deadline and the
 * row is first due {@link SEND_COPY_OWED_SETTLE_MS} after it.
 */
export interface OwedCopyPolicy {
  readonly files: boolean; readonly endsWithAnswer: boolean;
  /** A letter whose files are all uploads is kept without them, until the uploads expire ({@link StagedCopyParts}). */
  readonly stagedFiles: boolean;
}
export const OWED_COPY_SELF_HOST: OwedCopyPolicy = { files: true, endsWithAnswer: false, stagedFiles: false };
export const OWED_COPY_CLOUD: OwedCopyPolicy = { files: true, endsWithAnswer: true, stagedFiles: false };

interface PreparedCopy {
  dueAt: Date;
  activation?: "active" | "deferred";
}

/**
 * AN OWED COPY KEPT WITHOUT ITS FILES (mail 0183 `staged_parts`): the copy with each upload's body cut
 * out (`skeleton`, base64), the delivered copy's sha256 and, per upload, where its body was cut. The late
 * pass splices the uploads back and files the copy only when it is the delivered one; the row goes at
 * `files_until`, the uploads' earliest expiry. Its `raw_b64` is empty and it is never due by its
 * `next_attempt_at` ({@link SEND_COPY_OWED_STAGED_NOT_DUE}): a build that reads none of mail 0183's
 * columns never takes it, and had it one, would find no letter in it.
 */
export interface StagedCopyParts { v: 1; sha256: string; skeleton: string; parts: Array<{ ticket: string } & SentCopyFilePart> }

/**
 * A COPY KEPT WITHOUT ITS FILES IS NEVER DUE BY `next_attempt_at`: it holds this, and its own
 * `files_next_attempt_at` says when it is tried. A build before mail 0183 reads only the first, so it
 * never takes the row, and deletes it once {@link SEND_COPY_OWED_HOLD_MS} has passed.
 */
export const SEND_COPY_OWED_STAGED_NOT_DUE = new Date(Date.UTC(9999, 11, 31));

/** Prepared MIME has no retry time until delivery is confirmed. */
const SEND_COPY_AWAITING_ACCEPTANCE = SEND_COPY_OWED_STAGED_NOT_DUE;

/** Cloud prepares its MIME before the SMTP answer. Only active copies are acceptance evidence. */
function acceptedCopyPredicate() {
  return or(
    isNull(outboundSentCopies.filesUntil), ne(outboundSentCopies.filesUntil, SEND_COPY_AWAITING_ACCEPTANCE),
    isNotNull(outboundSentCopies.stagedParts),
  );
}

/** Retry a failed activation only after the live filing deadline, from the settled send.
 * The head selects the whole letter. The marker on every piece makes concurrent repairs harmless. */
export async function repairPreparedCopies(
  tx: LedgerTx, at: Date, limit: number, scope?: { accountId: string; mailboxId?: string; id?: string },
): Promise<void> {
  const c = outboundSentCopies;
  const dormant = and(eq(c.filesUntil, SEND_COPY_AWAITING_ACCEPTANCE), isNull(c.stagedParts));
  const confirmed = await tx.select({ sendId: c.sendId, accountId: c.accountId }).from(c)
    .innerJoin(outboundSends, and(eq(outboundSends.id, c.sendId), eq(outboundSends.accountId, c.accountId)))
    .innerJoin(mailboxes, and(eq(mailboxes.id, c.mailboxId), eq(mailboxes.accountId, c.accountId)))
    .where(and(
      scope && eq(c.accountId, scope.accountId), scope?.mailboxId ? eq(c.mailboxId, scope.mailboxId) : undefined,
      scope?.id ? eq(c.sendId, scope.id) : undefined,
      eq(c.seq, 0), dormant, isNull(mailboxes.erasedAt),
      eq(outboundSends.status, "sent"), isNotNull(outboundSends.providerMessageId),
      lte(outboundSends.sentAt, new Date(at.getTime() - SEND_COPY_OWED_CLAIM_MS)),
    )).orderBy(asc(c.createdAt), asc(c.sendId)).limit(limit);
  for (const row of confirmed) {
    await tx.update(c).set({ nextAttemptAt: at, filesUntil: null, filesNextAttemptAt: null })
      .where(and(eq(c.accountId, row.accountId), eq(c.sendId, row.sendId), dormant));
  }
  // The roster cannot see the send. Let later candidates through while this one waits.
  if (scope?.id && !confirmed.length) {
    await tx.update(c).set({ filesNextAttemptAt: new Date(at.getTime() + SEND_COPY_OWED_CLAIM_MS) })
      .where(and(eq(c.accountId, scope.accountId), eq(c.sendId, scope.id), eq(c.seq, 0), dormant,
        or(isNull(c.filesNextAttemptAt), lte(c.filesNextAttemptAt, at))));
  }
}

/** `staged_parts` read back, or null when it is not one this build wrote. */
function stagedPartsOf(text: string): StagedCopyParts | null {
  try {
    const v = JSON.parse(text) as Partial<StagedCopyParts>;
    const whole = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0;
    if (v.v !== 1 || typeof v.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(v.sha256) || !Array.isArray(v.parts)) return null;
    if (typeof v.skeleton !== "string" || v.skeleton.length === 0) return null;
    return v.parts.every((p) => typeof p?.ticket === "string" && whole(p.at) && whole(p.len)) ? v as StagedCopyParts : null;
  } catch {
    return null;
  }
}

/** The uploads a staged copy is spliced from, for {@link SendService.fileOwedCopy}. */
type OwedFiles = { files: Uint8Array[] } | { gone: "files_expired" | "files_changed" } | { later: true };
/** After the request's deadline, before a server's late pass may take its copy. */
export const SEND_COPY_OWED_SETTLE_MS = 60_000;
/** How long a server keeps an owed copy it cannot file; past it the row is deleted and logged. */
export const SEND_COPY_OWED_HOLD_MS = 7 * 24 * 60 * 60 * 1000;
/** The lease a server's late pass sets on the rows it took, while it files them. */
export const SEND_COPY_OWED_CLAIM_MS = 5 * 60 * 1000;
/** The lease on a row whose account may not dial now (parked): looked at again after this. */
export const SEND_COPY_OWED_DEFER_MS = 60 * 60 * 1000;

/** What {@link SendService.fileOwedCopies} did with the copies it took. */
export interface OwedCopiesResult { filed: number; dropped: number; failed: number }

/**
 * One owed copy's filing ({@link SendService.fileOwedCopy}). `refused` is charged to nobody yet: the
 * caller tells whose refusal it was, and charges the copy's own ({@link SendService.chargeOwedCopy}).
 * `files`: the copy carries files, which makes a `LIMIT` a size verdict ({@link sentCopyRefusalOf}).
 */
export type OwedCopyFiling =
  | { readonly step: "filed" } | { readonly step: "dropped" } | { readonly step: "skipped" }
  | { readonly step: "refused"; readonly err: unknown; readonly bytes?: number; readonly files: boolean }
  | { readonly step: "unreachable"; readonly err: unknown };

const OWED_UNIT = sql.raw(String(SEND_COPY_OWED_MAILBOX_UNIT));
const OWED_RUN_SPAN = sql.raw(String(SEND_COPY_OWED_RUN_SPAN));
const OWED_TURN = sql.raw(String(SEND_COPY_OWED_MAILBOX_UNIT * SEND_COPY_OWED_RUN_SPAN));
/** `attempts` without its mailbox's run of refusals: the copy's own attempts and its turn. */
export const OWED_ATTEMPTS_WITHOUT_RUN =
  sql`${outboundSentCopies.attempts} - ${OWED_UNIT} * ((${outboundSentCopies.attempts} / ${OWED_UNIT}) % ${OWED_RUN_SPAN})`;

/**
 * A COPY FILED IN SENT SAYS ITS MAILBOX HAS ROOM: the whole copies it still owes that wait longer than
 * a lease and a settle are due now, and its run of refusals starts over. A wait inside that bound
 * stands: another pass may be filing the copy under its lease, on a clock a little behind, and a copy
 * filed by two passes is appended twice. A copy kept without its files moves on its own clock only; its
 * `next_attempt_at` keeps the placeholder a build before mail 0183 reads. One read when nothing is owed.
 */
export async function owedCopiesDueNow(ctx: ServiceContext, mailboxId: string): Promise<void> {
  const db = asTx(ctx);
  const [owed] = await db.select({ sendId: outboundSentCopies.sendId }).from(outboundSentCopies)
    .where(and(eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId))).limit(1);
  if (owed === undefined) return;
  const at = ctx.now();
  const bound = new Date(at.getTime() + SEND_COPY_OWED_CLAIM_MS + SEND_COPY_OWED_SETTLE_MS);
  await db.transaction(async (tx) => {
    await tx.update(outboundSentCopies).set({ nextAttemptAt: at }).where(and(
      eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId), eq(outboundSentCopies.seq, 0),
      isNull(outboundSentCopies.filesUntil), gt(outboundSentCopies.nextAttemptAt, bound),
    ));
    await tx.update(outboundSentCopies).set({ filesNextAttemptAt: at }).where(and(
      eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId), eq(outboundSentCopies.seq, 0),
      isNotNull(outboundSentCopies.filesUntil), gt(outboundSentCopies.filesNextAttemptAt, bound),
    ));
    await tx.update(outboundSentCopies).set({ attempts: OWED_ATTEMPTS_WITHOUT_RUN }).where(and(
      eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId), eq(outboundSentCopies.seq, 0),
      sql`${outboundSentCopies.attempts} % ${OWED_TURN} >= ${OWED_UNIT}`,
    ));
  });
}

/** The server's `LIMIT` (RFC 5530), which {@link sentCopyRefusalOf} reads as a size verdict only on a letter with files. */
function limitAnswer(err: unknown): boolean {
  const said = (err as { serverResponseCode?: unknown } | null)?.serverResponseCode;
  return typeof said === "string" && said.toUpperCase() === "LIMIT";
}

/** Whether an owed copy's bytes carry a file; bytes that will not parse are read as none. */
async function bytesCarryFiles(raw: Buffer): Promise<boolean> {
  try {
    return (await normalizeMime(raw)).attachments.length > 0;
  } catch {
    return false;
  }
}

/**
 * WHERE STAGED ATTACHMENT BYTES COME FROM, in two phases — the split is the point. `declare` is
 * metadata: what the caller's tickets say they weigh, one query, so the send can be REFUSED for
 * exceeding the cap before anything is transferred; a one-phase port would have to download to
 * find out, handing an authenticated caller a way to make this process pull arbitrary bytes it
 * then throws away. `fetch` is the bytes, outside the reservation transaction for
 * `streamForwardOriginal`' reason; it re-measures every object against its ticket, because `declare`
 * reports what a CLIENT asserted at mint time.
 */
export interface StagedAttachmentSource {
  /**
   * The caller's own tickets. Ids that name nothing, or another account's row, are simply absent.
   * `filename` and `contentType` ride beside the size — METADATA the mint stored, never content.
   * `sendContentFingerprint` folds a staged file by `(filename, contentType, sizeBytes)` and
   * cannot use the ticket ID: a re-send under a fresh key RE-STAGES, minting new ids for the same
   * files, so an id-keyed manifest would differ for an identical message and the duplicate guard
   * would miss every attachment-carrying send. Digesting the BYTES is not on the table: they live
   * in object storage, and reaching for them would put a network call inside the reserve
   * transaction.
   */
  declare(
    accountId: string, ids: readonly string[],
  ): Promise<Array<{ id: string; sizeBytes: number; expiresAt: Date; filename: string; contentType: string; contentSha256?: string | null }>>;
  /**
   * The bytes, in the order `ids` names them, ONE ENTRY PER DISTINCT ID. A repeated id is one
   * file and one download — see `resolveStagedAttachments`, which holds that invariant for every
   * caller rather than trusting each one to deduplicate first.
   *
   * Throws a {@link ServiceError} when an object is gone or larger than its ticket declared — a
   * send that silently dropped an attachment is a wrong send, exactly as a forward that dropped
   * the original's files would be.
   */
  fetch(accountId: string, ids: readonly string[], now: Date): Promise<SendAttachment[]>;
}

/** The decoded attachment bytes carried on the send request. */
export type SendAttachment = NonNullable<OutboundMessage["attachments"]>[number];

/**
 * Delivery inputs carried alongside the saved draft. Cloud can temporarily retain
 * the outgoing MIME, including these attachments, to recover the provider's Sent copy.
 */
export interface SendInput {
  /**
   * UPLOADED FILES — decoded bytes on the request. THE PRIMARY TRANSPORT, not a legacy one — the
   * field a future "can we drop
   * it yet" lands on. Every shipping client still emits it: the browser stages only ABOVE the
   * inline ceiling, so every send at or under 3 MB arrives here, and the desktop never stages on
   * either door. Update uptake does not bear on that and cannot be measured — no client-version
   * signal reaches the hosted service. The inline form can only be reconsidered once the
   * desktop's Cloud door stages and the browser stages unconditionally.
   */
  attachments?: SendAttachment[];
  /**
   * STAGED FILES — upload-ticket ids whose bytes are in object storage, not in this request. The
   * second accepted shape of one thing, and the narrower: it exists for the sends the request
   * body cannot carry at all. A send may carry either or both — the lists are concatenated,
   * inline first, and the cap applies to the total. The bytes reach exactly the same place an
   * inline attachment's do, on the same `OutboundMessage`. The staged upload has a separate
   * lifetime in object storage.
   */
  stagedAttachmentIds?: string[];
  /**
   * THE DRAFT'S FILES ON THE SERVER, as this press saw them: ALL of them, each by id and checksum ({@link namedDraftFiles}). An empty list says
   * there were none. Absent: the client predates them, and is refused while the draft has one that does not ride with it.
   */
  seenFiles?: DraftFilesSeen;
  /**
   * FORWARD THIS ORIGINAL — the id of the message being forwarded, or absent for a normal send.
   *
   * The server, not the client, turns this into mail: it refuses a `no_forward` original (the
   * sensitive-leak gate), appends the quoted original to the body, and streams the original's
   * attachments from IMAP. The id is all the client is trusted with, because a client-assembled
   * quote is exactly the seam a redacted body would escape through.
   */
  forwardOf?: string | null;
  /**
   * WHICH OF THE ORIGINAL'S PARTS GO — attachment ids, only beside `forwardOf`. Absent: every part
   * (the first `FORWARD_MAX_PARTS` in the letter's order). Present: exactly these, selected among the original's
   * own rows; one that is not refuses `forward_parts_changed` (409) and nothing is reserved.
   */
  forwardParts?: readonly string[];
  /**
   * The person confirmed forwarding a `no_forward` original after the client's one-sentence ask.
   * Without it such a forward is refused (403); with it the forward proceeds like any other.
   */
  forwardConfirmed?: boolean;
  /**
   * The sender's IANA zone, for the original's date in a forward's header and a reply's quote, and the locale of the
   * forward's (a reply is written in the account's language). Unstated: UTC, English.
   */
  forwardZone?: string;
  forwardLocale?: string;
  /**
   * WHICH VERSION OF THE DRAFT THIS PRESS WAS COMPOSED AGAINST — the `DraftDTO.contentRevision`
   * the client last saw, carried back so the send can assert the row is still the one it wrote.
   * Absent means UNSTATED (a client that predates the field), and an unstated press is admitted:
   * the refusal exists to stop a wrong delivery, not to stop an older client sending its own mail.
   */
  ifContentRevision?: string;
  /** The sender name on screen at the press, null for none ({@link requireSenderName}). Absent: unstated, and admitted. */
  ifSenderName?: string | null;
  /**
   * SEND THE HELD MESSAGE AGAIN: the draft's open `unverified` attempt goes again under its own
   * Message-ID and content claim, Sent checked first (`SendService.prepareAgain`). The press's own key
   * answers its replays. Never with staged files or forward fields: the held row names its original.
   */
  again?: boolean;
  /**
   * AN INVITATION'S ANSWER: the calendar part its letter carries, written from the invitation's row,
   * and the envelope it was written for. Set by the answer's service alone, for its own draft
   * (`invitation-answer-draft.ts`); never stored, and never on any other letter.
   */
  calendar?: AnswerCalendar;
}

/** How many original parts a forward may re-attach, and their combined byte ceiling. */
export const FORWARD_MAX_PARTS = 100;
export const FORWARD_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/**
 * The forwarded parts the person kept, as a request names them: absent stays absent (every part
 * goes); otherwise a list of at most `FORWARD_MAX_PARTS` ids, duplicates dropped, and only beside a
 * forward. Anything else is a 400, never a guess about which files to send. The send route and the
 * draft doors both read it here.
 */
export function readForwardParts(raw: unknown, forwardOf: string | null | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!forwardOf) throw new ServiceError("validation_failed", 400, "forwardParts needs forwardOf");
  return forwardPartsList(raw);
}

/** The list's own shape, without the forward it needs beside it. */
export function forwardPartsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new ServiceError("validation_failed", 400, "forwardParts must be a list");
  if (raw.length > FORWARD_MAX_PARTS) {
    throw new ServiceError("validation_failed", 400, `forwardParts must contain at most ${FORWARD_MAX_PARTS} entries`);
  }
  return [...new Set(raw.map((id) => requireUuid(id, "forwardParts")))];
}

/**
 * THE PARTS THIS SEND CARRIES: the request's list, else the row's when the row forwards the same
 * original. One answer for the part selection and the content claim, so the two cannot disagree.
 */
function forwardPartsOf(d: typeof drafts.$inferSelect, input: SendInput): readonly string[] | undefined {
  if (input.forwardParts !== undefined) return input.forwardParts;
  const forwardOf = input.forwardOf ?? d.forwardOfMessageId ?? null;
  return forwardOf && d.forwardOfMessageId === forwardOf ? d.forwardParts ?? undefined : undefined;
}

export { FORWARD_MAX_RAW_BYTES, SEND_MAX_ATTACHMENT_PARTS } from "@trafficflow/core/attachment-limits";

/** Where a forward's quoted words come from: already joined from the store, or read from the mailbox. */
type ForwardWords =
  | { kind: "stored" }
  | {
      kind: "mailbox";
      banner: { from: string; date: Date | null; subject: string };
      clock: { zone?: string; locale?: string };
      note: string; noteHtml: string | null; blankNote: boolean;
    };
type ForwardSource = {
  parts: ForwardPart[]; mailboxId: string; locator: NativeLocator; messageId: string; words: ForwardWords;
};

/**
 * THE ONE COMPOSER of a forward's body: the note, then the quoted original, in text and (for a rich
 * note, or an original with html of its own, whose inline pictures need an html part) html, a
 * plain note joining it escaped. Called from the reservation for stored words and from the mailbox
 * read for words the store let go, so the two sources differ in where the words come from and nowhere else.
 */
function composeForward(
  note: { text: string; html: string | null; blank: boolean },
  banner: { from: string; date: Date | null; subject: string },
  originalText: string, originalHtml: string | null,
  clock: { zone?: string; locale?: string },
  cids: ReadonlySet<string>,
): { text: string; html?: string } {
  const quoted = forwardedQuote(banner, originalText, originalHtml, clock, cids);
  const noteHtml = note.html ? note.html : quoted.ownHtml ? plainAsHtml(note.text) : null;
  return {
    text: forwardJoin(note.text, quoted.text, "\n\n", note.blank),
    ...(noteHtml !== null ? { html: forwardJoin(noteHtml, quoted.html, "<br><br><hr>", note.blank) } : {}),
  };
}

function forwardPartsChanged(): ServiceError {
  return new ServiceError(
    "forward_parts_changed", 409,
    "Nothing was sent. The files of the message you're forwarding changed. Open it again and forward it.",
  );
}
function forwardOriginalUnavailable(): ServiceError {
  return new ServiceError("forward_original_unavailable", 409, "The original could not be loaded, so it was not forwarded.");
}
function forwardTooLarge(): ServiceError {
  return new ServiceError("payload_too_large", 413, `the forwarded attachments exceed ${FORWARD_MAX_TOTAL_BYTES} bytes`);
}
/**
 * A forwarded part is the row's file or the send stops before any SMTP write: the same gate and
 * repair the download door runs ({@link repairedPart}), worded for a send, because a wrong file
 * forwarded goes to a third party.
 */
async function forwardedPart(read: () => Promise<FetchedBytes>): Promise<FetchedBytes> {
  try {
    return await read();
  } catch (err) {
    if (!(err instanceof ServiceError) || err.code !== "attachment_part_mismatch") throw err;
    throw new ServiceError(
      "attachment_part_mismatch", 409,
      "Nothing was sent. One of the forwarded attachments could not be verified: the mail server " +
        "returned a different part of the original. The file is still in your mailbox.",
      err.details, false,
    );
  }
}
/**
 * A failed read of a husked original's words: a sentence already chosen (moved, the mail server's
 * own refusal) stands; over the ceiling is the parts' 413; anything else is "could not be loaded".
 * Never a send with the words dropped.
 */
function forwardReadRefusal(err: unknown): unknown {
  if (err instanceof ServiceError) return err;
  if ((err as { code?: unknown } | null)?.code === "ERAWTOOLARGE") return forwardTooLarge();
  return forwardOriginalUnavailable();
}

/**
 * HOW MANY ADDRESSES ONE SENT MESSAGE MAY REACH — `to` + `cc` + `bcc`, together. The per-MESSAGE
 * ceiling lives here because here the count becomes network: one `RCPT TO` per address. 500 — the
 * LARGEST per-message ceiling among connected providers (Outlook and iCloud allow 500, Gmail
 * 100); a Gmail-derived 100 would refuse an Outlook send that provider delivers. The bound stops
 * the UNBOUNDED case; a stricter provider answers with its own refusal. Checked INSIDE the
 * reserve transaction so a throw rolls the reservation back. It guards the STORED ROW:
 * `DRAFT_MAX_RECIPIENTS` bounds each field at 100, so a `DraftsService` draft holds at most 300 —
 * this catches older rows, because a row outlives the validator that wrote it.
 */
export const SEND_MAX_RECIPIENTS = 500;

/**
 * The longest `filename` and `contentType` one attachment entry may carry.
 * `SEND_MAX_ATTACHMENT_PARTS` bounds how MANY entries, `SEND_ATTACHMENT_MAX_TOTAL_BYTES` their
 * CONTENT — and each entry's two strings were bounded by neither. They are not content: they
 * become MIME header parameters and a stored column on the staged ticket, so a hundred entries
 * carrying a megabyte filename each is a megabyte-per-header message the transport has to build.
 * 255 is the practical filename ceiling every mainstream filesystem shares, and a content type is
 * far shorter — one number for both, because a caller exceeding either has not sent a filename or
 * a media type.
 */
export const SEND_ATTACHMENT_FIELD_MAX_CHARS = 255;

/**
 * THE STAGED LIST, WITH EACH TICKET NAMED ONCE — first occurrence wins, order preserved. A REPEAT
 * IS A SKIP, NOT A REFUSAL: `ComposeAttach` answers a re-picked file with a collapse and a muted
 * sentence, and erroring here would contradict the form directly above it, spending a composed
 * message on what is at worst a client bug. THE INLINE LIST IS NOT DEDUPED, and the asymmetry is
 * the point: a staged id is a REFERENCE — naming it twice buys a second download of bytes the
 * caller did not send (the amplification); an inline entry CARRIES its bytes — naming it twice
 * costs the caller twice and is counted twice. This does not decide the count ceiling:
 * `SEND_MAX_ATTACHMENT_PARTS` is refused against the list AS SENT, ahead of this.
 */
export function dedupeStagedIds(ids: readonly string[] | undefined): string[] {
  return ids ? [...new Set(ids)] : [];
}

/** One original part to re-stream on a forward — metadata only; the bytes are fetched at send. */
interface ForwardPart {
  /** The attachment row, and the fingerprint its streamed bytes are checked against. */
  id: string;
  contentSha256: string | null;
  partId: string | null;
  filename: string;
  contentType: string;
  contentId: string | null;
  inline: boolean;
}

/**
 * THE CEILING ON TOTAL ATTACHMENT BYTES in one send.
 *
 * The hosted API runs behind a serverless request-body limit (~4.5 MB on Vercel). Attachment bytes
 * ride the send request, so their total has to leave headroom for the JSON envelope AND for the
 * base64 inflation of transporting them as text (~1.33×). 3 MB of raw bytes encodes to ~4 MB, which
 * clears the limit with room to spare; a larger cap would let a send our own rule accepts be
 * rejected by the platform before this handler ever runs, with an opaque error the user cannot act
 * on. The compose surface states this number rather than discovering it at send time.
 */
export const SEND_ATTACHMENT_MAX_TOTAL_BYTES = 3 * 1024 * 1024;

/**
 * WHAT THE MESSAGE COSTS BEFORE A SINGLE ATTACHMENT BYTE — headers, MIME boundaries, and the body
 * somebody typed. `SIZE` bounds the whole document, and `attachmentBudgetFor` converts it into a
 * budget for attachment bytes only; everything else must come out of the announcement first or
 * the conversion is optimistic by exactly the size of the letter. 64 KiB is generous for headers
 * and boundaries and covers an ordinary body. It is not a bound on the body — a megabyte of typed
 * text can still be refused by the server — and erring high costs the user 64 KiB of attachment
 * they never notice, while erring low costs a bounced send.
 */
export const SEND_MIME_ENVELOPE_BYTES = 64 * 1024;

/**
 * THE PER-OBJECT CEILING OF THE STAGING BUCKET, and therefore of the transport that uses it.
 * Uploading straight to object storage removes the request-body limit, not every limit: the
 * bucket refuses an oversize object in the BROWSER's PUT — after the mint answered 201 and after
 * the person waited — and the client can only say "try again", a retry that can never succeed. So
 * the number is stated here, applied by the mint, and declared by the hosted window as its
 * surface. It MIRRORS the bucket's `file_size_limit` and cannot verify it: a bucket configured
 * LARGER goes unused above this line; one configured SMALLER reintroduces the failure. Raising
 * this means raising the bucket first.
 */
export const SEND_STAGED_OBJECT_MAX_BYTES = 40 * 1024 * 1024;

/**
 * THE `SIZE` ASSUMED FOR A MAILBOX THAT HAS ANNOUNCED NONE — a provider-typical message limit,
 * budgeted like a real announcement. The inline constant is a fact about the hosted request body,
 * not about a mail server; past this the server's own answer decides. Mirrors the compose form's
 * `COMPOSE_ATTACH_UNMEASURED_MESSAGE_BYTES`, pinned by the parity suite.
 */
export const SEND_UNMEASURED_MESSAGE_BYTES = 25 * 1024 * 1024;

/**
 * AN ANNOUNCED `SIZE` IS ABOUT THE ENCODED MESSAGE; this converts it into a budget for RAW
 * attachment bytes. RFC 1870's `SIZE` bounds the MIME document: attachments are base64 (4 chars
 * per 3 bytes) wrapped at 76 with CRLF, so the expansion is (4/3)·(78/76) and the inverse is
 * exactly 19/26 — 25 MB of files is about 34 MB of message. Reading the announcement as a raw
 * budget overshoots by a third: the user's own provider bounces the send after the wait.
 * Invisible while every mailbox fell back to the 3 MB constant. FLOORED AT ONE BYTE: zero and
 * negative read as "not a ceiling" in `effectiveAttachmentCap`, which would make the stingiest
 * server the most permissive.
 */
export function attachmentBudgetFor(announcedMessageBytes: number): number {
  const forAttachments = announcedMessageBytes - SEND_MIME_ENVELOPE_BYTES;
  if (forAttachments <= 0) return 1;
  return Math.max(1, Math.floor((forAttachments * 19) / 26));
}

/**
 * THE CAP THAT APPLIES TO ONE SEND — the smaller of what the HOST can carry (`surfaceMax`, the
 * request pipeline) and what the MAIL SERVER accepts (`mailboxMax`, the per-mailbox RFC 1870
 * `SIZE` probe, mail 0055). THE `min` IS THE POINT: a provider announcing 2 MB binds a hosted
 * compose to 2 MB — without it the product accepts the send and the user's own server bounces it.
 * An `undefined` surface resolves to the product constant; a mailbox that announced nothing
 * counts as {@link SEND_UNMEASURED_MESSAGE_BYTES}, never as unbounded. Non-positive values are
 * ignored: `SIZE 0` means "no fixed maximum" (RFC 1870 §6), so the surface alone binds.
 */
export function effectiveAttachmentCap(
  surfaceMax: number | null | undefined,
  mailboxMax: number | null | undefined,
): number {
  const usable = (n: number | null | undefined): n is number =>
    typeof n === "number" && Number.isFinite(n) && n > 0;
  const surface = surfaceMax === undefined ? SEND_ATTACHMENT_MAX_TOTAL_BYTES : surfaceMax;
  const bounds: number[] = [];
  if (usable(surface)) bounds.push(surface);
  if (mailboxMax === null || mailboxMax === undefined) {
    // UNPROBED: the assumed provider-typical `SIZE`, budgeted like an announcement.
    bounds.push(attachmentBudgetFor(SEND_UNMEASURED_MESSAGE_BYTES));
  } else if (usable(mailboxMax)) {
    // A REAL ANNOUNCEMENT, which is about the encoded message — see `attachmentBudgetFor`.
    bounds.push(attachmentBudgetFor(mailboxMax));
  }
  return bounds.length > 0 ? Math.min(...bounds) : attachmentBudgetFor(SEND_UNMEASURED_MESSAGE_BYTES);
}

/**
 * WHICH SURFACE CEILING THIS SEND RIDES — a property of the TRANSPORT THE BYTES TOOK, not of the
 * host. `surfaceMaxTotalBytes` describes the REQUEST PIPELINE; staged bytes went browser → object
 * storage on a signed URL, so no request-body limit stands between compose and transport. A send
 * carrying ONLY staged references resolves the surface to `null` — explicitly uncapped, the local
 * engine's value — leaving the mailbox's own `SIZE` as the ceiling. A send carrying ANY inline
 * attachment keeps the host's declaration, MIXED included: the inline half really did ride the
 * request body, and lifting the limit lets through a request the platform refuses first, with an
 * opaque error. No attachments keeps the declaration too — one fewer branch.
 */
export function sendSurfaceFor(
  hostSurfaceMax: number | null | undefined,
  input: Pick<SendInput, "attachments" | "stagedAttachmentIds">,
): number | null | undefined {
  const staged = input.stagedAttachmentIds?.length ?? 0;
  const inline = input.attachments?.length ?? 0;
  return staged > 0 && inline === 0 ? null : hostSurfaceMax;
}

/**
 * How old a `pending` reservation must be before it counts as ORPHANED rather than in flight.
 *
 * It has to exceed the longest possible lifetime of a sending invocation, or the recovery path
 * will probe Sent for a send that is still happening and mark a succeeding send `unverified`.
 * The hosted API runs under a 60-second invocation ceiling, and the IMAP/SMTP deadlines
 * (`DEFAULT_NET_TIMEOUTS`) keep a single attempt well under that, so 10 minutes is
 * comfortably past "no invocation can still be alive" while still being a delay a human will
 * wait out rather than a state they are stuck in.
 */
export const SEND_STALE_AFTER_MS = 10 * 60 * 1000;

/**
 * HOW LONG AN UPLOAD MAY RUN on a host that keeps running, from the reservation: short of {@link
 * SEND_STALE_AFTER_MS}, so the attempt ends before a resolver may decide its row. Past it the end of
 * the message is never released and the send fails as dropped; a session already released is ended,
 * its outcome unknown.
 */
export const SEND_SUBMISSION_CEILING_MS = 8 * 60 * 1000;

/**
 * HOW MANY ATTEMPTS ONE PRESS MAY HAVE, the first included. A send that failed for a passing reason
 * before any SMTP (its mail server unreachable, busy or slow to answer, or our own per-mailbox IMAP
 * cap full when a forward read its original) is answered retryable, and
 * its same-key replay re-arms the one reservation (`reserve`): a retry is a replay of one row under
 * one minted Message-ID, never a second message. Bounded by this and {@link SEND_REARM_WINDOW_MS}.
 */
export const SEND_MAX_ATTEMPTS = 3;

/**
 * HOW LONG AFTER THE RESERVATION A FAILED ATTEMPT MAY STILL BE RE-ARMED, from its `created_at`.
 * Short of {@link SEND_STALE_AFTER_MS} by a whole attempt and a minute: a re-armed row is `pending`
 * on the reservation's own clock, so its last attempt must end long before it could read as orphaned.
 */
export const SEND_REARM_WINDOW_MS = 120_000;

/** The wait the answer names before the second attempt and before the third, in seconds. */
export const SEND_REARM_WAIT_S: readonly number[] = [2, 5];

/**
 * HOW LONG THE ENGINE KEEPS LOOKING FOR AN `unverified` SEND ITSELF. A reservation closed
 * `unverified` used to be final: nothing ever looked in the Sent folder again, and the person was
 * asked a question the engine could have answered. For this window the reconciling pass re-reads
 * the account's mirror every cycle and searches Sent over IMAP inside {@link
 * SEND_UNVERIFIED_PROBE_AT_MS}; a hit resolves the row `sent` with `resolved_by = 'sent_folder'`.
 * Past it the row says plainly that the message is not in Sent and offers the two acts; the
 * mirror is still read for {@link SEND_UNVERIFIED_MIRROR_MS}, without a login.
 */
export const SEND_UNVERIFIED_RECHECK_MS = 20 * 60 * 1000;

/**
 * HOW LONG THE MIRROR IS STILL READ FOR A HELD SEND — an indexed read, no login. A copy the mirror
 * syncs after the checking window is the send delivered, and settles the row before anyone answers.
 */
export const SEND_UNVERIFIED_MIRROR_MS = 24 * 60 * 60 * 1000;

/**
 * WHEN THE IMAP PROBE RUNS, as ages after the row was held (`drafts.updated_at`, written by the
 * close) — a LOGIN each, so bounded to two: one a minute in, when a provider that files sent mail
 * itself has done so, one as the last word before the window closes. Each window is
 * {@link SEND_UNVERIFIED_PROBE_WINDOW_MS} wide so a pass every minute meets it; a pass that
 * skips a window (a pre-empted invocation) skips that probe — the mirror arm still runs.
 */
export const SEND_UNVERIFIED_PROBE_AT_MS: readonly number[] = [60_000, 15 * 60_000];
export const SEND_UNVERIFIED_PROBE_WINDOW_MS = 5 * 60 * 1000;

/** Is an `unverified` attempt of this age inside one of the IMAP probe windows? */
export function inUnverifiedProbeWindow(ageMs: number): boolean {
  return SEND_UNVERIFIED_PROBE_AT_MS.some((at) => ageMs >= at && ageMs < at + SEND_UNVERIFIED_PROBE_WINDOW_MS);
}

/**
 * HOW LONG AN ACCOUNT'S CLAIM ON ONE MESSAGE'S CONTENT STANDS. Inside it, a second send of the
 * identical message from the same mailbox is REFUSED, whatever key it carries; outside, the claim
 * is reclaimed. One hour: the failure defended is a person pressing Send again after an outcome
 * they could not read (seconds to minutes); the cost falls on a DELIBERATE identical re-send
 * (hours to days). NOT coupled to `IDEMPOTENCY_TTL_MS` (a key's replay) or `SEND_LOCK_TTL_MS` (a
 * client's resume). ENFORCED AT THE DECISION, NEVER BY THE PRUNE — the standalone engine has NO
 * maintenance pass, so prune-based expiry would be infinite on every desktop. A client that lost
 * its key is protected by the draft-status refusal.
 */
export const SEND_DUPLICATE_WINDOW_MS = 60 * 60 * 1000;

/**
 * WHAT THE SERVER SAYS WHEN IT REFUSES A DUPLICATE — one sentence per state the FIRST send is in:
 * `sent` — a copy is provably out there; `unverified` — the fate is unknown, the reader has
 * somewhere to look; `pending` — happening right now. WHO READS IT: not the web shell (it renders
 * its own copy from `details.firstSend`); this is for an API consumer, an older client, and the
 * Drafts row of a SCHEDULED send (`send_error`). ISO-8601 — none of those readers has a locale
 * this process knows. WHICH INSTANT: for `sent`, `outbound_sends.sent_at` — the delivery's clock
 * — never the claim's `created_at`, restamped on every re-point, which named a time nothing
 * happened at. For `unverified`, the claim's stamp; `pending` carries no time.
 */
export function duplicateSendSentence(firstSendStatus: string, at: Date): string {
  const when = at.toISOString();
  if (firstSendStatus === "sent") {
    return `This exact message was already sent from this mailbox at ${when}. `
      + "Nothing was sent now — change the message to send it again.";
  }
  if (firstSendStatus === "unverified") {
    return `An identical message was sent from this mailbox at ${when} and could not be confirmed. `
      + "Check your Sent folder; nothing was sent now.";
  }
  // Deliberately does not promise an ending. The first attempt may still fail before it reaches the
  // mail server, in which case this message has NOT been sent and the retry that follows will send
  // it — so a sentence claiming the message is on its way would be a state the product cannot vouch
  // for. The caller retries rather than settling on this.
  return "This exact message is already being sent from this mailbox. Nothing was sent again; "
    + "ohmail is still waiting to hear how the first attempt ended.";
}

/** The longest display name a header carries — the drafts' own bound. */
const OUTBOUND_NAME_MAX = 100;

/**
 * A sender or recipient as the outbound message carries it: the name with its address, or the bare
 * address when there is no name. Control characters go (a CR or LF must never reach a header),
 * whitespace collapses, and the name is capped. Never a `"Name <addr>"` string (`OutboundAddress`).
 */
export function outboundAddress(a: { name?: string | null; address: string }): OutboundAddress {
  // eslint-disable-next-line no-control-regex
  const name = Array.from(cleanDisplayName((a.name ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ")))
    .slice(0, OUTBOUND_NAME_MAX).join("").trim();
  return name === "" ? a.address : { name, address: a.address };
}

/**
 * WHAT MAKES TWO SENDS THE SAME MESSAGE — the digest the content claim is keyed on. Every member
 * is something a RECIPIENT can perceive; the exclusions are load-bearing: `draftId` (the field
 * the defect moves), `mailboxId` (already a KEY COLUMN), the minted Message-ID, the idempotency
 * key, the thread id, the From display name. `forwardOf` IS in it: two forwards of DIFFERENT
 * originals with no note agree on everything else. Addresses compare as the delivery sees them.
 * Attachments fold by `(filename, contentType, sizeBytes)` in ONE sorted list. `JSON.stringify`
 * over an ARRAY, never a delimiter join (the safe-looking separator is a control byte). SHA-256:
 * a collision HERE suppresses a message somebody wrote.
 */
export function sendContentFingerprint(input: {
  to: readonly EmailAddress[];
  cc: readonly EmailAddress[];
  bcc: readonly EmailAddress[];
  subject: string;
  /**
   * BOTH HALVES, SEPARATELY — never `html ?? body` collapsed into one member.
   *
   * Collapsing them made two genuinely different messages hash alike: a PLAIN draft whose body is
   * the literal text `<p>Approved</p>` and a RICH draft whose markup is `<p>Approved</p>` produce
   * the same string, so the second was refused as a copy of the first. One arrives as visible
   * angle brackets and the other as a formatted line — different to the recipient, which is the
   * only test that matters here.
   */
  html: string | null;
  body: string;
  inReplyToMessageId: string | null;
  forwardOf: string | null;
  /** The forwarded parts a send named, when it named them; absent keeps every older digest. */
  forwardParts?: readonly string[] | null;
  forwardSources?: readonly DraftForwardSource[] | null;
  sendAt: Date | null;
  /**
   * Inline files, digested by CONTENT. Staged files never reach here — a send carrying them is
   * excluded from the content claim entirely (see `reserve`): metadata is not an identity. The
   * metadata fold was wrong for inline files, and the counter-example is ordinary: attach
   * `invoice.csv`, correct one figure, send the correction — same name, type, byte length; the
   * digests collided and the CORRECTION never left while the screen said sent. Silently not
   * sending is worse than sending twice. The bytes were available all along: an inline attachment
   * arrives decoded. Staged files were measured refusing a corrected 5 MiB file the same way, so
   * they are excluded outright rather than covered by an identity that is not one.
   */
  attachments: ReadonlyArray<{
    filename: string; contentType: string; sizeBytes: number; contentSha256: string | null;
  }>;
  /**
   * The calendar part's SHA-256, when the letter carries one (an invitation's answer): two answers
   * to one invitation differ in it alone. Absent keeps every older digest.
   */
  calendar?: string | null;
}): string {
  const addrs = (xs: readonly EmailAddress[]): string[] =>
    [...new Set(xs.map((a) => a.address.trim().toLowerCase()))].sort();
  const files = input.attachments
    .map((a) => [a.filename, a.contentType, a.sizeBytes, a.contentSha256] as const)
    .map((t) => JSON.stringify(t))
    .sort();
  const canonical = JSON.stringify([
    addrs(input.to), addrs(input.cc), addrs(input.bcc),
    input.subject,
    input.html,
    input.body,
    input.inReplyToMessageId ?? null,
    input.forwardOf ?? null,
    input.sendAt ? input.sendAt.toISOString() : null,
    files,
    ...(input.forwardParts ? [[...new Set(input.forwardParts)].sort()] : []),
    ...(input.forwardSources?.length ? [{ forwardSources: draftForwardSourceTuples(input.forwardSources) }] : []),
    ...(input.calendar ? [{ calendar: input.calendar }] : []),
  ]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

const inlineFilesOf = (input: SendInput): ScheduledFileMeta[] => (input.attachments ?? []).map((a) => ({
  filename: a.filename, contentType: a.contentType, sizeBytes: a.content.byteLength,
  contentSha256: createHash("sha256").update(a.content).digest("hex"),
}));

/**
 * THE CLAIM'S DIGEST FOR THIS DRAFT AND THIS REQUEST — one computation for the claim a fresh
 * reservation takes and the proof a re-arm reads, so the two cannot disagree about what "the same
 * message" is. The STORED text, not the assembled one: a forward's quote is covered by `forwardOf`.
 * Inline files are digested by content; a send carrying staged files takes no claim at all.
 */
function contentFingerprintOf(
  d: typeof drafts.$inferSelect, input: SendInput,
  /** The files as stored, when the bytes are not in hand: an appointment's (mail 0179), or a draft's own beside the request's. */
  files: readonly ScheduledFileMeta[],
): string {
  const forwardParts = forwardPartsOf(d, input);
  return sendContentFingerprint({
    to: (d.to as EmailAddress[]) ?? [],
    cc: (d.cc as EmailAddress[]) ?? [],
    bcc: (d.bcc as EmailAddress[]) ?? [],
    subject: d.subject,
    html: d.html ?? null,
    body: d.body,
    inReplyToMessageId: d.inReplyToMessageId ?? null,
    forwardOf: input.forwardOf ?? d.forwardOfMessageId ?? null,
    ...(forwardParts ? { forwardParts } : {}),
    forwardSources: d.forwardSources,
    sendAt: d.sendAt ?? null,
    attachments: files,
    ...(input.calendar ? { calendar: createHash("sha256").update(input.calendar.text, "utf8").digest("hex") } : {}),
  });
}

/**
 * The Drafts-row sentence for a definite non-delivery whose cause has no sentence of its own. A
 * `ServiceError` carries one and is quoted verbatim (`finalizeFailed`); this is for everything
 * else — a socket reset during login, a storage read that threw, any unexpected fault inside the
 * pre-SMTP window. Those messages are diagnostics, not sentences: they name hosts, ports and
 * library internals, and belong in the log. It states the one certain fact and the one action
 * that works. It deliberately does NOT say "check your Sent folder" — that sentence is reserved
 * for `unverified`, where the fate really is unknown; saying it here is the exact lie the
 * pre-SMTP window was built to stop.
 */
export const SEND_FAILED_SENTENCE =
  "This was not sent — the message never reached your mail server. Send it again.";

/**
 * HOW LONG ONE SEND ATTEMPT MAY HOLD THE PRESS. Not a network deadline — `DEFAULT_NET_TIMEOUTS`
 * bounds each socket operation; a send is a SEQUENCE of them, each able to sit just under its own
 * deadline, so the sequence had no ceiling but the platform kill. The clock starts once the
 * RESERVATION HAS COMMITTED; `reserve` stays outside — a breach there has no reservation to
 * finalize and no key to answer under (`resumeExisting` resolves that state). The number sits far
 * above every healthy attempt and far below the 60-second invocation kill, which has no `finally`
 * and no response. A BREACH means: before `adapter.send` — DEFINITE non-delivery (`failed`); at
 * or after — UNKNOWN fate, answered `queued`, nothing resent.
 */
export const SEND_ATTEMPT_CEILING_MS = 20_000;

/**
 * The Drafts-row sentence for an attempt that ran out of time BEFORE anything was offered to a
 * server. A sibling of {@link SEND_FAILED_SENTENCE} and it makes the same promise — the message
 * did not go — because at this point in the sequence that is provable. It names the cause,
 * because "the server did not answer in time" is a fact the reader can act on (try again, or
 * check the mailbox) in a way that "this was not sent" alone is not.
 */
export const SEND_TIMEOUT_SENTENCE =
  "This was not sent — your mail server did not answer in time. Send it again.";

/**
 * The two sentences for a session that never offered the message (`SendNotSubmitted`): the step
 * is named because the reader can act on it, and neither says "check your Sent folder" — the
 * message provably did not leave.
 */
export const SEND_NOT_SECURED_SENTENCE =
  "This was not sent — the connection to your mail server could not be secured, so nothing left.";
export const SEND_LOGIN_REFUSED_SENTENCE =
  "This was not sent — your mail server refused the sign-in, so nothing left.";

/**
 * The outcome the route maps: `sent` → 200 (+ X-Sync-Seq); `unverified` → 200, ambiguous,
 * surfaced; `failed` → 409, a definitively-undelivered prior attempt under this key; `in_flight`
 * → 409, a concurrent attempt mid-flight; `queued` → 202 — THIS request reserved the send and
 * stopped waiting at `SEND_ATTEMPT_CEILING_MS`: `unverified`'s unknown fate, caught while the
 * attempt is alive. `in_flight` is told to a SECOND request about someone else's attempt;
 * `queued` to the OWNING request about its own — the one a first press can produce. NOTHING IS
 * EVER RESENT ON `queued`: the reservation stays `pending` with its key, exactly what
 * `resumeExisting` reads. One press stays one delivery.
 */
export interface SendResult {
  status: "sent" | "unverified" | "failed" | "in_flight" | "queued";
  providerMessageId: string | null;
  draftId: string;
  seq: number | null;
  /** At this committed account sequence the reservation's draft was still sent. A replay emits no change of its own. */
  sentDraftThrough?: number;
  /**
   * WHOSE SEND THIS ANSWER IS ABOUT, when it is not this request's — see {@link FirstSendFacts}.
   * Present only where a reservation this key already held answered, which is exactly the state
   * a client cannot otherwise see: the 200 for a replayed key is the same shape as a fresh
   * send's, so without this field a second press cannot tell that nothing new was sent.
   */
  firstSend?: FirstSendFacts;
  /**
   * Where this send's Sent copy stands: `filed`, `pending` (still being retried after the answer),
   * or `missing` (delivered, and no copy could be written). Present on a `sent` this request delivered.
   */
  sentCopy?: "filed" | "pending" | "missing";
  /** Why a `pending` or `missing` copy is not filed, when the mail server's answer said. */
  sentCopyReason?: SentCopyReason;
  /** A `pending` copy kept without its uploaded files: tried until then (ISO-8601, UTC), the uploads' expiry. */
  sentCopyUntil?: string;
}

/**
 * THE EARLIER SEND THIS ANSWER CAME FROM — two facts, one shape, both doors.
 *
 * A client can be answered from somebody else's press in two ways: the 409 that refuses a
 * duplicate, and the 200 that replays a settled key's own outcome. They say the same thing about
 * the same row, so they say it identically — one shape to admit, one to parse, one meaning to
 * attach to it. `at` is the DELIVERY's instant where there is one, because it is what a person
 * acts on when they go and look in Sent.
 */
export interface FirstSendFacts {
  status: string;
  /** ISO-8601, UTC. */
  at: string;
}

/** The one place the shape is built. */
export function firstSendFacts(status: string, at: Date): FirstSendFacts {
  return { status, at: at.toISOString() };
}

/** What a replay of a key a Cancel tombstoned is told (409 `send_withdrawn`). */
export const SEND_WITHDRAWN_SENTENCE = "This send was cancelled before it left; nothing was sent.";

/** What a press the leaving host held is told (`SendDeps.holdOffer`): 503, retryable. */
export const SEND_HELD_SENTENCE = "ohmail closed before this message was sent; it is sent when ohmail starts again";
/** …and a Send again, which the next start holds again (`earlier_unverified`) rather than sends. */
export const SEND_AGAIN_HELD_SENTENCE = "ohmail closed before this message was sent again; it stays held, and Send again sends it";

/**
 * WHAT THE SERVER SAYS ABOUT A CANCEL — `POST /sends/withdraw`. `withdrawn`: nothing under this key
 * left and nothing ever will, because a tombstone refuses every replay of it. `already_sent` and
 * `unverified`: the key's send is the server's, and its row answers. `in_flight`: an attempt may
 * be running and nothing is claimed. `failed`: nothing left, and the failure is final — one still
 * waiting for its replay (`retry_until` ahead) is withdrawn instead.
 */
export type SendWithdrawOutcome = "withdrawn" | "already_sent" | "unverified" | "in_flight" | "failed";

export interface SendWithdrawResult {
  outcome: SendWithdrawOutcome;
  /** The send this key already holds, as the replayed 200 names it — on `already_sent`/`unverified`. */
  firstSend?: FirstSendFacts;
}

/**
 * HOW a stale reservation was decided — the half of `ResolveStaleOutcome` the reconciling pass
 * counts and the client path discards. `accepted` uses a recorded SMTP reply. `mirror` — the account's own `messages` mirror holds the
 * minted id; no dial. `probe` — the Sent folder was searched over a live connection and answered.
 * `undialable` — no dial was possible or permitted and the caller asked for a decision anyway (a
 * `disabled` mailbox, credentials gone, a give-up). `elsewhere` — the compare-and-swap matched
 * nothing: another resolver already wrote a terminal state, and `status` is THEIRS, re-read.
 * `deferred` — nothing was written and nothing is claimed; try again next cycle. `not_offered` — the
 * attempt committed no offer before it died (mail 0162), so nothing reached SMTP: the row was forgotten.
 * `earlier_unverified` — a Send again that offered nothing: held `unverified` again, as its earlier attempt was.
 */
export type ResolveStaleBy =
  | "accepted" | "mirror" | "probe" | "undialable" | "elsewhere" | "deferred" | "not_offered" | "earlier_unverified";

/**
 * What became of one stale reservation. `status` is `pending` only alongside `by: "deferred"`,
 * which is the one outcome that wrote nothing. `forgotten` (with `by: "not_offered"`): the row and
 * its content claim are gone and the draft is a draft again, so the key's replay reserves afresh.
 */
export interface ResolveStaleOutcome {
  status: "sent" | "unverified" | "failed" | "pending" | "forgotten";
  providerMessageId: string | null;
  draftId: string;
  /** The `change_log` seq this call emitted, or `null` when it emitted none. */
  seq: number | null;
  by: ResolveStaleBy;
}

/** The offer states whose attempt provably delivered nothing (mail 0162; `uploading` never released its end). */
const SENT_NOTHING: ReadonlySet<string> = new Set(["unoffered", "uploading"]);

/** `resumeExisting`'s answer when the key's stale attempt offered nothing and was forgotten. */
const FORGOTTEN = Symbol("send-forgotten");

/**
 * The ceiling as a thing that can be raced — one timer per attempt, shared by both phases. ONE
 * clock for the whole attempt rather than one per phase, because the budget being spent is the
 * reader's patience and it does not reset when the dial finishes — a per-phase timer would let a
 * slow open and a slow submission add up to twice the ceiling, the unbounded sequence this exists
 * to end. `reached` NEVER rejects: it is a race arm, and an arm that can reject turns "we ran out
 * of time" into a throw the caller has to distinguish from a real fault.
 */
const CEILING_REACHED = Symbol("send-attempt-ceiling");

interface AttemptCeiling {
  readonly reached: Promise<typeof CEILING_REACHED>;
  /** Stop the timer. Idempotent, and REQUIRED — a live timer keeps a Node process awake. */
  cancel(): void;
}

function startAttemptCeiling(ms: number): AttemptCeiling {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reached = new Promise<typeof CEILING_REACHED>((resolve) => {
    timer = setTimeout(() => resolve(CEILING_REACHED), ms);
  });
  return {
    reached,
    cancel: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

/**
 * The Drafts-row sentence when the person's mail server could not be reached at the dial: refused,
 * unresolved, unreachable, hung up or silent before anything was offered. The same promise as
 * {@link SEND_FAILED_SENTENCE} — nothing left, and Send is the retry.
 */
export const SEND_UNREACHABLE_SENTENCE =
  "This was not sent — your mail server could not be reached. Send it again.";

/**
 * 424, NOT 5xx: the dependency that failed is the person's own mail server, the privacy route's
 * rule. As a 5xx every outage of somebody's mail server counted in the API's error-rate alerts
 * and logged as our fault. A fault of ours in the same window keeps its 500.
 */
export const SEND_UNREACHABLE_STATUS = 424;

/**
 * The dial failures that mean the mail server could not be reached: the socket and DNS errnos,
 * imapflow's own for a server that timed out, hung up or never greeted, the adapter's own "the
 * connection ended" (`EIMAPCLOSED`), and the OAuth client's "the token endpoint could not be asked".
 * An ALLOW-LIST — a code nobody classified is ours — and TLS and login refusals are not in it.
 */
const MAIL_SERVER_UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH",
  "ENETDOWN", "EADDRNOTAVAIL", "ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT",
  "CONNECT_TIMEOUT", "GREETING_TIMEOUT", "ETIMEOUT",
  "NoConnection", "EConnectionClosed", "ClosedAfterConnectText", "ClosedAfterConnectTLS",
  "EIMAPCLOSED", "OAUTH_TOKEN_ENDPOINT_UNAVAILABLE",
]);

/** Did this dial fail because the mail server could not be reached? By code, never by message. */
export function mailServerUnreachable(err: unknown): boolean {
  if (typeof err !== "object" || err === null || err instanceof ServiceError) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && MAIL_SERVER_UNREACHABLE_CODES.has(code);
}

/**
 * THE REFUSAL FOR AN UNREACHABLE MAIL SERVER, with the dial's own error as `cause` for the log.
 * Raised only at the exchanges with the person's mail server inside the pre-SMTP window
 * ({@link atMailServer}), so object storage and our own code never wear it, and the reconciler,
 * which dials without this door, still reads the raw error and defers.
 */
export class MailServerUnreachable extends ServiceError {
  readonly transient = true as const;
  constructor(cause: unknown) {
    super("send_unreachable", SEND_UNREACHABLE_STATUS, SEND_UNREACHABLE_SENTENCE, undefined, false);
    this.name = "MailServerUnreachable";
    (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The status of every refusal the person's mail server makes at a dial, for
 * {@link SEND_UNREACHABLE_STATUS}'s reason. The code carries which refusal it was, and `retryable`
 * whether the send under this key will be offered again (`SendService.endInWindow`).
 */
export const SEND_REFUSED_STATUS = SEND_UNREACHABLE_STATUS;

/** What the person's mail server did to a dial. `null` is anything else, which is ours. */
export type MailServerRefusalKind = "unreachable" | "busy" | "timeout" | "not_secured" | "login_refused";

/** The bounds of `imap-bounds.ts` that are a clock, not a count: the server was slow, not too big. */
const TIME_BOUNDS: ReadonlySet<string> = new Set(["read_deadline", "cycle_deadline"]);

/**
 * By structural evidence only, never a message: the connection ceiling's own refusal, the
 * unreachable allow-list, a TLS code, a read that ran out of its clock, a revoked OAuth grant, the
 * server's own "not now" (`UNAVAILABLE`, `LIMIT`, a throttle — no verdict on the password), then
 * imapflow's failed-LOGIN flag, then a command the server answered NO or BAD after the sign-in
 * (the adapter's `isRefusedCommand`), which it took and would not serve now.
 */
export function mailServerRefusalOf(err: unknown): MailServerRefusalKind | null {
  if (err instanceof TransientDialRefusal) return "busy";
  if (mailServerUnreachable(err)) return "unreachable";
  if (typeof err !== "object" || err === null || err instanceof ServiceError) return null;
  const e = err as {
    code?: unknown; authenticationFailed?: unknown; serverResponseCode?: unknown; responseStatus?: unknown; bound?: unknown;
  };
  const code = typeof e.code === "string" ? e.code : "";
  if (code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_") || CERT_CODES.has(code)) return "not_secured";
  if (code === "EIMAPBOUND") return typeof e.bound === "string" && TIME_BOUNDS.has(e.bound) ? "timeout" : null;
  if (code === "OAUTH_INVALID_GRANT") return "login_refused";
  const said = typeof e.serverResponseCode === "string" ? e.serverResponseCode : "";
  if (code === "ETHROTTLE" || (e.authenticationFailed === true && SERVER_UNAVAILABLE_RESPONSE_CODES.has(said))) return "busy";
  if (e.authenticationFailed === true) return "login_refused";
  if (e.responseStatus === "NO" || e.responseStatus === "BAD") return "busy";
  return null;
}

/**
 * WHY A DELIVERED SEND'S SENT COPY IS NOT IN SENT, as the person is told it: the server would not
 * keep a copy this large, the mailbox is full, the server refused it otherwise, or could not be
 * reached. `null` from {@link sentCopyRefusalOf} is a fault of ours.
 */
export type SentCopyReason = "too_big" | "full" | "refused" | "unreachable";

/** RFC 7889's `TOOBIG`, and imapflow's own `APPENDLIMIT` check before it sends. */
const COPY_TOO_BIG_CODES: ReadonlySet<string> = new Set(["TOOBIG", "APPENDLIMIT"]);
/** The server's "not now" after the sign-in (RFC 5530). */
const COPY_NOT_NOW_CODES: ReadonlySet<string> = new Set(["UNAVAILABLE", "INUSE"]);

/**
 * The reason a Sent copy's filing failed, by structure only, never the server's text. `LIMIT` is a
 * size limit on a letter with files (Dovecot's answer to an APPEND over its size), otherwise some
 * other limit. {@link mailServerRefusalOf} reads every answered NO as busy; this reads its code.
 */
export function sentCopyRefusalOf(err: unknown, carriesFiles: boolean): SentCopyReason | null {
  if (typeof err === "object" && err !== null && !(err instanceof ServiceError)) {
    const e = err as { serverResponseCode?: unknown; responseStatus?: unknown; authenticationFailed?: unknown };
    const said = typeof e.serverResponseCode === "string" ? e.serverResponseCode.toUpperCase() : "";
    if (COPY_TOO_BIG_CODES.has(said)) return "too_big";
    if ((e.responseStatus === "NO" || e.responseStatus === "BAD") && e.authenticationFailed !== true) {
      if (said === "LIMIT") return carriesFiles ? "too_big" : "refused";
      if (said === "OVERQUOTA") return "full";
      return COPY_NOT_NOW_CODES.has(said) ? "unreachable" : "refused";
    }
  }
  const kind = mailServerRefusalOf(err);
  if (kind === "unreachable" || kind === "timeout" || kind === "busy") return "unreachable";
  if (kind === "not_secured" || kind === "login_refused") return "refused";
  return (err as { code?: unknown } | null)?.code === "EIMAPBOUND" ? "unreachable" : null;
}

/**
 * The log fields of a failed Sent copy: its reason (`ours` for ours), the server's NO or BAD, its
 * response code only when it is a known token, and the copy's size. Never the server's words.
 */
function copyFailureFields(err: unknown, carriesFiles: boolean, bytes: number | null): Record<string, string | number> {
  const e = (typeof err === "object" && err !== null ? err : {}) as { responseStatus?: unknown; serverResponseCode?: unknown };
  const code = typeof e.serverResponseCode === "string" ? e.serverResponseCode.toUpperCase() : null;
  return {
    kind: sentCopyRefusalOf(err, carriesFiles) ?? "ours",
    ...(e.responseStatus === "NO" || e.responseStatus === "BAD" ? { state: e.responseStatus } : {}),
    ...(code !== null && (code === "APPENDLIMIT" || isSafeMailboxErrorDetail(code)) ? { detail: code } : {}),
    ...(bytes !== null ? { bytes } : {}),
  };
}

/** Where a delivered send's Sent copy stands, why it is not filed when the server said, and until when it is tried. */
export interface SentCopyAnswer { state: "filed" | "pending" | "missing"; reason?: SentCopyReason; until?: Date }

/** A connection the mail server would not secure, or a sign-in it refused: 424, never offered again. */
export class MailServerRefused extends ServiceError {
  readonly transient = false as const;
  constructor(kind: "not_secured" | "login_refused", cause: unknown) {
    const secure = kind === "not_secured";
    super(secure ? "send_not_secured" : "send_login_refused", SEND_REFUSED_STATUS,
      secure ? SEND_NOT_SECURED_SENTENCE : SEND_LOGIN_REFUSED_SENTENCE, undefined, false);
    this.name = "MailServerRefused";
    (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The Drafts-row sentence when the person's mail server took the dial and would not serve it now: a
 * sign-in answered "not now", a throttle, a command refused after the sign-in, a full connection
 * ceiling. Nothing left, and a moment later is the retry.
 */
export const SEND_BUSY_SENTENCE = "This was not sent — your mail server is busy right now. Send it again.";

/** A mail server that would not serve the dial now: 424 `send_busy`, and a wait may cure it. */
export class MailServerBusy extends ServiceError {
  readonly transient = true as const;
  constructor(cause: unknown) {
    super("send_busy", SEND_REFUSED_STATUS, SEND_BUSY_SENTENCE, undefined, false);
    this.name = "MailServerBusy";
    (this as { cause?: unknown }).cause = cause;
  }
}

/**
 * The attempt ran out of time before anything was offered: the window's ceiling, or a read that ran
 * out of its own clock. 424 when the clock ran out on the person's mail server, 504 while it may
 * have been our own storage; either way nothing left, and a later attempt may be faster.
 */
export class SendTimedOut extends ServiceError {
  readonly transient = true as const;
  constructor(status: number, cause?: unknown) {
    super("send_timeout", status, SEND_TIMEOUT_SENTENCE, undefined, false);
    this.name = "SendTimedOut";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** The connection ended before the whole message reached the server, so it cannot have gone. */
export const SEND_UPLOAD_DROPPED_SENTENCE =
  "This was not sent — the connection dropped before the whole message reached your mail server. Send it again.";
/** The server answered MAIL, RCPT or DATA with a permanent refusal: nothing was accepted. */
export const SEND_REFUSED_BY_SERVER_SENTENCE =
  "This was not sent — your mail server refused it. Check the addresses and attachments.";
export const SEND_MAILBOX_DISABLED_SENTENCE =
  "This mailbox is disconnected and cannot send. Reconnect it, or pick another sender.";

/** An upload that ended before its end-of-data mark: 424 `send_upload_dropped`, final for its key. */
export class SendUploadDropped extends ServiceError {
  readonly transient = false as const;
  constructor(cause?: unknown) {
    super("send_upload_dropped", SEND_REFUSED_STATUS, SEND_UPLOAD_DROPPED_SENTENCE, undefined, false);
    this.name = "SendUploadDropped";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** What a permanent refusal was about, when the server's codes say so. */
export type SendRefusedFor = "recipient" | "sender" | "size" | "limit";

/**
 * What the server refused, by the command it answered, its code and its enhanced code (RFC 3463); never by its
 * words. `undefined` when they do not say: a policy refusal at RCPT can be about the sender as well.
 */
export function sendRefusedForOf(refused: unknown): SendRefusedFor | undefined {
  const err = (refused ?? {}) as { responseCode?: unknown; command?: unknown; cause?: unknown };
  const line = (err.cause as { response?: unknown } | undefined)?.response;
  const enhanced = typeof line === "string" ? /^\d{3}[ -](5\.\d{1,3}\.\d{1,3})\b/.exec(line)?.[1] : undefined;
  if (enhanced === "5.4.5") return "limit";
  if (enhanced === "5.3.4" || (err.responseCode === 552 && err.command !== "RCPT TO" && (enhanced === undefined || enhanced === "5.2.3"))) {
    return "size";
  }
  if (err.command === "MAIL FROM" && (err.responseCode === 553 || enhanced === "5.1.7" || enhanced === "5.1.8")) return "sender";
  if (err.command === "RCPT TO" && (enhanced === undefined ? err.responseCode === 550 : /^5\.1\.[1-6]$/.test(enhanced))) {
    return "recipient";
  }
  return undefined;
}

/** A 5xx to MAIL, RCPT or DATA: 424 `send_refused_by_server`, final for its key, with what it was about when known. */
export class SendRefusedByServer extends ServiceError {
  readonly transient = false as const;
  constructor(cause?: unknown) {
    const refusedFor = sendRefusedForOf(cause);
    super("send_refused_by_server", SEND_REFUSED_STATUS, SEND_REFUSED_BY_SERVER_SENTENCE,
      refusedFor === undefined ? undefined : { refusedFor }, false);
    this.name = "SendRefusedByServer";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** Send again on a draft with no held send: nothing to send again. */
export const SEND_AGAIN_NOT_HELD_SENTENCE = "Nothing was sent. This message isn't waiting to be sent again.";
/** Send again whose words or files are not the held message's: refused, never sent without them. */
export const SEND_AGAIN_CHANGED_SENTENCE =
  "Nothing was sent. This can't be matched to the message that was held — its words or files may differ — so it wasn't sent again.";
/** Send again whose Sent check could not run: nothing goes on a guess. */
export const SEND_AGAIN_UNCHECKED_SENTENCE =
  "Nothing was sent. Your Sent folder couldn't be checked, so the message wasn't sent again. Try again in a moment.";
/** Send again while an attempt of the message is running. */
export const SEND_AGAIN_IN_FLIGHT_SENTENCE = "This message is being sent right now. Nothing was sent again.";

function sendAgainNotHeld(): ServiceError {
  return new ServiceError("send_again_not_held", 409, SEND_AGAIN_NOT_HELD_SENTENCE, undefined, false);
}
function sendAgainChanged(): ServiceError {
  return new ServiceError("send_again_changed", 409, SEND_AGAIN_CHANGED_SENTENCE, undefined, false);
}
function sendAgainInFlight(): ServiceError {
  return new ServiceError("send_again_in_flight", 409, SEND_AGAIN_IN_FLIGHT_SENTENCE, undefined, false);
}
/** The Sent check before a resend failed or ran out of time: 424, final; the message stays held. */
export class SendAgainUnchecked extends ServiceError {
  constructor(cause?: unknown) {
    super("send_again_unchecked", SEND_REFUSED_STATUS, SEND_AGAIN_UNCHECKED_SENTENCE, undefined, false);
    this.name = "SendAgainUnchecked";
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

/** Inside `reserve`: the held attempt moved under the press; the press looks again. */
class HeldMoved extends Error {
  override readonly name = "HeldMoved";
}

/**
 * Mark of a reservation that sends a held message again (`retry_refusal`): an earlier attempt of
 * its Message-ID may have gone, so it never ends `failed` and is never forgotten.
 */
const EARLIER_UNVERIFIED = "send_unverified";

/** The final refusals a replay of the key is told by name; their code is kept on the row. */
const NAMED_FINAL_CODES: ReadonlySet<string> = new Set(["send_upload_dropped", "send_refused_by_server"]);

/** The named final refusal a `failed` row was closed with, or `null`. */
function finalRefusal(row: typeof outboundSends.$inferSelect): ServiceError | null {
  if (row.retryUntil !== null) return null;
  return row.retryRefusal === "send_upload_dropped" ? new SendUploadDropped()
    : row.retryRefusal === "send_refused_by_server" ? new SendRefusedByServer()
      : null;
}

/** The typed refusal for a dial error the person's mail server caused, or the error unchanged. */
function asMailServerRefusal(err: unknown): unknown {
  const kind = mailServerRefusalOf(err);
  if (kind === "unreachable") return new MailServerUnreachable(err);
  if (kind === "busy") return new MailServerBusy(err);
  if (kind === "timeout") return new SendTimedOut(SEND_UNREACHABLE_STATUS, err);
  return kind === null ? err : new MailServerRefused(kind, err);
}

/**
 * THE WAIT OUR OWN PER-MAILBOX IMAP CAP NAMED, when it refused a read in the window: `mailbox_busy`,
 * raised retryable at its source (`attachments-adapter.ts`: after its two-second slot wait, or at
 * once from the shared counter) with its `retryAfter`. Nothing was offered and a slot frees within
 * seconds, so it passes as the server's busy does, offered again no sooner than it asked. By code and
 * the source's own flag, never by text; `null` for every other refusal.
 */
function capWait(refusal: ServiceError): number | null {
  if (refusal.code !== "mailbox_busy" || refusal.retryable !== true) return null;
  const named = (refusal.details as { retryAfter?: unknown } | undefined)?.retryAfter;
  return typeof named === "number" ? Math.ceil(named) : 0;
}

/**
 * The refusal the pre-SMTP window answers with: a typed refusal as it stands, anything else as our
 * own fault — 500 with the standing sentence and the error as its cause, still counted as ours.
 */
function windowRefusal(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  const ours = new ServiceError("internal", 500, SEND_FAILED_SENTENCE, undefined, false);
  (ours as { cause?: unknown }).cause = err;
  return ours;
}

/**
 * What a submission that never offered the message says, by its step: a socket that never connected
 * is unreachable; a session never secured is refused; at AUTH the server's own class decides (RFC
 * 4954 §6: a 4xx is "not now", a 5xx or no code refused the sign-in); a token that could not be
 * fetched is read as the OAuth client's error is read at the dial.
 */
function notSubmittedRefusal(err: SendNotSubmitted): ServiceError {
  if (err.step === "data") {
    // RFC 5321 §4.2.1: a 4xx is "not now", a 5xx is a refusal; no reply at all is a dropped upload.
    const r = err.responseCode;
    if (typeof r === "number" && r >= 500 && r < 600) return new SendRefusedByServer(err);
    if (typeof r === "number" && r >= 400 && r < 500) return new MailServerBusy(err);
    return new SendUploadDropped(err);
  }
  if (err.step === "connect") return new MailServerUnreachable(err);
  if (err.step === "secure") return new MailServerRefused("not_secured", err);
  if (err.step === "token") {
    const typed = asMailServerRefusal(err.cause);
    return typed instanceof ServiceError ? typed : windowRefusal(err);
  }
  const c = err.responseCode;
  return typeof c === "number" && c >= 400 && c < 500 ? new MailServerBusy(err) : new MailServerRefused("login_refused", err);
}

/**
 * THE REFUSAL AS THE WINDOW ANSWERS IT: a copy, class, fields and `notOurFault` kept, with its retry
 * stated — `retryable` exactly, and the wait in `details.retryAfter` (seconds) when it is offered
 * again, which the envelope sends as `Retry-After`; a final answer names no wait, whatever wait its
 * source named (the cap's, once `retryable: false` beside `Retry-After: 2`). A copy, because a
 * factory may hold the refusal it threw.
 */
function stated(refusal: ServiceError, retryable: boolean, retryAfter: number | null): ServiceError {
  const copy = Object.create(Object.getPrototypeOf(refusal) as object, Object.getOwnPropertyDescriptors(refusal)) as ServiceError;
  const fields = copy as { retryable?: boolean; details?: unknown };
  fields.retryable = retryable;
  const { retryAfter: named, ...own } = ((typeof refusal.details === "object" ? refusal.details : null) ?? {}) as { retryAfter?: unknown };
  if (retryAfter !== null) fields.details = { ...own, retryAfter };
  else if (named !== undefined) fields.details = Object.keys(own).length > 0 ? own : undefined;
  return copy;
}

/**
 * THE REFUSAL A REPLAY AFTER ITS WINDOW IS TOLD: the passing refusal its row was offered again
 * after, not retryable. Restated at the dial's 424, since the replay is no new fault of ours, and our
 * own full cap at its 429 under the standing sentence (the message never reached the server); `null`
 * for a row never offered again or still inside its window (`rearm` answers that one).
 */
function lapsedRefusal(row: typeof outboundSends.$inferSelect, now: Date): ServiceError | null {
  if (row.retryUntil === null || row.retryUntil.getTime() > now.getTime()) return null;
  const code = row.retryRefusal;
  return code === "send_unreachable" ? new MailServerUnreachable(undefined)
    : code === "send_busy" ? new MailServerBusy(undefined)
      : code === "send_timeout" ? new SendTimedOut(SEND_UNREACHABLE_STATUS)
        : code === "mailbox_busy" ? new ServiceError(code, 429, SEND_FAILED_SENTENCE, undefined, false)
          : null;
}

/** One exchange with the person's own mail server; a refusal it made becomes the typed refusal. */
async function atMailServer<T>(exchange: () => Promise<T>): Promise<T> {
  try {
    return await exchange();
  } catch (err) {
    throw asMailServerRefusal(err);
  }
}

/** The envelope does not log a 4xx, so a refusal's own class and code are said once, here. */
function logMailServerRefusal(deps: SendDeps, ctx: ServiceContext, draftId: string, err: unknown): void {
  if (err instanceof MailServerUnreachable) {
    (deps.log ?? defaultLog).warn("send_mail_server_unreachable", { draftId, accountId: ctx.accountId, err });
  } else if (err instanceof MailServerRefused) {
    (deps.log ?? defaultLog).warn("send_mail_server_refused", { draftId, accountId: ctx.accountId, err });
  } else if (err instanceof MailServerBusy) {
    (deps.log ?? defaultLog).warn("send_mail_server_busy", { draftId, accountId: ctx.accountId, err });
  }
}

/**
 * Race a phase against the attempt ceiling. The losing promise is NOT cancelled and must not be —
 * there is no way to un-send an envelope. On a host whose process outlives the response (the
 * desktop's local engine) the abandoned submission runs to its own finalizer: the row flips to
 * `sent` on its own and the client learns it from `/sync` — exactly the recovery this design
 * wants. On a serverless host the invocation ends and the reservation is resolved by the same
 * verify-by-Sent recovery a crashed attempt uses. Neither host resends. The caller owns what
 * happens to an abandoned promise — see the two call sites in `send`: one closes a leaked socket,
 * the other lets the submission finish.
 */
/** The waits between a settle's tries: {@link runAgain}'s own. */
export const SEND_SETTLE_WAITS_MS: readonly number[] = RUN_AGAIN_WAITS_MS;

async function raceCeiling<T>(work: Promise<T>, ceiling: AttemptCeiling): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  const outcome = await Promise.race([
    work.then((value) => ({ timedOut: false as const, value })),
    ceiling.reached.then(() => ({ timedOut: true as const })),
  ]);
  return outcome;
}

/**
 * The per-phase millisecond costs of ONE attempt, logged once when it settles.
 *
 * It exists because "sending is slow" was, for the whole life of this path, a claim nobody could
 * decompose: the request awaits a reservation transaction, an object-storage read, a cold IMAP
 * dial, a full SMTP session, an IMAP APPEND and three more transactions, and the answer to WHICH
 * of them costs the seconds is different per provider — measured, the dial dominates on one
 * provider and is a rounding error on another. A log line that names the phases turns the next
 * report of a slow send into a reading rather than an investigation.
 */
interface SendPhaseTimings {
  reserveMs: number;
  /** Staged-attachment fetch + a forward's IMAP part streaming. 0 when the send carries neither. */
  assembleMs: number;
  /** `openSendAdapter` — credential decrypt, DNS, TCP, TLS, LOGIN, LIST. */
  openMs: number;
  /** `adapter.send` — the SMTP session plus the Sent-folder APPEND. */
  submitMs: number;
  finalizeMs: number;
  /** The sent-copy projection. 0 when the adapter reported no append. */
  projectMs: number;
  totalMs: number;
}

/** What the RESERVE tx resolves to: a fresh reservation, or an already-existing row to branch on. */
type Reservation =
  | {
      kind: "new"; sendId: string; mintedMessageId: string; mailboxId: string;
      msg: OutboundMessage; seq: number;
      /** A forward's original parts (and, for a husked body, its words) — read outside the tx. */
      forward?: ForwardSource;
      forwardSources?: DraftForwardSource[];
      /** This key's attempt: 1 for a fresh reservation, more for a re-armed one. */
      attempt: number;
      /** When the key was first reserved: the re-arm window's clock. */
      reservedAt: Date;
      /** The send holds the account's content claim (it carries no staged files): only then may it re-arm. */
      claimed: boolean;
      /** A Send again of the held attempt reserved at `heldAt`: Sent is checked first, and it never fails. */
      again?: { heldAt: Date };
      /** The uploads this letter carries, in the order they go on it, and the earliest one's expiry. */
      staged?: { ids: readonly string[]; until: Date };
      /** The draft's own files on the server, compared with the press under the draft's lock. */
      draftFiles: readonly HeldDraftFile[];
    }
  | { kind: "existing"; row: typeof outboundSends.$inferSelect; mailboxId: string };

/** The held attempt a Send again resends: its row, kept for its Message-ID and its claim. */
type HeldAttempt = typeof outboundSends.$inferSelect;

/**
 * SendService (POST /drafts/:id/send) — the gated idempotent send; the route 400s without
 * `Idempotency-Key`. The invariant is NO double-send, even across a crash between the SMTP call
 * and its finalize: 1. RESERVE (short tx, NO network) — `(accountId, idempotencyKey)` via INSERT
 * … ON CONFLICT DO NOTHING, Message-ID minted UP FRONT, draft marked `sending`; a conflict
 * branches on the stored status, and re-arms a `failed` row its window recorded re-armable. 2.
 * SMTP OUTSIDE the tx. 3. FINALIZE (short tx) — `sent` + providerMessageId. 4. RECOVERY
 * (verify-by-Sent) — a same-key request finding a STALE `pending` row searches Sent for the minted
 * id: FOUND ⇒ `sent`, NOT FOUND ⇒ `unverified`; NEVER resend on ambiguity. Every transition emits a
 * `draft` change; a cross-account draft id is a 404.
 */
/** The request's copy ran into its deadline (`OwedCopyPolicy.endsWithAnswer`). */
class CopyCut extends Error {
  constructor() { super("the Sent copy reached the request's deadline; the late pass files it"); this.name = "CopyCut"; }
}

/** `work`, unless the clock reaches `at` or `stop` fires first; a late result goes to `late` (a dial to close). */
function beforeCut<T>(work: Promise<T>, at: number, stop: AbortSignal, late?: (v: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let cut = false;
    const settle = (): void => { clearTimeout(timer); stop.removeEventListener("abort", end); };
    const end = (): void => {
      if (cut) return;
      cut = true;
      settle();
      reject(new CopyCut());
    };
    const timer = setTimeout(end, Math.max(0, at - Date.now()));
    if (stop.aborted) end();
    else stop.addEventListener("abort", end);
    work.then(
      (v) => { if (cut) late?.(v); else { settle(); resolve(v); } },
      (err: unknown) => { if (!cut) { settle(); reject(err); } },
    );
  });
}

/** Tear a connection down without waiting for the command it is running. Never throws. */
function abandonCopyConnection(a: SendAdapter): void {
  try {
    if (a.forceClose) a.forceClose();
    else void a.close().catch(() => { /* going away regardless */ });
  } catch { /* going away regardless */ }
}

/** The late pass's connection: it files a copy and never submits (`send` throws, naming the rule). */
export function fileOnly(real: SendAdapter): SendAdapter {
  return {
    send: () => {
      throw new Error("owed Sent copies: this pass may never submit — the message was delivered; only its copy is filed");
    },
    messageInSent: (messageId: string) => real.messageInSent(messageId),
    ...(real.fileSentCopy ? { fileSentCopy: (raw: Buffer, id: string, o?: { look?: boolean }) => real.fileSentCopy!(raw, id, o) } : {}),
    close: () => real.close(),
    ...(real.forceClose ? { forceClose: () => real.forceClose!() } : {}),
  };
}

/**
 * THE SEND PATH'S LOCK ORDER. Every transaction that takes more than one of these takes them in
 * this order, first take of each:
 *
 *   1. the account row, FOR SHARE (the erasure fence: `withAccountTx`, `readAccountErasedAt`);
 *   2. a mailbox row that is WAITED for (the fence's mailbox arm, a lifecycle writer's FOR UPDATE);
 *   3. the draft row;
 *   4. the draft's `outbound_sends` rows;
 *   5. `outbound_send_fingerprints`;
 *   6. `contacts`, by address;
 *   7. the mailbox doorbell, `SKIP LOCKED`: it never waits, so it may come this late;
 *   8. the change-log counter (`recordChange`), last.
 *
 * THE DRAFT ROW BEFORE ITS RESERVATIONS: the draft is what a press, its same-key replay, a Send
 * again, the person's answer for a held send, a discard and a schedule each take first, every one
 * for a measured reason. The settles wrote the reservation row and then the draft, and met all of
 * them crosswise; Postgres kills one side of such a pair (40P01), and when it killed the settle
 * that follows a server's 250, a delivered letter stayed `pending` and its Sent copy was never
 * filed (`send-ceiling-race.pg.test.ts`). So every settle opens with {@link settleLocks} and holds
 * nothing of the reservation while it waits for the draft, and is run again when Postgres kills it
 * all the same ({@link settling}). A new transaction on these rows takes them in this order, or it
 * is the next cycle; `send-settle-lock-order.pg.test.ts` holds the settles to it.
 */

/**
 * A SETTLE'S FIRST TWO LOCKS: the account row FOR SHARE, then the draft row FOR NO KEY UPDATE, the
 * lock the settle's own draft UPDATE takes, taken before anything of the reservation. NO KEY UPDATE
 * waits behind a press or a replay (`reserve`, FOR UPDATE) and passes a cancel (`withdraw`, KEY
 * SHARE). The account row comes first because an account's erasure deletes reservations before
 * drafts: fenced, a settle waits on the erasure's first statement holding nothing. Answers the
 * erasure stamp, read and never thrown on (a letter already delivered is still settled, and an
 * erased account has no rows left to write), and the draft's appointment (`undefined`: no draft).
 */
async function settleLocks(
  tx: LedgerTx, ctx: ServiceContext, draftId: string,
) {
  const erasedAt = await readAccountErasedAt(tx, dialect(ctx.db), ctx.accountId);
  const [d] = await dialect(ctx.db).forUpdate(tx.select({ sendAt: drafts.sendAt, status: drafts.status, bcc: drafts.bcc }).from(drafts)
    .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1), { mode: "no key update" });
  return { erasedAt, sendAt: d?.sendAt, status: d?.status, bcc: (d?.bcc as unknown[] | undefined) ?? [] };
}

/**
 * RUN A SETTLE'S TRANSACTION, AND AGAIN WHEN POSTGRES ASKS FOR IT: a deadlock's victim (40P01) or
 * a serialization failure (40001) rolled the whole try back, so nothing of it was written, and the
 * next try decides again from the rows as they then stand (every settle is a compare-and-swap).
 * {@link SEND_SETTLE_WAITS_MS} bounds it; any other error, and the last try's, is thrown as it is.
 */
function settling<T>(ctx: ServiceContext, sendId: string, attempt: () => Promise<T>): Promise<T> {
  return runAgain(defaultLog, "send_settle_retried", { sendId, accountId: ctx.accountId }, attempt);
}

export class SendService {
  /**
   * The reservations whose submission is still running in this process (every host holds one
   * `sendService`). A slow upload can outlive {@link SEND_STALE_AFTER_MS}; no resolver here probes or
   * settles its row meanwhile.
   */
  private readonly liveAttempts = new Set<string>();
  /** The sends whose Sent copy is being filed in this process; the late pass leaves them alone. */
  private readonly filingCopies = new Set<string>();
  /** Whether this process is filing the send's Sent copy right now: a late pass leaves it alone. */
  filingCopy(sendId: string): boolean {
    return this.filingCopies.has(sendId);
  }
  /** Per mailbox, the owed copies this process has recorded ({@link owedCopiesRecorded}). */
  private readonly owedRecorded = new Map<string, number>();

  /**
   * WHAT HAPPENED UNDER THIS KEY — a READ a staged retry makes BEFORE it re-uploads anything, so
   * a storage refusal cannot throw away the only handle on a message that may already have gone.
   * Scoped to the draft as well as the account: the question is about the message in front of
   * the client, and a key whose reservation names another draft — or none, after a discard —
   * answers `null`, on which the client stages exactly as it always did.
   */
  async attemptUnderKey(
    ctx: ServiceContext, draftId: string, idempotencyKey: string,
  ): Promise<FirstSendFacts | null> {
    const [row] = await asTx(ctx).select().from(outboundSends)
      .where(and(
        eq(outboundSends.accountId, ctx.accountId),
        eq(outboundSends.idempotencyKey, idempotencyKey),
      ))
      .limit(1);
    if (!row || row.draftId !== draftId) return null;
    return firstSendFacts(row.status, row.sentAt ?? row.createdAt);
  }

  /**
   * CANCEL, DECIDED WHERE THE DELIVERY LIVES. A key nobody reserved gets a `withdrawn` tombstone,
   * so every later replay of it, from any window or store, is refused (`resumeExisting`); a key
   * already reserved answers what its row says. One transaction, then at most the stale arm's
   * verify-by-Sent through `resolveStale`. Never SMTP and never a resend; no content claim (the
   * same words under a new key must still send), no draft write, no `change_log` row.
   */
  async withdraw(
    ctx: ServiceContext, idempotencyKey: string, draftId: string | null,
    deps: Pick<SendDeps, "openSendAdapter" | "log">,
  ): Promise<SendWithdrawResult> {
    let once = await this.withdrawOnce(ctx, idempotencyKey, draftId, deps);
    // The key's stale attempt offered nothing and was forgotten: the key is free, so the second pass
    // writes the tombstone every later replay is refused by.
    if (once === FORGOTTEN) once = await this.withdrawOnce(ctx, idempotencyKey, draftId, deps);
    const answer: SendWithdrawResult = once === FORGOTTEN ? { outcome: "in_flight" } : once;
    // One line per answer, content-free: the outcome is what a person was told.
    (deps.log ?? defaultLog).info("send_withdraw", { accountId: ctx.accountId, outcome: answer.outcome });
    return answer;
  }

  private async withdrawOnce(
    ctx: ServiceContext, idempotencyKey: string, draftId: string | null,
    deps: Pick<SendDeps, "openSendAdapter">,
  ): Promise<SendWithdrawResult | typeof FORGOTTEN> {
    type Decided = { result: SendWithdrawResult } | { stale: typeof outboundSends.$inferSelect; mailboxId: string };
    const decided = await withAccountTx(ctx, async (tx): Promise<Decided> => {
      // The draft is recorded only when this account holds it: the composite FK refuses anything else.
      // KEY SHARE, FIRST: the reservation takes this row `FOR UPDATE` before it inserts the key, and
      // the tombstone's FK check takes this lock after; read later, the two deadlocked (measured, the
      // race arm). Key share still admits the settle's draft lock.
      let ownDraft: string | null = null;
      if (draftId !== null) {
        const [d] = await dialect(ctx.db).forUpdate(tx.select({ id: drafts.id }).from(drafts)
          .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1), { mode: "key share" });
        ownDraft = d?.id ?? null;
      }
      const now = ctx.now();
      const inserted = await tx.insert(outboundSends).values({
        accountId: ctx.accountId, idempotencyKey, draftId: ownDraft,
        // NOT NULL on the column; a tombstone's id is never dialled and names no message.
        mintedMessageId: mintMessageId(),
        status: "withdrawn", resolvedBy: "person", resolvedAt: now, createdAt: now,
      })
        .onConflictDoNothing({ target: [outboundSends.accountId, outboundSends.idempotencyKey] })
        .returning({ id: outboundSends.id });
      if (inserted.length > 0) return { result: { outcome: "withdrawn" } };
      const [row] = await dialect(ctx.db).forUpdate(tx.select().from(outboundSends)
        .where(and(eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.idempotencyKey, idempotencyKey)))
        .limit(1));
      if (!row) throw new ServiceError("internal", 500, "reservation vanished");
      if (row.status === "withdrawn") return { result: { outcome: "withdrawn" } };
      if (row.status === "failed") {
        // A FAILURE WAITING FOR ITS REPLAY IS CANCELLED HERE: the row becomes the tombstone that
        // replay is refused by, and its content claim goes, so the same words may be sent again.
        if (row.retryUntil !== null && row.retryUntil.getTime() > now.getTime()) {
          const won = await tx.update(outboundSends)
            .set({ status: "withdrawn", resolvedBy: "person", resolvedAt: now, retryUntil: null, retryRefusal: null })
            .where(and(eq(outboundSends.id, row.id), eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.status, "failed")))
            .returning({ id: outboundSends.id });
          if (won.length > 0) {
            await tx.delete(outboundSendFingerprints)
              .where(and(eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.sendId, row.id)));
            return { result: { outcome: "withdrawn" } };
          }
        }
        return { result: { outcome: "failed" } };
      }
      if (row.status === "sent") {
        return { result: { outcome: "already_sent", firstSend: firstSendFacts("sent", row.sentAt ?? row.createdAt) } };
      }
      if (row.status === "unverified") {
        return { result: { outcome: "unverified", firstSend: firstSendFacts("unverified", row.createdAt) } };
      }
      // `pending`, or a word this build does not know: a live attempt may own it, so nothing is claimed.
      const young = now.getTime() - row.createdAt.getTime() < SEND_STALE_AFTER_MS;
      if (row.status !== "pending" || young || row.draftId === null) return { result: { outcome: "in_flight" } };
      const [d] = await tx.select({ mailboxId: drafts.mailboxId }).from(drafts)
        .where(and(eq(drafts.id, row.draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
      return d ? { stale: row, mailboxId: d.mailboxId } : { result: { outcome: "in_flight" } };
    });
    if ("result" in decided) return decided.result;
    // STALE: the single writer settles it by its own evidence, as a same-key replay would.
    let out: ResolveStaleOutcome;
    try {
      out = await this.resolveStale(ctx, decided.stale, decided.mailboxId, deps.openSendAdapter);
    } catch (err) {
      // A dial the mail server refused or deferred says nothing about the message: ask again later.
      if (err instanceof TransientDialRefusal || mailServerRefusalOf(err) !== null) return { outcome: "in_flight" };
      throw err;
    }
    if (out.status === "sent") {
      const [now] = await asTx(ctx).select({ sentAt: outboundSends.sentAt }).from(outboundSends)
        .where(and(eq(outboundSends.id, decided.stale.id), eq(outboundSends.accountId, ctx.accountId))).limit(1);
      return { outcome: "already_sent", firstSend: firstSendFacts("sent", now?.sentAt ?? ctx.now()) };
    }
    if (out.status === "unverified") {
      return { outcome: "unverified", firstSend: firstSendFacts("unverified", decided.stale.createdAt) };
    }
    if (out.status === "forgotten") return FORGOTTEN;
    return { outcome: out.status === "failed" ? "failed" : "in_flight" };
  }

  async send(
    ctx: ServiceContext,
    draftId: string,
    idempotencyKey: string,
    deps: SendDeps,
    input: SendInput = {},
  ): Promise<SendResult> {
    const started = Date.now();
    const phases: SendPhaseTimings = {
      reserveMs: 0, assembleMs: 0, openMs: 0, submitMs: 0, finalizeMs: 0, projectMs: 0, totalMs: 0,
    };

    // ── 1. RESERVE (short tx, NO network) ────────────────────────────────────
    let reservation: Reservation;
    if (input.again === true) {
      const prepared = await this.prepareAgain(ctx, draftId, idempotencyKey, deps, input);
      if (prepared.kind === "answered") return prepared.result;
      reservation = prepared;
    } else {
      reservation = await this.reserve(ctx, draftId, idempotencyKey, deps, input);
    }
    phases.reserveMs = Date.now() - started;

    // A same-key request that hit the UNIQUE reservation: branch on stored status.
    //
    // NOT under the ceiling. This arm is a read of a settled row plus, for a provably-stale one,
    // a verify-by-Sent probe; there is no envelope in it and nothing for a ceiling to protect
    // against beyond the socket deadlines the probe already carries. Putting it under one would
    // also mean a timed-out RECOVERY answered `queued`, which is a claim about a submission this
    // request never made.
    if (reservation.kind === "existing") {
      const resumed = await this.resumeExisting(ctx, reservation.row, reservation.mailboxId, deps);
      if (resumed !== FORGOTTEN) return resumed;
      if (input.again === true) return { status: "in_flight", providerMessageId: null, draftId, seq: null };
      // The key's earlier attempt offered nothing and was forgotten: this press reserves afresh,
      // once (new clock, new Message-ID, fresh claim). A second hit answers as a live attempt.
      reservation = await this.reserve(ctx, draftId, idempotencyKey, deps, input);
      phases.reserveMs = Date.now() - started;
      if (reservation.kind === "existing") {
        const again = await this.resumeExisting(ctx, reservation.row, reservation.mailboxId, deps);
        return again === FORGOTTEN
          ? { status: "in_flight", providerMessageId: null, draftId, seq: null }
          : again;
      }
    }

    // ── 2. SMTP OUTSIDE the tx. Always close() in finally. ───────────────
    const { sendId, mintedMessageId, mailboxId, msg } = reservation;

    // THE PRE-SMTP WINDOW: EVERY FAILURE IN HERE IS A DEFINITE NON-DELIVERY, AND IS RECORDED AS
    // ONE. The reservation has COMMITTED and the draft says `sending`; no socket exists and no
    // envelope has been offered. A throw here used to leave the reservation `pending` — read as
    // AMBIGUOUS: `in_flight` for ten minutes, then verify-by-Sent finalizes `unverified`, "check
    // your Sent folder" for mail that never left. Closed as a WINDOW because every step in it has
    // the identical property: `endInWindow` records the definite outcome, the draft returns to
    // `draft`, and the answer says whether the replay will be offered again. OPENING THE TRANSPORT
    // IS INSIDE IT — credential decrypt, dial and login all precede any envelope. `adapter.send`
    // stays OUTSIDE: its failure is genuinely ambiguous. The ceiling splits on this same boundary:
    // a timeout in here is `failed`; below, `queued`.
    const ceiling = startAttemptCeiling(deps.attemptCeilingMs ?? SEND_ATTEMPT_CEILING_MS);
    try {
      let adapter: Awaited<ReturnType<OpenSendAdapter>>;
      const tWindow = Date.now();
      // The two phases are timed SEPARATELY, not sliced out of one running total, because the
      // whole value of the line is telling them apart: assembly is object storage and IMAP part
      // streaming and is zero on an ordinary send, the dial is the phase that dominates on some
      // providers. A single `Date.now() - tWindow` read after both would report the dial as
      // assembly + dial, which is exactly the kind of number that sends the next reader looking
      // in the wrong place.
      let tDial = tWindow;
      // Set once assembly is done: a ceiling reached while dialling ran out on the mail server's clock.
      let dialling = false;
      // ONE promise for the whole window, so the ceiling races the window and not one call in it.
      const opening = (async () => {
        await this.assemble(ctx, reservation, deps, input);
        tDial = Date.now();
        phases.assembleMs = tDial - tWindow;
        dialling = true;
        return atMailServer(() => deps.openSendAdapter(mailboxId));
      })();
      let opened: { timedOut: true } | { timedOut: false; value: Awaited<ReturnType<OpenSendAdapter>> };
      try {
        opened = await raceCeiling(opening, ceiling);
      } catch (err) {
        throw await this.endInWindow(ctx, deps, reservation, draftId, err, phases, started);
      }
      // `tDial` is still `tWindow` when the ceiling fired inside ASSEMBLY, so a breach there is
      // reported as the whole window spent in `openMs` with `assembleMs` at zero. That is the
      // honest reading of a window that never reached its second half — the alternative would be
      // a zero for a phase that was running when the clock ran out.
      phases.openMs = Date.now() - tDial;
      if (opened.timedOut) {
        // NOTHING WAS OFFERED, so this is the window's own outcome and is recorded as one.
        //
        // The abandoned `opening` is not cancelled — nothing can cancel a dial in flight — so it
        // is followed to close whatever socket it eventually produces. A LOGIN that lands after
        // this answer would otherwise leave an authenticated connection open with no handle to it,
        // which on a long-lived host accumulates one per timed-out send. Its own rejection is
        // swallowed: the send is already finalized and the error has nowhere truthful to go.
        void opening.then(
          (a) => a.close().catch(() => { /* the connection is already broken */ }),
          () => { /* the dial that timed out also failed; nothing was opened */ },
        );
        // Retryable only where the window recorded it re-armable (`endInWindow`): the replay under
        // this key is then a second attempt of the same row. Otherwise the timeout is final, its
        // sentence renders, and Send is the retry. During the dial the clock ran out on the person's
        // mail server (424); during assembly it may have been our own storage, so that half is 504.
        const timedOut = new SendTimedOut(dialling ? SEND_UNREACHABLE_STATUS : 504);
        throw await this.endInWindow(ctx, deps, reservation, draftId, timedOut, phases, started);
      }
      adapter = opened.value;

      // SEND AGAIN LOOKS IN SENT FIRST, on this dial and this clock: a hit is the earlier attempt
      // delivered, and nothing is submitted. A look that cannot answer sends nothing.
      if (reservation.again !== undefined) {
        const probing = adapter.messageInSent(mintedMessageId);
        let looked: { timedOut: true } | { timedOut: false; value: boolean };
        try {
          looked = await raceCeiling(probing, ceiling);
        } catch (err) {
          await adapter.close().catch(() => { /* the connection is already broken */ });
          const typed = asMailServerRefusal(err);
          throw await this.endInWindow(ctx, deps, reservation, draftId,
            typed instanceof ServiceError ? typed : new SendAgainUnchecked(err), phases, started);
        }
        if (looked.timedOut) {
          const leased = adapter;
          void probing.then(() => leased.close(), () => leased.close()).catch(() => { /* already broken */ });
          throw await this.endInWindow(ctx, deps, reservation, draftId, new SendAgainUnchecked(), phases, started);
        }
        if (looked.value) {
          await adapter.close().catch(() => { /* the connection is already broken */ });
          const seq = await this.finalizeSent(ctx, sendId, mintedMessageId, draftId, mailboxId, "sent_folder");
          this.logPhases(deps, ctx, draftId, seq === null ? "in_flight" : "sent", phases, started);
          if (seq === null) return { status: "in_flight", providerMessageId: null, draftId, seq: null };
          return {
            status: "sent", providerMessageId: mintedMessageId, draftId, seq,
            firstSend: firstSendFacts("sent", reservation.again.heldAt),
          };
        }
      }

      // HELD BY A LEAVING HOST (`SendDeps.holdOffer`): offered nothing, recorded nothing, told so.
      if (deps.holdOffer?.() === true) {
        await adapter.close().catch(() => { /* the connection is already broken */ });
        (deps.log ?? defaultLog).info("send_held_for_next_start", { draftId, accountId: ctx.accountId, sendId });
        const said = reservation.again === undefined ? SEND_HELD_SENTENCE : SEND_AGAIN_HELD_SENTENCE;
        throw new ServiceError("upstream_unavailable", 503, said, undefined, true);
      }

      // THE OFFER, COMMITTED BEFORE ANY SMTP TRAFFIC (mail 0162): a row still `unoffered` or
      // `uploading` after its attempt died provably delivered nothing and may be forgotten
      // (`forgetUnoffered`). A failed mark offers nothing; a lost compare-and-swap means another
      // resolver owns the row.
      let marked: boolean;
      try {
        marked = await this.markOffered(ctx, sendId);
      } catch (err) {
        await adapter.close().catch(() => { /* the connection is already broken */ });
        throw await this.endInWindow(ctx, deps, reservation, draftId, err, phases, started);
      }
      if (!marked) {
        await adapter.close().catch(() => { /* the connection is already broken */ });
        return { status: "in_flight", providerMessageId: null, draftId, seq: null };
      }
      this.liveAttempts.add(sendId);

      /**
       * THE RELEASE: `complete` is committed after the last byte and before the end-of-data mark,
       * one compare-and-swap on `uploading`. A resolver that decided the row first wins, and then
       * the mark is never written; a submission past its ceiling is refused here too.
       */
      const ceilingAt = deps.submissionCeilingMs === undefined ? null
        : reservation.reservedAt.getTime() + deps.submissionCeilingMs;
      // Only an adapter that can file the copy itself is asked to leave it to us.
      const callerCopy = typeof adapter.fileSentCopy === "function";
      const carriesFiles = (msg.attachments?.length ?? 0) > 0;
      const policy = deps.keepOwedCopy;
      const prepareSentCopy = callerCopy && carriesFiles && typeof policy === "object" && policy.files && policy.endsWithAnswer;
      const log = deps.log ?? defaultLog;
      let copyPrepared = false;
      const rememberAcceptance = (messageId: string) =>
        this.recordSmtpAcceptance(ctx, sendId, reservation.attempt, messageId).then(
          () => true,
          (err: unknown) => {
            log.warn("send_acceptance_receipt_unrecorded", { accountId: ctx.accountId, sendId, err });
            return false;
          },
        );
      const beforeRelease = async (raw?: Buffer): Promise<void> => {
        if (ceilingAt !== null && ctx.now().getTime() > ceilingAt) throw new Error("the upload ran past its ceiling");
        if (prepareSentCopy && raw !== undefined) {
          try {
            copyPrepared = await withAccountTx(ctx, async (tx) => {
              if (!(await this.markComplete(ctx, sendId, reservation.attempt, tx))) return false;
              await this.recordOwedCopy(ctx, log, sendId, mailboxId, raw, draftId, SEND_COPY_AWAITING_ACCEPTANCE, null, tx);
              return true;
            }, { mailboxId });
          } catch (err) {
            log.warn("send_sent_copy_unrecorded", { draftId, accountId: ctx.accountId, sendId, err });
          }
          if (copyPrepared) return;
        }
        if (!(await this.markComplete(ctx, sendId, reservation.attempt))) throw new Error("the reservation is no longer this attempt's");
      };
      const stop = new AbortController();
      const ceilingTimer = ceilingAt === null ? null
        : setTimeout(() => stop.abort(), Math.max(0, ceilingAt - ctx.now().getTime()));
      (ceilingTimer as { unref?: () => void } | null)?.unref?.();

      /**
       * THE SUBMISSION — one promise, so the ceiling can stop waiting for it WITHOUT stopping it.
       * It owns `adapter.close()`, or hands it to the copy: once the ceiling is reached this function
       * has returned and there is no caller left to run one — and closing the adapter under a
       * live SMTP session is the one thing that could turn a slow send into a failed one. On a
       * host whose process outlives the response this promise runs to completion and calls the
       * real finalizer, so a send that beat the clock by a second still lands `sent` and the
       * client learns it from `/sync`. On a serverless host the invocation ends and the
       * reservation is left for verify-by-Sent. Neither host resends.
       */
      // Stops a copy that ends with the answer (`OwedCopyPolicy.endsWithAnswer`) once it is given.
      const copyStop = new AbortController();
      const keptUntil: { at?: Date } = {};
      const submitting = (async (): Promise<{ result: SendResult; copy?: Promise<SentCopyAnswer> }> => {
        let handedOff = false;
        try {
          let providerMessageId: string;
          /**
           * THE COPY THE SEND PATH JUST PUT IN THE USER'S SENT FOLDER — locator + the exact bytes.
           *
           * Absent for a spy, and for any adapter that files sent mail some other way; the projection
           * below is then skipped and the Sent-folder watch is the only path, exactly as before.
           */
          let appended: AppendedSent | undefined;
          let unfiled: Buffer | undefined;
          const tSubmit = Date.now();
          try {
            const res = await adapter.send(msg, { copy: callerCopy ? "caller" : "inline", beforeRelease, prepareSentCopy, signal: stop.signal });
            providerMessageId = res.providerMessageId;
            appended = res.appended;
            unfiled = res.unfiledCopy;
          } catch (err) {
            if (err instanceof SentCopyAppendFailed) {
              // SMTP ACCEPTED IT; only the Sent copy failed. Delivered for certain — finalize
              // `sent` and say the copy is missing, never `unverified` (a probe would miss what
              // was never appended and send the person to look for their own mail).
              phases.submitMs = Date.now() - tSubmit;
              const carries = (msg.attachments?.length ?? 0) > 0;
              (deps.log ?? defaultLog).warn("send_sent_copy_append_failed", {
                draftId, accountId: ctx.accountId, sendId, err: err.cause, ...copyFailureFields(err.cause, carries, null),
              });
              if (prepareSentCopy) await rememberAcceptance(err.providerMessageId);
              let seq: number | null;
              try {
                seq = await this.finalizeSent(ctx, sendId, err.providerMessageId, draftId, mailboxId, "accepted");
              } catch (settleError) {
                log.error("send_accepted_not_settled", { draftId, accountId: ctx.accountId, sendId, err: settleError });
                if (!await this.recordOwedCopy(ctx, log, sendId, mailboxId, null, draftId, ctx.now())) throw settleError;
                seq = null;
              }
              const reason = sentCopyRefusalOf(err.cause, carries);
              return {
                result: {
                  status: "sent", providerMessageId: err.providerMessageId, draftId, seq, sentCopy: "missing",
                  ...(reason !== null ? { sentCopyReason: reason } : {}),
                },
              };
            }
            if (err instanceof SendNotSubmitted) {
              // NEVER OFFERED, or never released: no token, the socket never connected, the session
              // died securing or logging in, or the end of the message never left. Failed with the
              // step named, never `unverified`.
              phases.submitMs = Date.now() - tSubmit;
              if (copyPrepared) await this.dropOwedCopy(ctx, sendId).catch((dropError: unknown) => {
                log.warn("send_sent_copy_cleanup_failed", { accountId: ctx.accountId, sendId, err: dropError });
              });
              throw await this.endInWindow(ctx, deps, reservation, draftId, notSubmittedRefusal(err), phases, started);
            }
            // SMTP threw after the release → the delivery is AMBIGUOUS. The row is `complete`
            // whatever the adapter did, so a later resolver looks by Message-ID. VERIFY by Sent
            // rather than assume either way; NEVER blindly resend.
            await this.markComplete(ctx, sendId, reservation.attempt).catch(() => false);
            let probe: SendAdapter = adapter;
            let reopened = false;
            let inSent: boolean;
            try {
              // A connection that died under the slow submission is dialled again, once.
              if (adapter.isLive?.() === false) {
                await adapter.close().catch(() => { /* the connection is already broken */ });
                probe = await deps.openSendAdapter(mailboxId);
                reopened = true;
              }
              inSent = await probe.messageInSent(mintedMessageId);
            } catch (probeErr) {
              // The mail server failed the check too, so the fate stays unknown: the reservation
              // keeps its key for verify-by-Sent and the answer is the ceiling's `queued`. A probe
              // fault of ours propagates and stays a 500.
              const code = (probeErr as { code?: unknown } | null)?.code;
              if (mailServerRefusalOf(probeErr) === null && code !== "EIMAPBOUND") throw probeErr;
              phases.submitMs = Date.now() - tSubmit;
              (deps.log ?? defaultLog).warn("send_sent_probe_failed", { draftId, accountId: ctx.accountId, sendId, err: probeErr });
              return { result: { status: "queued", providerMessageId: null, draftId, seq: reservation.seq } };
            } finally {
              if (reopened) await probe.close().catch(() => { /* the connection is already broken */ });
            }
            phases.submitMs = Date.now() - tSubmit;
            if (inSent) {
              const prepared = copyPrepared ? { dueAt: ctx.now() } : undefined;
              const seq = await this.finalizeSent(ctx, sendId, mintedMessageId, draftId, mailboxId, null, prepared);
              return { result: { status: "sent", providerMessageId: mintedMessageId, draftId, seq } };
            }
            const seq = await this.finalizeUnverified(ctx, sendId, draftId);
            return { result: { status: "unverified", providerMessageId: null, draftId, seq } };
          }
          phases.submitMs = Date.now() - tSubmit;

          const carriesFiles = (msg.attachments?.length ?? 0) > 0;
          const staged = reservation.staged;
          const uploads = staged !== undefined && (input.attachments?.length ?? 0) === 0
            && (reservation.forward?.parts.length ?? 0) === 0 && msg.attachments?.length === staged.ids.length
            ? { ...staged, contents: msg.attachments.map((a) => a.content) } : null;
          // Preserve the accepted copy before trying the wider settle transaction.
          let kept = !prepareSentCopy && unfiled !== undefined && policy !== undefined && policy !== false
            ? await this.keepCopy(ctx, deps, sendId, mailboxId, unfiled, draftId, carriesFiles, uploads)
            : null;

          const tFinalize = Date.now();
          let cloudDeadline: number | undefined;
          let acceptanceRemembered = false;
          let preparedCopy: PreparedCopy | undefined;
          if (prepareSentCopy) {
            const { deadlineMs } = this.copyTiming(deps);
            cloudDeadline = tFinalize + deadlineMs;
            // Keep positive SMTP evidence even if the draft settlement cannot finish.
            acceptanceRemembered = await rememberAcceptance(providerMessageId);
            if (!copyPrepared && unfiled !== undefined) {
              copyPrepared = await this.recordOwedCopy(ctx, log, sendId, mailboxId, unfiled, draftId, SEND_COPY_AWAITING_ACCEPTANCE);
            }
            if (copyPrepared) {
              preparedCopy = { dueAt: new Date(ctx.now().getTime() + deadlineMs + SEND_COPY_OWED_SETTLE_MS) };
            }
          }
          let seq: number | null;
          let recovered = false;
          try {
            seq = await this.finalizeSent(ctx, sendId, providerMessageId, draftId, mailboxId, "accepted", preparedCopy);
            if (preparedCopy !== undefined) {
              const owed = preparedCopy.activation !== undefined;
              kept = { recorded: owed, owed, filesUntil: undefined };
            }
          } catch (err) {
            log.error("send_accepted_not_settled", { draftId, accountId: ctx.accountId, sendId, err });
            const recoverPrepared = preparedCopy !== undefined && acceptanceRemembered;
            if (preparedCopy !== undefined && !recoverPrepared) {
              const { dueAt } = preparedCopy;
              const activated = await withAccountTx(ctx, (tx) =>
                this.activatePreparedCopy(tx, ctx, sendId, mailboxId, dueAt), { mailboxId },
              ).catch(() => false);
              kept = { recorded: activated === "active", owed: activated === "active", filesUntil: undefined };
            } else if (kept?.recorded === false && unfiled !== undefined) {
              kept = await this.keepCopy(ctx, deps, sendId, mailboxId, unfiled, draftId, carriesFiles, uploads);
            }
            const recorded = kept?.recorded || (preparedCopy === undefined && await this.recordOwedCopy(
              ctx, log, sendId, mailboxId, null, draftId, new Date(ctx.now().getTime() + SEND_COPY_OWED_SETTLE_MS),
            ));
            if (!recorded) {
              if (unfiled !== undefined) {
                handedOff = true;
                await this.fileCopy(
                  ctx, deps, adapter, mailboxId, unfiled, providerMessageId, draftId, sendId, carriesFiles,
                  copyStop.signal, kept, recoverPrepared, cloudDeadline,
                ).catch(() => undefined);
              }
              throw err;
            }
            // The recovery pass can confirm delivery from the receipt even if filing fails.
            recovered = true;
            seq = null;
          }
          phases.finalizeMs = Date.now() - tFinalize;
          keptUntil.at = kept?.filesUntil;
          const result: SendResult = { status: "sent", providerMessageId, draftId, seq, sentCopy: "filed" };

          if (unfiled !== undefined) {
            if (!copyPrepared && seq !== null && kept?.recorded && !kept.owed) {
              await this.dropOwedCopy(ctx, sendId).then(
                () => { kept.recorded = false; },
                () => { /* The copy pass can retire the receipt. */ },
              );
            }
            handedOff = true;
            return {
              result,
              copy: this.fileCopy(
                ctx, deps, adapter, mailboxId, unfiled, providerMessageId, draftId, sendId, carriesFiles,
                copyStop.signal, kept, recovered, cloudDeadline,
              ),
            };
          }

          // ── 4. RECORD-AT-SEND (a SEPARATE short tx, best-effort) ────────────────
          //
          // AFTER the finalize and outside its transaction, both deliberately. See
          // `projectSentCopy` for why a failure here may never reach the caller.
          const tProject = Date.now();
          await this.projectSentCopy(ctx, mailboxId, appended, deps);
          phases.projectMs = Date.now() - tProject;
          return { result };
        } finally {
          this.liveAttempts.delete(sendId);
          if (ceilingTimer !== null) clearTimeout(ceilingTimer);
          if (!handedOff) await adapter.close().catch(() => { /* the connection is already broken */ });
        }
      })();

      const settled = await raceCeiling(submitting, ceiling);
      if (settled.timedOut) {
        // UNKNOWN FATE, and the reservation says so by staying exactly as it is: `pending`, with
        // its `send_key` standing. That is the state `resumeExisting` already knows how to read,
        // so the recovery this answer hands over to is the one that has always existed.
        //
        // The abandoned submission keeps its own error handler for the serverless case, where
        // nothing is listening any more and an unhandled rejection would take the process with it.
        void submitting.catch((err: unknown) => {
          (deps.log ?? defaultLog).warn("send_abandoned_after_ceiling", {
            draftId, sendId, err,
            reason: "the attempt passed the ceiling and the caller was answered `queued`; this "
              + "reservation stays `pending` with its key, and verify-by-Sent resolves it",
          });
        });
        this.logPhases(deps, ctx, draftId, "queued", phases, started);
        return { status: "queued", providerMessageId: null, draftId, seq: reservation.seq };
      }
      const { result, copy } = settled.value;
      if (copy !== undefined) {
        // The 20 s ceiling ended at the finalize; the copy has its own clock (`fileCopy`).
        // Cloud waits up to its deadline, a long-lived host only its grace; past either the copy
        // goes on without the answer.
        const timing = this.copyTiming(deps);
        const tProject = Date.now();
        const answer = await Promise.race([
          copy, delay(deps.copyOutlivesAnswer === true ? timing.graceMs : timing.deadlineMs)
            .then((): SentCopyAnswer => ({ state: "pending", ...(keptUntil.at !== undefined ? { until: keptUntil.at } : {}) })),
        ]);
        result.sentCopy = answer.state;
        if (answer.reason !== undefined) result.sentCopyReason = answer.reason;
        if (answer.until !== undefined && answer.state === "pending") result.sentCopyUntil = answer.until.toISOString();
        if (answer.state === "pending") copyStop.abort();
        phases.projectMs = Date.now() - tProject;
      }
      this.logPhases(deps, ctx, draftId, result.status, phases, started);
      return result;
    } finally {
      ceiling.cancel();
    }
  }

  private copyTiming(deps: SendDeps): SendCopyTiming {
    return { ...SEND_COPY_TIMING, ...deps.copyTiming };
  }

  private async keepCopy(
    ctx: ServiceContext, deps: SendDeps, sendId: string, mailboxId: string,
    raw: Buffer, draftId: string, carriesFiles: boolean,
    uploads: { ids: readonly string[]; until: Date; contents: readonly Uint8Array[] } | null,
  ) {
    const policy = deps.keepOwedCopy;
    const ends = typeof policy === "object" && policy.endsWithAnswer;
    const dueAt = ends
      ? new Date(ctx.now().getTime() + SEND_COPY_OWED_SETTLE_MS + this.copyTiming(deps).deadlineMs)
      : ctx.now();
    const whole = policy === true || (typeof policy === "object" && (policy.files || !carriesFiles));
    const trimmed = !whole && typeof policy === "object" && policy.stagedFiles && uploads !== null
      && uploads.until.getTime() > dueAt.getTime() + SEND_COPY_OWED_SETTLE_MS ? cutFileParts(raw, uploads.contents) : null;
    const staged = trimmed === null || uploads === null ? null : {
      parts: {
        v: 1 as const, sha256: createHash("sha256").update(raw).digest("hex"), skeleton: trimmed.skeleton.toString("base64"),
        parts: trimmed.parts.map((p, i) => ({ ticket: uploads.ids[i]!, ...p })),
      },
      until: uploads.until,
    };
    const owed = whole || staged !== null;
    const recorded = await this.recordOwedCopy(
      ctx, deps.log ?? defaultLog, sendId, mailboxId, whole ? raw : null, draftId, dueAt, staged,
    );
    return { recorded, owed: recorded && owed, filesUntil: recorded ? staged?.until : undefined };
  }

  /**
   * FILE THE SENT COPY OF A DELIVERED SEND, exactly once. First on the submission's own connection;
   * a connection-class failure closes it, waits out the back-off and dials again, and every retry
   * looks in Sent by Message-ID before it appends. Cloud stops at {@link SEND_COPY_DEADLINE_MS}; a
   * host that outlives the answer keeps retrying in memory. With `keepOwedCopy` the bytes are
   * recorded first, and a copy the ladder gives up on is `pending` for a late pass. A policy that
   * ends with the answer abandons an APPEND still running at the deadline, and its row is first due
   * {@link SEND_COPY_OWED_SETTLE_MS} later, so the late pass never files beside it. A copy the server
   * refuses for its size or a full mailbox ({@link sentCopyRefusalOf}) is not tried again here.
   * If the send still needs settling, leave its acceptance receipt for recovery.
   */
  private async fileCopy(
    ctx: ServiceContext, deps: SendDeps, lease: SendAdapter, mailboxId: string,
    raw: Buffer, messageId: string, draftId: string, sendId: string, carriesFiles: boolean, stop: AbortSignal,
    kept: { recorded: boolean; owed: boolean; filesUntil?: Date } | null, preserveReceipt = false,
    cloudDeadline?: number,
  ): Promise<SentCopyAnswer> {
    this.filingCopies.add(sendId);
    try {
      const timing = this.copyTiming(deps);
      const log = deps.log ?? defaultLog;
      const policy = deps.keepOwedCopy;
      const ends = typeof policy === "object" && policy.endsWithAnswer;
      const answeredBy = cloudDeadline ?? (ends ? Date.now() + timing.deadlineMs : null);
      const owed = kept?.owed === true;
      const filesUntil = kept?.filesUntil;
      const forgetReceipt = () => preserveReceipt ? Promise.resolve() : this.dropOwedCopy(ctx, sendId);
      const until = answeredBy ?? (deps.copyOutlivesAnswer === true ? null : Date.now() + timing.deadlineMs);
      const cut = ends && (owed || cloudDeadline !== undefined) ? until : null;
      const owedAnswer = (attempts: number, err: unknown): SentCopyAnswer => {
        log.warn(owed ? "send_sent_copy_owed" : "send_sent_copy_missing", {
          draftId, accountId: ctx.accountId, sendId, attempts, err, ...copyFailureFields(err, carriesFiles, raw.length),
        });
        const reason = sentCopyRefusalOf(err, carriesFiles);
        return { state: owed ? "pending" : "missing", ...(reason !== null ? { reason } : {}), ...(filesUntil !== undefined ? { until: filesUntil } : {}) };
      };
      let current: SendAdapter | null = lease;
      let abandoned: SendAdapter | null = null;
      const abandon = (a: SendAdapter): void => {
        if (abandoned === a) return;
        abandoned = a;
        abandonCopyConnection(a);
      };
      // Answered: the running command is torn down before the answer leaves (the host may be suspended).
      if (cut !== null) stop.addEventListener("abort", () => { if (current !== null) abandon(current); }, { once: true });
      let attempt = 0;
      let lastErr: unknown = null;
      for (;;) {
        if (current !== null) {
          try {
            if (cut !== null && (stop.aborted || Date.now() >= cut)) throw new CopyCut();
            if (typeof current.fileSentCopy !== "function") throw new Error("this connection cannot file a Sent copy");
            const filing = current.fileSentCopy(raw, messageId, { look: current !== lease });
            const at = cut === null ? await filing : await beforeCut(filing, cut, stop);
            const used = current;
            current = null;
            await used.close().catch(() => { /* the connection is already broken */ });
            if (at !== null) await this.projectSentCopy(ctx, mailboxId, at, deps);
            if (kept?.recorded) {
              await forgetReceipt()
                .then(() => (policy === true ? this.reclaimOwedSpace(ctx) : undefined), () => { /* the late pass looks first and finds it */ });
            }
            // Its mailbox has room: the copies it still owes go at the next pass, not at their ladder's step.
            if (policy !== undefined && policy !== false) {
              await owedCopiesDueNow(ctx, mailboxId).catch((err: unknown) => {
                log.warn("send_sent_copy_due_failed", { draftId, accountId: ctx.accountId, mailboxId, err });
              });
            }
            if (attempt > 0) log.info("send_sent_copy_filed_on_retry", { draftId, accountId: ctx.accountId, attempt });
            return { state: "filed" };
          } catch (err) {
            lastErr = err;
            const failed: SendAdapter = current ?? lease;
            current = null;
            if (err instanceof CopyCut) {
              abandon(failed);
              return owedAnswer(attempt + 1, err);
            }
            await failed.close().catch(() => { /* the connection is already broken */ });
          }
        }
        current = null;
        const wait = timing.waitsMs[attempt];
        const kind = mailServerRefusalOf(lastErr);
        const reason = sentCopyRefusalOf(lastErr, carriesFiles);
        // Its size or a full mailbox: asking again within seconds is three uploads of a refused letter.
        const settled = reason === "too_big" || reason === "full";
        const retryable = !settled && (kind === "unreachable" || kind === "timeout" || kind === "busy"
          || (lastErr as { code?: unknown } | null)?.code === "EIMAPBOUND");
        if (!retryable || wait === undefined || (until !== null && Date.now() + wait >= until)) {
          if (owed && reason !== "too_big") return owedAnswer(attempt + 1, lastErr);
          if (kept?.recorded) {
            await forgetReceipt()
              .then(() => (policy === true ? this.reclaimOwedSpace(ctx) : undefined), () => { /* the late pass finds it refused */ });
          }
          log.warn("send_sent_copy_missing", {
            draftId, accountId: ctx.accountId, attempts: attempt + 1, err: lastErr, ...copyFailureFields(lastErr, carriesFiles, raw.length),
          });
          return reason === null ? { state: "missing" } : { state: "missing", reason };
        }
        attempt += 1;
        if (wait > 0) await delay(wait);
        if (cut !== null && stop.aborted) return owedAnswer(attempt, lastErr);
        try {
          const dial = deps.openSendAdapter(mailboxId);
          current = cut === null ? await dial : await beforeCut(dial, cut, stop, (late) => abandonCopyConnection(late));
        } catch (err) {
          if (err instanceof CopyCut) return owedAnswer(attempt + 1, err);
          // The dial failed: counted as this attempt, and the next wait follows.
          lastErr = err;
        }
      }
    } finally {
      this.filingCopies.delete(sendId);
    }
  }

  /**
   * Write the owed copy in the acceptance transaction when supplied. A standalone write returns false
   * if the store refuses it. A copy kept without its files stores its skeleton in `staged`.
   */
  private async recordOwedCopy(
    ctx: ServiceContext, log: Logger, sendId: string, mailboxId: string, raw: Buffer | null, draftId: string, dueAt: Date,
    staged: { parts: StagedCopyParts; until: Date } | null = null,
    transaction?: LedgerTx,
  ): Promise<boolean> {
    const b64 = raw === null ? "" : raw.toString("base64");
    const piece = SEND_COPY_OWED_PIECE_CHARS;
    const preparing = dueAt === SEND_COPY_AWAITING_ACCEPTANCE;
    try {
      const write = async (tx: LedgerTx): Promise<void> => {
        // A reused reservation needs the current capture, including each of its pieces.
        if (preparing) await this.dropPreparedCopy(tx, ctx, sendId);
        const row = (seq: number) => ({
          sendId, seq, accountId: ctx.accountId, mailboxId, rawB64: b64.slice(seq * piece, (seq + 1) * piece),
          ...(staged === null ? {
            nextAttemptAt: dueAt,
            // Both retry clocks must stay dormant, including for workers on the previous build.
            ...(preparing ? { filesUntil: SEND_COPY_AWAITING_ACCEPTANCE } : {}),
          } : {
            nextAttemptAt: SEND_COPY_OWED_STAGED_NOT_DUE, stagedParts: JSON.stringify(staged.parts), filesUntil: staged.until,
            filesNextAttemptAt: dueAt,
          }),
        });
        // scoped-by: row() takes account_id from ctx.accountId; the (send_id, account_id) key to outbound_sends pins it
        const made = await tx.insert(outboundSentCopies).values(row(0)).onConflictDoNothing()
          .returning({ sendId: outboundSentCopies.sendId });
        // One row per piece: appending to one value rewrites all of it, and PGlite never vacuums.
        for (let seq = 1; made.length > 0 && seq * piece < b64.length; seq += 1) {
          // scoped-by: row() as above, ctx.accountId under the same (send_id, account_id) key
          await tx.insert(outboundSentCopies).values(row(seq));
        }
      };
      if (transaction !== undefined) {
        await write(transaction);
        return true;
      }
      await withAccountTx(ctx, write, { mailboxId });
      // After the commit, so a drain that read none owed before it reads again (`owedCopiesRecorded`).
      this.owedRecorded.set(mailboxId, this.owedCopiesRecorded(mailboxId) + 1);
      return true;
    } catch (err) {
      if (transaction !== undefined) throw err;
      log.warn("send_sent_copy_unrecorded", { draftId, accountId: ctx.accountId, sendId, err });
      return false;
    }
  }

  /** An owed copy's bytes, read one piece ({@link SEND_COPY_OWED_PIECE_CHARS}) per statement; null once it is gone. */
  private async readOwedCopy(ctx: ServiceContext, sendId: string): Promise<Buffer | null> {
    const pieces: string[] = [];
    for (let seq = 0; ; seq += 1) {
      const [p] = await asTx(ctx).select({ s: outboundSentCopies.rawB64 }).from(outboundSentCopies)
        .where(and(
          eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.seq, seq),
        )).limit(1);
      if (!p) break;
      pieces.push(p.s);
    }
    return pieces.length === 0 ? null : Buffer.from(pieces.join(""), "base64");
  }

  private async dropOwedCopy(ctx: ServiceContext, sendId: string): Promise<void> {
    await asTx(ctx).delete(outboundSentCopies)
      .where(and(eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId)));
  }

  private async dropPreparedCopy(tx: LedgerTx, ctx: ServiceContext, sendId: string): Promise<void> {
    await tx.delete(outboundSentCopies).where(and(
      eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId),
      eq(outboundSentCopies.filesUntil, SEND_COPY_AWAITING_ACCEPTANCE), isNull(outboundSentCopies.stagedParts),
    ));
  }

  /**
   * Hand the deleted bytes' space back (`reclaimSpace`: the desktop's store only; a server is sent
   * nothing). Only a host that keeps owed copies (the local engine) ever deletes one. Outside any
   * transaction.
   */
  private async reclaimOwedSpace(ctx: ServiceContext): Promise<void> {
    await reclaimSpace(ctx.db, "outbound_sent_copies");
  }

  /**
   * How many owed copies this process has recorded for the mailbox, each counted once its rows are
   * committed. It only grows: a drain that read none owed under one count reads again once it moves.
   */
  owedCopiesRecorded(mailboxId: string): number {
    return this.owedRecorded.get(mailboxId) ?? 0;
  }

  /** Whether the mailbox owes any Sent copy, due or waiting out a failed filing: one read. */
  async owesSentCopies(ctx: ServiceContext, mailboxId: string): Promise<boolean> {
    const [row] = await asTx(ctx).select({ sendId: outboundSentCopies.sendId }).from(outboundSentCopies)
      .where(and(eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId)))
      .limit(1);
    return row !== undefined;
  }

  /**
   * FILE THE SENT COPIES THIS MAILBOX STILL OWES — the local engine's drain, while one may be owed
   * ({@link owesSentCopies}, {@link owedCopiesRecorded}). At most {@link SEND_COPY_OWED_BATCH} due
   * copies, oldest first, on one dial that can only file: each looks in Sent first, is filed only for
   * a send recorded `sent` under this account, and its row is deleted only once the copy is there. A
   * copy still being filed in this process is left alone. Never submits mail. A failed dial costs no
   * attempt; a failed filing waits out {@link SEND_COPY_OWED_WAITS_MS} and ends the call, a full
   * mailbox's as its mailbox's ({@link waitFullMailbox}). A filed copy makes the others due now.
   */
  async fileOwedCopies(
    ctx: ServiceContext, mailboxId: string, deps: Pick<SendDeps, "openSendAdapter" | "resolveStorageCap" | "log" | "stagedAttachments">,
  ): Promise<OwedCopiesResult> {
    const log = deps.log ?? defaultLog;
    const out: OwedCopiesResult = { filed: 0, dropped: 0, failed: 0 };
    const db = asTx(ctx);
    await db.transaction((tx) => repairPreparedCopies(tx, ctx.now(), SEND_COPY_OWED_BATCH, { accountId: ctx.accountId, mailboxId }));
    const due = await db.select({
      sendId: outboundSentCopies.sendId, attempts: outboundSentCopies.attempts, createdAt: outboundSentCopies.createdAt,
    })
      .from(outboundSentCopies)
      .where(and(
        eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId),
        eq(outboundSentCopies.seq, 0), lte(outboundSentCopies.nextAttemptAt, ctx.now()),
      ))
      .orderBy(asc(outboundSentCopies.createdAt))
      .limit(SEND_COPY_OWED_BATCH + this.filingCopies.size);
    const rows = due.filter((r) => !this.filingCopies.has(r.sendId)).slice(0, SEND_COPY_OWED_BATCH);
    let adapter: SendAdapter | null = null;
    const connect = async (): Promise<SendAdapter> => (adapter ??= fileOnly(await deps.openSendAdapter(mailboxId)));
    let freed = false;
    try {
      for (const row of rows) {
        const filing = await this.fileOwedCopy(ctx, { ...row, mailboxId }, connect, deps);
        if (filing.step === "filed" || filing.step === "dropped") freed = true;
        if (filing.step === "filed") {
          if (out.filed === 0) {
            await owedCopiesDueNow(ctx, mailboxId).catch((err: unknown) => {
              log.warn("send_sent_copy_due_failed", { accountId: ctx.accountId, mailboxId, err });
            });
          }
          out.filed += 1;
        } else if (filing.step === "dropped") out.dropped += 1;
        else if (filing.step === "unreachable") return out;
        else if (filing.step === "refused") {
          const bytes = filing.bytes !== undefined ? { bytes: filing.bytes } : {};
          const fate = sentCopyRefusalOf(filing.err, filing.files) === "full"
            ? await this.waitFullMailbox(ctx, mailboxId, { ...row, ...bytes }, filing.err, log)
            : await this.chargeOwedCopy(ctx, { ...row, ...bytes, files: filing.files }, filing.err, deps);
          if (fate === "gaveUp") freed = true;
          out.failed += 1;
          return out;
        }
      }
      return out;
    } finally {
      if (adapter !== null) await (adapter as SendAdapter).close().catch(() => { /* the connection is already broken */ });
      if (freed) await this.reclaimOwedSpace(ctx);
    }
  }

  /**
   * THE LOCAL ENGINE'S FULL MAILBOX: its refusal is the mailbox's, so the copy spends no attempt, and
   * every whole copy the mailbox owes waits as one, {@link SEND_COPY_OWED_FULL_WAIT_MS} at least. A copy
   * refused full past {@link SEND_COPY_OWED_HOLD_MS} is given up, as a server gives it up.
   */
  private async waitFullMailbox(
    ctx: ServiceContext, mailboxId: string, row: { sendId: string; createdAt: Date; bytes?: number }, err: unknown, log: Logger,
  ): Promise<"failed" | "gaveUp"> {
    const t = ctx.now().getTime();
    const until = new Date(t + SEND_COPY_OWED_FULL_WAIT_MS);
    await asTx(ctx).update(outboundSentCopies)
      .set({ nextAttemptAt: until })
      .where(and(
        eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.mailboxId, mailboxId), eq(outboundSentCopies.seq, 0),
        isNull(outboundSentCopies.filesUntil), lt(outboundSentCopies.nextAttemptAt, until),
      ));
    if (row.createdAt.getTime() < t - SEND_COPY_OWED_HOLD_MS) {
      await this.dropOwedCopy(ctx, row.sendId);
      log.warn("send_sent_copy_missing", {
        accountId: ctx.accountId, sendId: row.sendId, reason: "held_too_long", err, ...copyFailureFields(err, false, row.bytes ?? null),
      });
      return "gaveUp";
    }
    log.warn("send_sent_copy_mailbox_waits", { accountId: ctx.accountId, mailboxId, kind: "full" });
    return "failed";
  }

  /**
   * FILE ONE OWED COPY. The receipt can settle a pending send before its copy is filed.
   * Only a confirmed send under this account is filed, looking in Sent first,
   * and the row deleted only once the copy is there. `connect` is asked only when a copy is to be
   * filed. A refusal is returned uncharged ({@link chargeOwedCopy}). A copy this process is still
   * filing is `skipped`. A copy kept without its files ({@link StagedCopyParts}) is filed only with
   * them, spliced back from the uploads before any dial and only when it is the delivered copy; past
   * its uploads it is dropped, and with no uploads to read now it is `skipped`. A row with no bytes
   * and no files is dropped, never filed empty. Never submits mail; reclaims no space.
   */
  async fileOwedCopy(
    ctx: ServiceContext, row: { sendId: string; mailboxId: string; attempts: number },
    connect: () => Promise<SendAdapter>, deps: Pick<SendDeps, "resolveStorageCap" | "log" | "stagedAttachments">,
  ): Promise<OwedCopyFiling> {
    const log = deps.log ?? defaultLog;
    const db = asTx(ctx);
    if (this.filingCopies.has(row.sendId)) return { step: "skipped" };
    this.filingCopies.add(row.sendId);
    try {
      const [send] = await db.select().from(outboundSends)
        .where(and(eq(outboundSends.id, row.sendId), eq(outboundSends.accountId, ctx.accountId))).limit(1);
      let messageId = send?.status === "sent" ? send.providerMessageId : null;
      const [head] = await db.select({ stagedParts: outboundSentCopies.stagedParts, filesUntil: outboundSentCopies.filesUntil })
        .from(outboundSentCopies)
        .where(and(
          eq(outboundSentCopies.sendId, row.sendId), eq(outboundSentCopies.accountId, ctx.accountId),
          eq(outboundSentCopies.mailboxId, row.mailboxId), eq(outboundSentCopies.seq, 0),
        )).limit(1);
      if (!head || (head.stagedParts === null
        && head.filesUntil?.getTime() === SEND_COPY_AWAITING_ACCEPTANCE.getTime())) return { step: "skipped" };
      if (send && send.sentAt === null && send.resolvedBy === null
        && (send.status === "pending" || send.status === "unverified") && send.offerState === "complete") {
        if (this.liveAttempts.has(send.id) || (send.status === "pending"
          && ctx.now().getTime() - send.createdAt.getTime() < SEND_STALE_AFTER_MS)) return { step: "skipped" };
        const outcome = await this.settleSent(ctx, send, row.mailboxId, "accepted");
        if (outcome.status === "pending") return { step: "skipped" };
        messageId = outcome.providerMessageId;
      }
      if (!messageId) {
        await this.dropOwedCopy(ctx, row.sendId);
        log.warn("send_sent_copy_owed_dropped", { accountId: ctx.accountId, sendId: row.sendId, status: send?.status ?? null });
        return { step: "dropped" };
      }
      let raw: Buffer | null = null;
      let gone: "files_expired" | "files_changed" | "no_bytes" | null = null;
      if (head.stagedParts !== null) {
        const parts = stagedPartsOf(head.stagedParts);
        const got: OwedFiles = parts === null ? { gone: "files_changed" } : await this.owedFiles(ctx, parts, head.filesUntil, deps.stagedAttachments);
        if ("later" in got) return { step: "skipped" };
        if ("files" in got && parts !== null) {
          raw = spliceFileParts(Buffer.from(parts.skeleton, "base64"), parts.parts, got.files);
          if (raw === null || createHash("sha256").update(raw).digest("hex") !== parts.sha256) gone = "files_changed";
        } else gone = "gone" in got ? got.gone : "files_changed";
      } else {
        raw = await this.readOwedCopy(ctx, row.sendId);
        if (raw === null) return { step: "skipped" };
        // No bytes and no files to splice them into: never an empty message in Sent.
        if (raw.length === 0) gone = "no_bytes";
      }
      if (gone !== null || raw === null) {
        await this.dropOwedCopy(ctx, row.sendId);
        log.warn("send_sent_copy_missing", { accountId: ctx.accountId, sendId: row.sendId, reason: gone ?? "files_changed" });
        return { step: "dropped" };
      }
      let adapter: SendAdapter;
      try {
        adapter = await connect();
      } catch (err) {
        log.warn("send_sent_copy_owed_unreachable", { accountId: ctx.accountId, mailboxId: row.mailboxId, err });
        return { step: "unreachable", err };
      }
      try {
        if (typeof adapter.fileSentCopy !== "function") throw new Error("this connection cannot file a Sent copy");
        const at = await adapter.fileSentCopy(raw, messageId, { look: true });
        if (at !== null) await this.projectSentCopy(ctx, row.mailboxId, at, deps);
        await this.dropOwedCopy(ctx, row.sendId);
        log.info("send_sent_copy_filed_late", { accountId: ctx.accountId, sendId: row.sendId, attempts: ownAttempts(row.attempts) });
        return { step: "filed" };
      } catch (err) {
        // A copy kept without its files carries them; a whole one is read for them only when the answer is LIMIT.
        const files = head.stagedParts !== null || (limitAnswer(err) && await bytesCarryFiles(raw));
        return { step: "refused", err, bytes: raw.length, files };
      }
    } finally {
      this.filingCopies.delete(row.sendId);
    }
  }

  /** The uploads a copy kept without its files is spliced from, read under the row's own account. */
  private async owedFiles(
    ctx: ServiceContext, parts: StagedCopyParts, until: Date | null, source: StagedAttachmentSource | undefined,
  ): Promise<OwedFiles> {
    if (until === null || until.getTime() <= ctx.now().getTime()) return { gone: "files_expired" };
    if (source === undefined) return { later: true };
    const ids = parts.parts.map((p) => p.ticket);
    try {
      const facts = await source.declare(ctx.accountId, ids);
      const now = ctx.now().getTime();
      if (ids.some((id) => !facts.some((f) => f.id === id && f.expiresAt.getTime() > now))) return { gone: "files_expired" };
      return { files: (await source.fetch(ctx.accountId, ids, ctx.now())).map((a) => a.content) };
    } catch (err) {
      // Gone or not the file it was; anything else (storage unreachable, a ceiling) is tried again later.
      if (err instanceof ServiceError && err.code === "not_found") return { gone: "files_expired" };
      if (err instanceof ServiceError && (err.code === "conflict" || err.code === "payload_too_large")) return { gone: "files_changed" };
      return { later: true };
    }
  }

  /**
   * A REFUSAL THAT WAS THE COPY'S OWN: one of its {@link SEND_COPY_OWED_MAX_ATTEMPTS}, then its own
   * wait ({@link SEND_COPY_OWED_WAITS_MS}); the last one gives the copy up. Its mailbox's run of
   * refusals ({@link SEND_COPY_OWED_MAILBOX_UNIT}) is left as it is. A copy refused for its size is
   * given up at once, as its request gives it up: `TOOBIG`, or `LIMIT` on a copy that carries files
   * (`files`, or one kept without them, `staged`). A copy kept without its files waits until at most
   * its `lastTry` while that is more than the first wait away.
   */
  async chargeOwedCopy(
    ctx: ServiceContext, row: { sendId: string; attempts: number; bytes?: number; files?: boolean }, err: unknown,
    deps: Pick<SendDeps, "log">, o: { staged?: { lastTry: Date } } = {},
  ): Promise<"failed" | "gaveUp"> {
    const log = deps.log ?? defaultLog;
    const attempts = ownAttempts(row.attempts) + 1;
    const staged = o.staged;
    const files = staged !== undefined || row.files === true;
    const said = copyFailureFields(err, files, row.bytes ?? null);
    if (attempts >= SEND_COPY_OWED_MAX_ATTEMPTS || sentCopyRefusalOf(err, files) === "too_big") {
      await this.dropOwedCopy(ctx, row.sendId);
      log.warn("send_sent_copy_missing", { accountId: ctx.accountId, sendId: row.sendId, attempts, err, ...said });
      return "gaveUp";
    }
    const t = ctx.now().getTime();
    const wait = SEND_COPY_OWED_WAITS_MS[Math.min(attempts, SEND_COPY_OWED_WAITS_MS.length) - 1]!;
    const last = staged?.lastTry.getTime();
    const next = new Date(last !== undefined && last > t + SEND_COPY_OWED_WAITS_MS[0]! ? Math.min(t + wait, last) : t + wait);
    await asTx(ctx).update(outboundSentCopies)
      .set({ attempts: sql`${outboundSentCopies.attempts} + 1`, ...(staged !== undefined ? { filesNextAttemptAt: next } : { nextAttemptAt: next }) })
      .where(and(
        eq(outboundSentCopies.sendId, row.sendId), eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.seq, 0),
      ));
    log.warn("send_sent_copy_owed_failed", { accountId: ctx.accountId, sendId: row.sendId, attempts, err, ...said });
    return "failed";
  }

  /** The pre-SMTP window's one exit; answers the refusal to throw. */
  private async endInWindow(
    ctx: ServiceContext, deps: SendDeps, reservation: Extract<Reservation, { kind: "new" }>,
    draftId: string, err: unknown, phases: SendPhaseTimings, started: number,
  ): Promise<ServiceError> {
    // The failure is recorded as the definite non-delivery it is, and the answer says whether the
    // replay under this key is offered again: only a transient refusal on the interactive door
    // (`rearmTransient`), of a send holding its content claim, with attempts left and its wait inside
    // the window, is recorded re-armable (`retry_until`) and answered retryable with its wait
    // (`details.retryAfter`). A `finalizeFailed` that throws propagates: the row stays `pending`.
    const refusal = windowRefusal(err);
    // A SEND AGAIN NEVER ENDS `failed`: an earlier attempt of its Message-ID may have gone. The
    // message is held again, as it was before the press, and the answer is final.
    if (reservation.again !== undefined) {
      await this.finalizeUnverified(ctx, reservation.sendId, draftId);
      logMailServerRefusal(deps, ctx, draftId, refusal);
      this.logPhases(deps, ctx, draftId, "unverified", phases, started);
      return stated(refusal, false, null);
    }
    // A refusal says by its own `transient` flag whether a wait may cure it, and our own full cap by
    // its code and flag (`capWait`), whose wait the attempt's own is raised to; any other is final.
    const cap = capWait(refusal);
    const step = SEND_REARM_WAIT_S[reservation.attempt - 1];
    const wait = step === undefined ? null : Math.max(step, cap ?? 0);
    const deadline = reservation.reservedAt.getTime() + SEND_REARM_WINDOW_MS;
    const rearm = deps.rearmTransient === true && ((refusal as { transient?: unknown }).transient === true || cap !== null)
      && reservation.claimed && reservation.attempt < SEND_MAX_ATTEMPTS && wait !== null
      && ctx.now().getTime() + wait * 1000 < deadline;
    // The sentence goes in with the write, because on the scheduled path this row is the only channel.
    const won = await this.finalizeFailed(ctx, reservation.sendId, draftId, refusal.message,
      rearm ? { until: new Date(deadline), refusal: refusal.code } : null,
      !rearm && NAMED_FINAL_CODES.has(refusal.code) ? refusal.code : null);
    logMailServerRefusal(deps, ctx, draftId, refusal);
    this.logPhases(deps, ctx, draftId, "failed", phases, started);
    const offered = won && rearm;
    if (offered) {
      (deps.log ?? defaultLog).info("send_rearm_offered", { draftId, accountId: ctx.accountId, attempt: reservation.attempt, retryAfter: wait });
    }
    return stated(refusal, offered, offered ? wait : null);
  }

  /**
   * One line per settled attempt, naming what each phase cost. See {@link SendPhaseTimings}.
   *
   * `info`, not `debug`: this is the only record of how long a person waited, and it is the
   * evidence any future "sending is slow" report gets read against. It carries no address, no
   * subject and no recipient — the draft id and the outcome are enough to join it to everything
   * else, and a log line about a message may not quote the message.
   */
  private logPhases(
    deps: SendDeps, ctx: ServiceContext, draftId: string,
    status: SendResult["status"], phases: SendPhaseTimings, started: number,
  ): void {
    // SNAPSHOT, because two abandoned closures still hold a reference to `phases` and go on
    // writing to it after the ceiling has answered. Spreading into a fresh object at read time is
    // what keeps a logged line a statement about the moment it was made; today the object is read
    // exactly once so nothing is wrong, and that is a property of the call sites rather than of
    // this function.
    const settled = { ...phases, totalMs: Date.now() - started };
    (deps.log ?? defaultLog).info("send_phases", { draftId, accountId: ctx.accountId, status, ...settled });
  }

  /**
   * Put the attachment bytes on the outgoing message — the whole of the pre-SMTP window.
   * Extracted from `send` so the window has one boundary rather than two call sites the next
   * person has to notice are related. Both steps are network, both run outside the reservation
   * transaction, and neither persists a byte: the files land on the one `OutboundMessage` that
   * both goes out and is appended to Sent. A failure is never swallowed and never partially
   * applied — a send that quietly dropped an attachment the composer showed is a WRONG send, the
   * ruling the forward path made first and the staged path inherited.
   */
  private async assemble(
    ctx: ServiceContext,
    reservation: Extract<Reservation, { kind: "new" }>,
    deps: SendDeps,
    input: SendInput,
  ): Promise<void> {
    const { msg } = reservation;

    // STAGED: PULL THE BYTES FROM OBJECT STORAGE onto the outgoing message — outside the
    // reservation tx (network), BEFORE `send`, where the forward's IMAP stream runs and for the
    // same reasons: the files must be on the one `OutboundMessage`. A failure is
    // NOT swallowed: `fetch` throws when an object is gone or bigger than its ticket declared,
    // ending the send as a DEFINITE non-delivery (`finalizeFailed`) — nothing has been offered to
    // any server. This used to read "the user retries under the same key", which is how a
    // definite failure came to be recovered as an ambiguous one. The bytes were refused against
    // the cap BY DECLARATION in `reserve`; `fetch` re-measures, so what lands can only be
    // smaller. DEDUPED, the same list `reserve` weighed: one ticket named twice is one file —
    // before this, a repeat was a second download AND a second copy on the message.
    const stagedIds = dedupeStagedIds(input.stagedAttachmentIds);
    if (stagedIds.length > 0 && deps.stagedAttachments) {
      const staged = await deps.stagedAttachments.fetch(ctx.accountId, stagedIds, ctx.now());
      // INLINE FIRST, then staged — the order a mixed send's composer listed them in, and the
      // order the recipient sees. `msg.attachments` is absent for a staged-only send (the
      // reservation only sets it from `input.attachments`), so this is also where that key
      // appears at all.
      msg.attachments = [...(msg.attachments ?? []), ...staged];
    }
    // THE DRAFT'S OWN FILES, by the same rules: read here, after the reservation and before anything is offered.
    for (const file of reservation.draftFiles) {
      msg.attachments = [...(msg.attachments ?? []), await deps.draftFiles!.read(file)];
    }

    if (reservation.forwardSources?.length) {
      requireDraftForwardAttachments(reservation.forwardSources, msg.attachments ?? []);
    }

    // ── FORWARD: STREAM THE ORIGINAL'S ATTACHMENTS, then send them with the message ──────────
    //
    // Done here, outside the reservation tx (it is IMAP network) and BEFORE `send`, so the
    // forwarded files are on the one `OutboundMessage` that goes out and is appended to Sent.
    // A fetch failure is not swallowed: a forward that silently dropped the
    // original's files would be a wrong send, so it fails the whole send — definitively, and
    // recorded as such by the window's handler. Bounded by count and total bytes against a
    // serverless OOM.
    // A forward that needs the mailbox (files to stream, or words the store let go) and a host that
    // cannot read it refuses: the banner alone is the wrong send this path exists to prevent.
    const fwd = reservation.forward;
    if (fwd && (fwd.parts.length > 0 || fwd.words.kind === "mailbox") && !deps.openFetchAdapter) {
      throw forwardOriginalUnavailable();
    }
    if (reservation.forward && deps.openFetchAdapter) {
      await this.streamForwardOriginal(ctx, reservation.forward, msg, deps.openFetchAdapter, deps.log ?? defaultLog);
    }
  }

  /**
   * PROJECT THE SENT COPY INTO THE DATABASE NOW, instead of waiting for the mailbox re-read.
   * `ImapAdapter.send` has put it in Sent (or found the server's own copy), so the master holds it;
   * until this, the `messages` row waited a whole poll interval. A SEPARATE TRANSACTION, AFTER the
   * finalize: folding it in would put a MIME parse and five writes inside the transaction holding
   * the seq lock — and a projection failure would roll the finalize back, leaving `pending` for a
   * message ALREADY DELIVERED. A FAILURE IS LOGGED, NEVER THROWN: the mail is gone, and a 500 for a
   * successful send is worse than a row the worker writes next cycle anyway. `seq` stays the
   * FINALIZE's: the client drains after this response, so the row is in the next drain either way.
   */
  private async projectSentCopy(
    ctx: ServiceContext,
    mailboxId: string,
    appended: AppendedSent | undefined,
    deps: Pick<SendDeps, "resolveStorageCap" | "log">,
  ): Promise<void> {
    // No append to project. Not a failure and not logged: a spy adapter is the ordinary case in
    // tests, and an adapter that cannot say what it appended is covered by the Sent-folder watch.
    if (!appended) return;
    // The folder the copy went to is this mailbox's Sent: written down while none is recorded, before
    // the row, so a client never drains the copy ahead of the folder that makes it the person's own.
    try {
      await makeDrizzleRepo(ctx.db as never).fillMailboxSentFolder(ctx.accountId, mailboxId, appended.locator.folder);
    } catch (err) {
      (deps.log ?? defaultLog).warn("sent_folder_record_failed", { accountId: ctx.accountId, mailboxId, err });
    }
    try {
      // Resolved INSIDE the try: a cap read that fails costs this projection and nothing else —
      // the mail is delivered, the failure is the log line below, and the worker's Sent-folder
      // pass (metered through its own cap) writes the row on its next cycle. An undeclared host
      // REFUSES here rather than defaulting to unmetered — see `SendDeps.resolveStorageCap`.
      const resolve = deps.resolveStorageCap ?? (async () => {
        throw new ServiceError("server_error", 500, "no storage-cap policy is configured for this host");
      });
      const policy = await resolve(ctx);
      await recordSentMessage(appended, {
        accountId: ctx.accountId,
        mailboxId,
        ...(typeof policy === "object" ? policy : { storageCap: policy }),
        log: deps.log ?? defaultLog,
        // The read phase runs on the request's own handle, outside a transaction — the same shape
        // the worker's plan phase has.
        repo: makeDrizzleRepo(ctx.db as never) as RepoPort,
        withTx: (run) => asTx(ctx).transaction(
          // Carried from `ctx.db`: the transaction object has no dialect brand of its own, and the
          // routing writes this repository performs all compose locking statements.
          (tx) => run(makeDrizzleRepo(carryDialect(ctx.db, tx) as never) as SentTxRepo),
        ),
      });
    } catch (err) {
      (deps.log ?? defaultLog).warn("sent_record_failed", {
        accountId: ctx.accountId,
        mailboxId,
        err,
        reason: "the message WAS delivered and is in the Sent folder; only the local row is " +
          "late. The sync worker's Sent-folder pass writes it on its next cycle",
      });
    }
  }

  /**
   * SEND AGAIN, BEFORE ANY DIAL: the press's own key answers first; then the draft says what is
   * left to do — sent (answered from the earlier send), sending (refused, final), or held, whose
   * attempt the mirror is asked about and then reserved again under this key. Nothing here sends.
   */
  private async prepareAgain(
    ctx: ServiceContext, draftId: string, idempotencyKey: string, deps: SendDeps, input: SendInput,
  ): Promise<Reservation | { kind: "answered"; result: SendResult }> {
    if ((input.stagedAttachmentIds?.length ?? 0) > 0 || input.forwardOf || input.forwardParts !== undefined) {
      throw new ServiceError("validation_failed", 400, "a send again carries no staged files and no forward fields");
    }
    for (let look = 0; look < 2; look += 1) {
      const db = asTx(ctx);
      const [own] = await db.select().from(outboundSends)
        .where(and(eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.idempotencyKey, idempotencyKey)))
        .limit(1);
      const [d] = await db.select({ status: drafts.status, mailboxId: drafts.mailboxId }).from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
      if (own) return { kind: "existing", row: own, mailboxId: d?.mailboxId ?? "" };
      if (!d) throw new ServiceError("not_found", 404, "draft not found");
      if (d.status === "sent") return { kind: "answered", result: await this.answerSentDraft(ctx, draftId) };
      if (d.status === "sending") throw sendAgainInFlight();
      const held = d.status === "unverified" ? await this.heldAttemptOf(ctx, draftId) : null;
      if (!held) throw sendAgainNotHeld();
      // The mirror, no dial: a copy the account already holds was the earlier attempt delivered.
      const mirrored = await this.recheckUnverified(ctx, held, d.mailboxId, null);
      if (mirrored.status === "sent") {
        return {
          kind: "answered",
          result: {
            status: "sent", providerMessageId: held.mintedMessageId, draftId, seq: mirrored.seq,
            firstSend: firstSendFacts("sent", held.createdAt),
          },
        };
      }
      if (mirrored.by === "elsewhere") continue;
      try {
        return await this.reserve(ctx, draftId, idempotencyKey, deps, input, held);
      } catch (err) {
        if (!(err instanceof HeldMoved)) throw err;
      }
    }
    throw sendAgainNotHeld();
  }

  /** The draft's one open `unverified` attempt, or `null`. Account-scoped. */
  private async heldAttemptOf(ctx: ServiceContext, draftId: string): Promise<HeldAttempt | null> {
    const [held] = await asTx(ctx).select().from(outboundSends)
      .where(and(
        eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.draftId, draftId),
        eq(outboundSends.status, "unverified"), isNull(outboundSends.resolvedBy),
      ))
      .orderBy(desc(outboundSends.createdAt))
      .limit(1);
    return held ?? null;
  }

  /** Read both facts in one snapshot. A newer sending attempt must never inherit an older key's delivery. */
  private async sentDraftThrough(ctx: ServiceContext, draftId: string): Promise<number | undefined> {
    const [row] = await asTx(ctx).select({ through: accountSyncState.nextSeq }).from(drafts)
      .innerJoin(accountSyncState, eq(accountSyncState.accountId, drafts.accountId))
      .where(and(eq(drafts.accountId, ctx.accountId), eq(drafts.id, draftId), eq(drafts.status, "sent")));
    return row ? Number(row.through) : undefined;
  }

  /** A press about a draft already sent is answered from its delivery, as a settled key's replay is. */
  private async answerSentDraft(ctx: ServiceContext, draftId: string): Promise<SendResult> {
    const [s] = await asTx(ctx).select({
      providerMessageId: outboundSends.providerMessageId, sentAt: outboundSends.sentAt, createdAt: outboundSends.createdAt,
    }).from(outboundSends)
      .where(and(
        eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.draftId, draftId), eq(outboundSends.status, "sent"),
      ))
      .orderBy(desc(outboundSends.createdAt))
      .limit(1);
    return {
      status: "sent", providerMessageId: s?.providerMessageId ?? null, draftId, seq: null,
      sentDraftThrough: await this.sentDraftThrough(ctx, draftId),
      firstSend: firstSendFacts("sent", s?.sentAt ?? s?.createdAt ?? ctx.now()),
    };
  }

  /**
   * The RESERVE tx (short, NO network). Loads the account-scoped draft (404), mints
   * the Message-ID from the mailbox identity, and reserves `(accountId,
   * idempotencyKey)`. A DO-NOTHING conflict means the key already exists → return
   * the locked existing row for the caller to branch on. A fresh insert is only
   * allowed for a `draft`-status draft with recipients; the draft is flipped to
   * `sending` and a `draft` change is emitted. Throwing here rolls the reservation
   * back, so an invalid draft never leaves an orphan `pending` row.
   */
  private async reserve(
    ctx: ServiceContext, draftId: string, idempotencyKey: string, deps: SendDeps, input: SendInput,
    /** Send again: the held attempt whose Message-ID and claim this reservation takes over. */
    held?: HeldAttempt,
  ): Promise<Reservation> {
    const inlineTotal = (input.attachments ?? []).reduce((n, a) => n + a.content.byteLength, 0);
    // STAGED REFERENCES: WHAT THEY WEIGH, BEFORE ANYTHING IS TRANSFERRED. Outside the
    // transaction, deliberately: it is a second query and the reserve tx holds `FOR UPDATE` on
    // the draft row — and it is the ONLY place the total can be refused cheaply; after the
    // reservation the bytes must be pulled to be measured, and a caller that can make this
    // process download an arbitrary amount it then throws away is a cost hole. The numbers are
    // the client's own mint-time declarations and are treated as such: they bound what we are
    // WILLING to fetch; `fetch` re-measures, and a body larger than its ticket never reaches the
    // transport. DEDUPED HERE TOO — it must be the same list `send` will fetch, or the refused
    // total is not the pulled total; summing per OCCURRENCE would let a repeated one-byte ticket
    // inflate the total until the cap fired on bytes nobody transfers twice.
    const stagedIds = dedupeStagedIds(input.stagedAttachmentIds);
    let stagedTotal = 0;
    /**
     * THE STAGED HALF OF THE FINGERPRINT MANIFEST, collected here because this is the only place
     * the facts exist — `declare` runs once, outside the transaction, and nothing downstream
     * re-reads it. Metadata only: see {@link StagedAttachmentSource.declare} for why the ticket ID
     * cannot be the identity and why the bytes are not reachable from inside the reserve tx.
     */
    const stagedManifest: Array<{ filename: string; contentType: string; sizeBytes: number; contentSha256: string | null }> = [];
    /**
     * A STAGED-REFERENCE PROBLEM, HELD RATHER THAN THROWN — an idempotent REPLAY must not be
     * turned into an error by it. The refusals are about the tickets a client named, and a
     * same-key retry that reaches the CONFLICT branch is not asking to send anything: it is
     * asking what happened last time. Thrown here, an expired ticket would answer "your upload
     * expired" to a replay of a send that SUCCEEDED — the worst ending on this path. So the fault
     * is carried into the transaction and raised beside the disabled-mailbox check, AFTER the
     * conflict branch has returned. `stagedTotal` stays 0 when a fault is held, so the cap check
     * cannot fire a spurious 413 off a partial sum and mask the real answer.
     */
    let stagedFault: ServiceError | null = null;
    let stagedUntil: Date | null = null;
    if (stagedIds.length > 0) {
      if (!deps.stagedAttachments) {
        // A host with no staging capability was handed staged references. Refuse — sending the
        // message without its attachments would be a wrong send, and this is the shape the
        // standalone door would take if anything ever asked it to stage.
        stagedFault = new ServiceError(
          "validation_failed", 400,
          "this server does not accept staged attachments",
        );
      } else {
        const facts = await deps.stagedAttachments.declare(ctx.accountId, stagedIds);
        const byId = new Map(facts.map((f) => [f.id, f]));
        const now = ctx.now();
        for (const id of stagedIds) {
          const f = byId.get(id);
          // ONE ANSWER for "not yours" and "never existed" — the lookup is account-scoped, so a
          // foreign id is simply absent, and distinguishing the two would make this an oracle for
          // whether an id exists in another account.
          if (!f) {
            stagedFault = new ServiceError("not_found", 404, "an uploaded attachment was not found");
            break;
          }
          if (f.expiresAt.getTime() <= now.getTime()) {
            stagedFault = new ServiceError(
              "conflict", 409,
              "an uploaded attachment has expired. Attach the file again and resend.",
            );
            break;
          }
          stagedTotal += f.sizeBytes;
          stagedManifest.push({ filename: f.filename, contentType: f.contentType, sizeBytes: f.sizeBytes, contentSha256: f.contentSha256 ?? null });
        }
        // Both are cleared together: a held fault means this list is INCOMPLETE, and an incomplete
        // manifest must never become a fingerprint. It cannot anyway — `stagedFault` is thrown
        // above the claim — but a half-filled list left lying around is the kind of thing a later
        // reader moves a line past.
        if (stagedFault) { stagedTotal = 0; stagedManifest.length = 0; }
        else stagedUntil = new Date(Math.min(...facts.map((f) => f.expiresAt.getTime())));
      }
    }
    const attachTotal = inlineTotal + stagedTotal;
    return withAccountTx(ctx, async (tx): Promise<Reservation> => {
      // `FOR UPDATE`, because this read decides the SENDING IDENTITY. The draft's `mailboxId` is
      // PATCHable while the row is a draft, and a plain read-committed SELECT does not wait for a
      // concurrent move's row lock — it reads the pre-move snapshot, so the envelope, the minted
      // Message-ID and the SMTP dial would all be the OLD identity's while the row commits the
      // new one. The lock serializes the two writers: reserve waits and reads what the move
      // committed, or wins and flips to `sending`, at which point the move's own status predicate
      // refuses. Measured — `draft-move-race.pg.test.ts` watched the plain SELECT dial the
      // pre-move mailbox. Safe to WAIT on here (unlike the finalize's doorbell): nothing has been
      // sent yet and every other holder is a short CRUD transaction.
      const [d] = await dialect(ctx.db).forUpdate(tx.select().from(drafts)
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId)))
        .limit(1));
      if (!d) throw new ServiceError("not_found", 404, "draft not found");

      // THE DRAFT'S FILES ON THE SERVER, against the ones the press saw. A problem is HELD like a staged one above, so that
      // the replay of a send that went is answered with that send: its files are gone by then.
      let draftFilesFault: ServiceError | null = null;
      let serverFiles: HeldDraftFile[] = [];
      if (input.seenFiles !== undefined) {
        const named = await namedDraftFiles(
          tx, ctx.accountId, draftId, input.seenFiles, ctx.now(), [...inlineFilesOf(input), ...stagedManifest],
        );
        if (named === null) draftFilesFault = draftFilesChanged();
        else if (named.length > 0 && !deps.draftFiles) {
          draftFilesFault = new ServiceError("validation_failed", 400, "this server keeps no files of drafts");
        } else serverFiles = named;
      } else {
        draftFilesFault = await refuseUncarried(tx, ctx.accountId, draftId, ctx.now(), () => [...inlineFilesOf(input), ...stagedManifest]);
      }

      const [mb] = await tx.select({
        address: mailboxes.address, status: mailboxes.status, displayName: mailboxes.displayName,
        smtpMaxSizeBytes: mailboxes.smtpMaxSizeBytes,
      }).from(mailboxes)
        .where(eq(mailboxes.id, d.mailboxId)).limit(1);

      // THE ATTACHMENT CAP, refused BEFORE the reservation commits. Enforced on the decoded bytes
      // (the route already rejected an oversize body); this is the product rule the compose
      // surface states. It throws INSIDE the transaction, rolling it back — nothing is reserved
      // and no draft leaves `draft`. It reads the mailbox row, which is why it sits here rather
      // than ahead of the transaction: the ceiling is per-mailbox now (`effectiveAttachmentCap`),
      // the SMALLER of the host's limit and what this mailbox's submission server announced. The
      // reorder costs one thing worth naming: a send over the cap on a nonexistent draft answers
      // 404 rather than 413 — the more truthful answer. The surface is `sendSurfaceFor`'s, not
      // `deps`' directly: staged bytes did not ride this host's request body.
      const cap = effectiveAttachmentCap(
        sendSurfaceFor(deps.surfaceMaxTotalBytes, input),
        mb?.smtpMaxSizeBytes ?? null,
      );
      if (attachTotal > cap) {
        throw new ServiceError(
          "payload_too_large", 413,
          `attachments total ${attachTotal} bytes; the limit is ${cap}`,
        );
      }
      // The draft's own files rode no request, so the host's limit says nothing about them: together with the rest they are
      // held to what the mailbox takes.
      if (serverFiles.length > 0) {
        const all = attachTotal + serverFiles.reduce((n, f) => n + f.sizeBytes, 0);
        const letter = effectiveAttachmentCap(null, mb?.smtpMaxSizeBytes ?? null);
        const count = serverFiles.length + (input.attachments?.length ?? 0) + stagedIds.length;
        if (all > letter || count > SEND_MAX_ATTACHMENT_PARTS) {
          throw new ServiceError("payload_too_large", 413, `${count} attachments total ${all} bytes; the limit is ${SEND_MAX_ATTACHMENT_PARTS} and ${letter}`);
        }
      }
      const fingerprintOf = (): string => contentFingerprintOf(d, input, [...inlineFilesOf(input), ...serverFiles]);

      let mintedMessageId = held ? held.mintedMessageId : mintMessageId(domainOf(mb?.address));
      let reservedAt = ctx.now();

      const inserted = await tx.insert(outboundSends).values({
        accountId: ctx.accountId,
        idempotencyKey,
        draftId,
        mintedMessageId,
        status: "pending",
        // Mail 0162: nothing offered yet; `markOffered` commits `offered` before the first SMTP traffic.
        offerState: "unoffered",
        ...(held ? { retryRefusal: EARLIER_UNVERIFIED } : {}),
        createdAt: reservedAt,
      })
        .onConflictDoNothing({ target: [outboundSends.accountId, outboundSends.idempotencyKey] })
        .returning({ id: outboundSends.id });

      /* THE ROW THIS PRESS SENDS UNDER: the fresh reservation, or the key's own failed attempt
         re-armed for its replay — the same row, key and Message-ID, one more attempt. */
      let sendId: string;
      let attempt = 1;
      if (inserted.length === 0) {
        // CONFLICT: this key was reserved before. Lock the row and branch on it.
        const [existing] = await dialect(ctx.db).forUpdate(tx.select().from(outboundSends)
          .where(and(eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.idempotencyKey, idempotencyKey)))
          .limit(1));
        if (!existing) throw new ServiceError("internal", 500, "reservation vanished");
        const rearmed = held ? null : await this.rearm(tx, ctx, existing, d, draftId, stagedIds, fingerprintOf);
        if (rearmed === null) return { kind: "existing", row: existing, mailboxId: d.mailboxId };
        sendId = existing.id;
        mintedMessageId = existing.mintedMessageId;
        reservedAt = existing.createdAt;
        attempt = rearmed;
      } else {
        sendId = inserted[0]!.id;
      }

      // A DISABLED MAILBOX REFUSES HERE, AND THE ROLLBACK IS THE POINT. It used to be refused by
      // accident: `MailboxService.delete` also deletes credentials, so `makeSendAdapter` threw —
      // AFTER the reservation committed, leaving the draft stuck and a same-key retry walking to
      // `unverified`. The other three disable paths (billing downgrade, the organizer lease, a
      // plain PATCH) LEAVE CREDENTIALS IN PLACE, so the mail was genuinely sent from a mailbox
      // the account no longer holds — for those this is the only refusal. AFTER THE INSERT: above
      // it, the CONFLICT branch — idempotent REPLAY — would be told `mailbox_disabled` instead of
      // its stored `sent` result; a throw here rolls the INSERT back too. ONLY `'disabled'`:
      // `'error'` is the worker's IMAP verdict, SMTP a different transport. THE HELD STAGED FAULT
      // is raised here for the identical reason.
      if (stagedFault) throw stagedFault;
      if (draftFilesFault) throw draftFilesFault;

      /**
       * THE ROW IS STILL THE ONE THIS PRESS WAS COMPOSED AGAINST. A second window's delayed
       * autosave can commit between the final save and this request, and everything below reads
       * the ROW — so the press delivered that window's words to its recipients and reported
       * success. Refused, never sent with a warning: the author reviews it and presses again.
       *
       * ABOVE the other new-reservation preconditions, which are all computed FROM the row and
       * would otherwise answer about content the caller never saw. BELOW the insert, so an
       * idempotent replay of a settled send gets its stored outcome rather than this.
       */
      requireDraftContentRevision(d, input.ifContentRevision);
      requireSenderName(mb?.displayName, input.ifSenderName);
      // AN APPOINTMENT LEAVES UNDER THE NAME ITS SCREEN SHOWED; every other send under the mailbox's own.
      const appointed = appointedName(d, idempotencyKey);
      const senderName = appointed === undefined ? mb?.displayName ?? null : appointed;
      // AND DATES THE LETTER IT QUOTES ON THE CLOCK IT WAS MADE ON; a send that states its own clock keeps that one.
      const clock = { ...appointedClock(d, idempotencyKey), ...(input.forwardZone ? { zone: input.forwardZone } : {}),
        ...(input.forwardLocale ? { locale: input.forwardLocale } : {}) };

      /* THE FORWARD THIS SEND CARRIES: the request's, else the row's, so a forward kept
         as a draft leaves with its original whichever client sends it, and every reader below —
         the thread parent, the no_forward gate, the quote, the fingerprint — reads this one value.
         A request naming another original than the row holds is refused: one is not on screen. */
      if (input.forwardOf && d.forwardOfMessageId && input.forwardOf !== d.forwardOfMessageId) {
        throw new ServiceError(
          "forward_mismatch", 409,
          "This draft forwards a different message. Reopen it and send it again.",
        );
      }
      const forwardOf = input.forwardOf ?? d.forwardOfMessageId ?? null;
      // AN INVITATION'S ANSWER leaves only with its calendar part, and only as it was made.
      const answerRefusal = answerEnvelopeRefusal(d, mb?.address, input.calendar);
      if (answerRefusal !== null) throw answerRefusal;

      // THE RECIPIENT CAP, with the other NEW-RESERVATION preconditions. The three lists are on
      // the row this transaction already locked, so the total costs nothing — and this is the
      // first moment all three exist together: a partial update names one field and cannot know
      // the other two. See `SEND_MAX_RECIPIENTS` for why the per-message total lives here and the
      // per-field one at the draft write. BELOW THE INSERT, for the reason the two checks above
      // give in full: the CONFLICT branch returns before reaching here, and that branch is
      // idempotent REPLAY — placed above, this would answer 413 to a client retrying its key
      // after a send that SUCCEEDED. The position matches the disabled-mailbox check's and costs
      // nothing: a throw anywhere in this callback rolls the INSERT back.
      const recipientCount = ((d.to as EmailAddress[] | null) ?? []).length
        + ((d.cc as EmailAddress[] | null) ?? []).length
        + ((d.bcc as EmailAddress[] | null) ?? []).length;
      if (recipientCount > SEND_MAX_RECIPIENTS) {
        throw new ServiceError(
          "payload_too_large", 413,
          `this message names ${recipientCount} recipients across To, Cc and Bcc; ` +
            `the limit is ${SEND_MAX_RECIPIENTS} — send it in batches`,
        );
      }


      if (mb?.status === "disabled") {
        throw new ServiceError(
          "mailbox_disabled", 409,
          SEND_MAILBOX_DISABLED_SENTENCE,
        );
      }

      // NEW reservation. Only a fresh `draft` with recipients may be sent; a draft
      // already `sending`/`sent`/`unverified` cannot be re-sent under a NEW key.
      if (held && d.status !== "unverified") throw new HeldMoved();
      if (!held && d.status !== "draft") {
        throw new ServiceError("conflict", 409, `draft cannot be sent from status '${d.status}'`);
      }
      const to = (d.to as EmailAddress[]) ?? [];
      const cc = (d.cc as EmailAddress[]) ?? [];
      const bcc = (d.bcc as EmailAddress[]) ?? [];
      // A draft with recipients ONLY in Cc/Bcc is still a real send — the "no recipients" refusal is
      // about the envelope being empty, not about To specifically. So the guard counts everyone who
      // will receive the mail, which is exactly the set the RCPT list is built from below.
      if (to.length + cc.length + bcc.length === 0) {
        throw new ServiceError("validation_failed", 400, "draft has no recipients");
      }

      // RFC 5322 §3.6.4: References is a CHAIN, not a pointer. This used to send `references:
      // inReplyTo` — the parent alone; a recipient whose client threads on the LEFTMOST reference
      // then anchors our reply mid-chain and mints a SECOND conversation, and our own ingest keys
      // on the leftmost entry (`threads.rootMessageIdHeader`). ROOT+PARENT, not the full chain:
      // the arriving `References` is not stored, so the root anchors and the parent places; the
      // middle is informational (persisting `References` at ingest would complete this).
      // A FORWARD threads the same way, off the message it forwards — the original's Message-ID
      // is the parent, its thread root leads the chain — as every mainstream client does; without
      // it the forward leaves as its own conversation and a recipient's reply lands beside the
      // original. One parent lookup serves both, so the two can never mint different chains.
      let inReplyTo: string | undefined;
      let references: string | undefined;
      const threadParentId = d.inReplyToMessageId ?? forwardOf;
      if (threadParentId) {
        const [parent] = await tx
          .select({ h: messages.messageIdHeader, root: threads.rootMessageIdHeader })
          .from(messages)
          .leftJoin(threads, eq(threads.id, messages.threadId))
          .where(and(eq(messages.id, threadParentId), eq(messages.accountId, ctx.accountId)))
          .limit(1);
        inReplyTo = parent?.h ?? undefined;
        if (inReplyTo) {
          // Ordered oldest-first, as the header requires, and de-duplicated: a reply to the
          // root itself would otherwise repeat one id twice.
          const chain = parent?.root && parent.root !== inReplyTo ? [parent.root, inReplyTo] : [inReplyTo];
          references = chain.join(" ");
        }
      }

      // The saved draft already carries its recipient formatting and plain-text alternative.
      const draftHtml = d.html && d.rationale !== null ? repairLegacyDraftHtml(d.html, d.body) : d.html;
      const delivery = draftHtml ? prepareOutboundDelivery(draftHtml, d.body) : null;
      const html = delivery?.html ?? null;
      const text = delivery?.text ?? d.body;

      let replyBody: ReturnType<typeof composeReply> | undefined;
      if (d.inReplyToMessageId && !forwardOf && !input.calendar && !hasEditedQuotedHistory(d.html)) {
        // A readdressed reply may reach new people. Quote only to the original's visible audience.
        // Whom the original asked to answer (its Reply-To) is its audience too, as is each of its authors.
        const [asked] = await tx.select({
          from: dialect(ctx.db).jsonGet(messageBodies.headers, "from").as("asked_from"),
          replyTo: dialect(ctx.db).jsonGet(messageBodies.headers, "reply-to").as("asked_reply_to"),
        }).from(messageBodies)
          .where(and(eq(messageBodies.messageId, d.inReplyToMessageId), eq(messageBodies.accountId, ctx.accountId))).limit(1);
        const recipients = new Set([...to, ...cc, ...bcc].map((person) => person.address.toLowerCase()));
        for (const people of [headerPeople(asked?.from), headerPeople(asked?.replyTo)]) {
          for (const person of people ?? []) recipients.delete(person.address);
        }
        const audience = [...recipients].map((address) => or(
          sql`lower(${messages.fromAddress}) = ${address}`,
          dialect(ctx.db).search.recipient({ accountId: ctx.accountId, address, message: sql`${messages}` }),
        ));
        const [original] = await tx.select({
          fromAddress: messages.fromAddress, fromName: messages.fromName, date: messages.date,
          text: messageBodies.text, html: messageBodies.html, locale: accountSettings.locale,
        }).from(messages)
          .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
          .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
          .where(and(
            eq(messages.id, d.inReplyToMessageId), eq(messages.accountId, ctx.accountId),
            isNull(messages.deletedAt), eq(messages.noForward, false), isNull(messageBodies.withheldReason),
            ...audience,
          )).limit(1);
        if (original) {
          const words = (original.text?.trim() || (original.html ? htmlToPlainText(sanitizeQuotedHtml(original.html, new Set())) : ""))
            .replace(/\r\n?/g, "\n").trim();
          if (words) replyBody = composeReply({ text, html }, original, words, clock.zone);
        }
      }

      // ── FORWARD: THE ORIGINAL IS QUOTED SERVER-SIDE, AND A no_forward ONE IS REFUSED ────────
      //
      // The client sent only `forwardOf`. Here — where the body is assembled and nothing the
      // browser said is trusted — the original is read, the `no_forward` gate is enforced (a
      // sensitive body must never leave through a quote block), and the quoted original is folded
      // into the outgoing text/html. Its attachments are collected as metadata and STREAMED later,
      // outside this tx, because fetching bytes is IMAP network and a reservation tx opens none.
      // `messageId` rides along so the fetch can re-read this row's locator if the one captured
      // here goes stale before the bytes are pulled — see `streamForwardOriginal`.
      let forward: ForwardSource | undefined;
      let fwdBody: { text: string; html?: string } | undefined;
      /**
       * IS THERE A NOTE ABOVE THE QUOTE? — one answer, used by both parts.
       *
       * A forward may be sent with no message of its own, so this decides whether the outgoing
       * mail has TWO things in it or one. Judged on the plain body in both arms deliberately: the
       * html half of a rich draft is derived from this same text at write time
       * (`DraftsService.richBody`), and asking the markup separately is how the text part and the
       * html part come to disagree about whether the reader wrote anything.
       */
      const blankNote = d.body.trim().length === 0;
      if (forwardOf) {
        const [orig] = await tx.select({
          id: messages.id, mailboxId: messages.mailboxId, noForward: messages.noForward,
          subject: messages.subject, fromAddress: messages.fromAddress, fromName: messages.fromName, date: messages.date,
          locator: messages.nativeLocator,
        }).from(messages)
          .where(and(eq(messages.id, forwardOf), eq(messages.accountId, ctx.accountId)))
          .limit(1);
        if (!orig) throw new ServiceError("not_found", 404, "the message to forward was not found");
        // THE SENSITIVE-LEAK GATE. A `no_forward` message (an OTP, a reset link) is forwarded only
        // after the person confirmed it: the client asks once, naming why it was flagged, and sends
        // `forwardConfirmed`. An unconfirmed forward (an older client, a stray request) is refused.
        if (orig.noForward && input.forwardConfirmed !== true) {
          throw new ServiceError("forbidden", 403, "This message can't be forwarded — it contains sensitive content.");
        }
        // scoped-by: orig was loaded by (id, accountId) earlier in this send
        const [body] = await tx.select({
          text: messageBodies.text, html: messageBodies.html, withheld: messageBodies.withheldReason,
        }).from(messageBodies).where(eq(messageBodies.messageId, orig.id)).limit(1);
        // The original's attachment parts — metadata only; bytes stream at send. Capped so a huge
        // forward cannot OOM the serverless function (the same bound `download-all` needs), and
        // IN THE LETTER'S OWN ORDER, which is load-bearing beyond what a person reads: `AttachmentsService
        // .listForMessage` orders the same way, and the client's optimistic sent copy projects a
        // forward's inherited parts as the first `FORWARD_MAX_PARTS` of that list, so the cap is cut
        // from the ordered rows, or the projection would name a file the recipient never got while
        // omitting one they did.
        // scoped-by: orig was loaded by (id, accountId) earlier in this send
        const attRows = inLetterOrder(await tx.select({
          id: attachments.id, contentSha256: attachments.contentSha256,
          filename: attachments.filename, contentType: attachments.contentType,
          partId: attachments.partId, contentId: attachments.contentId, inline: attachments.inline,
        }).from(attachments).where(eq(attachments.messageId, orig.id))).slice(0, FORWARD_MAX_PARTS);
        // THE ORIGINAL IS WHAT ITS MAILBOX HOLDS: refused only when neither its words nor its files
        // can be read. Stored words or at least one part forward from the store; a body the store let
        // go (`storage_cap`, `junk_filed`) has its words read from the mailbox at send. No body row,
        // `expunged`, `too_large`, and nothing at all refuse here, before any byte leaves.
        const banner = { from: namedSender(orig), date: orig.date, subject: orig.subject };
        const hasWords = !!body && ((body.text ?? "").trim() !== "" || (body.html ?? "").trim() !== "");
        const loadable = !!body && body.withheld === null && (hasWords || attRows.length > 0);
        const fromMailbox = !!body && (body.withheld === "storage_cap" || body.withheld === "junk_filed");
        if (!loadable && !fromMailbox) {
          throw new ServiceError(
            "forward_original_unavailable", 409,
            "The original could not be loaded, so it was not forwarded.",
          );
        }
        /* THE PARTS THE PERSON KEPT, chosen only among this original's rows (never by id alone,
           which would name another account's file); the checks above ran on every row. */
        let sentRows = attRows;
        const kept = forwardPartsOf(d, input);
        if (kept !== undefined) {
          const want = [...new Set(kept)];
          // scoped-by: orig was loaded by (id, accountId) earlier in this send
          sentRows = want.length === 0 ? [] : inLetterOrder(await tx.select({
            id: attachments.id, contentSha256: attachments.contentSha256,
            filename: attachments.filename, contentType: attachments.contentType,
            partId: attachments.partId, contentId: attachments.contentId, inline: attachments.inline,
          }).from(attachments).where(and(eq(attachments.messageId, orig.id), inArray(attachments.id, want)))
            .limit(FORWARD_MAX_PARTS));
          if (sentRows.length !== want.length) throw forwardPartsChanged();
        }
        // An edited quote is stored with the draft body. The original was still checked above,
        // and every inherited file follows the ordinary streaming path.
        const editedHistory = hasEditedQuotedHistory(d.html);
        const words: ForwardWords = loadable || editedHistory
          ? { kind: "stored" }
          : { kind: "mailbox", banner, clock, note: text, noteHtml: html, blankNote };
        if (loadable && !editedHistory) {
          fwdBody = composeForward(
            { text, html, blank: blankNote }, banner, body!.text ?? "", body!.html ?? null, clock, inlineCids(sentRows),
          );
        }
        forward = {
          words,
          mailboxId: orig.mailboxId,
          messageId: orig.id,
          locator: orig.locator as NativeLocator,
          parts: sentRows.map((a) => ({
            id: a.id,
            contentSha256: a.contentSha256,
            partId: a.partId,
            filename: a.filename ?? "attachment",
            contentType: a.contentType,
            contentId: a.contentId,
            inline: a.inline,
          })),
        };
      }

      // ── CC IS A HEADER, BCC IS ENVELOPE-ONLY, AND THIS IS WHERE THE DIFFERENCE IS SET ──────
      //
      // `cc` and `bcc` are both handed to nodemailer (in `imap.ts#send`), which flattens
      // to+cc+bcc into the SMTP RCPT list — so every bcc recipient is DELIVERED. What keeps bcc
      // off the wire's headers is nodemailer's default `keepBcc: false`: a `Cc:` header is written
      // into the delivered message and the Sent-folder copy, a `Bcc:` header is written into
      // NEITHER. That is the whole correctness property of a Bcc, and it lives one layer down at
      // the MIME builder rather than here — this function only decides WHO is copied, not which of
      // them is visible. Empty arrays are omitted so a plain send builds the exact same options it
      // always did. The Cc/Bcc round-trip test mutation-watches the invariant.
      const msg: OutboundMessage = {
        from: outboundAddress({ name: senderName, address: mb?.address ?? "" }),
        to: to.map(outboundAddress),
        ...(cc.length ? { cc: cc.map(outboundAddress) } : {}),
        ...(bcc.length ? { bcc: bcc.map(outboundAddress) } : {}),
        subject: d.subject,
        // The user's text, then the quoted original on a forward whose words the store holds
        // (`composeForward`), or the original of a reply. A forward whose words are read
        // from the mailbox starts with the note and adds its original after the reservation.
        ...(fwdBody ?? replyBody ?? { text, ...(html ? { html } : {}) }),
        messageId: mintedMessageId,
        ...(inReplyTo && threadHeadersFit(input.calendar, inReplyTo, references) ? { inReplyTo, references } : {}),
        // Attachments arrive on the request. The same outbound message supplies the
        // SMTP submission and the Sent copy, and the draft reservation holds no file bytes.
        ...(input.attachments && input.attachments.length ? { attachments: input.attachments } : {}),
        ...(input.calendar ? { calendar: { method: input.calendar.method, text: input.calendar.text } } : {}),
      };

      // THE ACCOUNT'S CLAIM ON THIS CONTENT — LAST, IMMEDIATELY BEFORE THE FLIP; the duplicate
      // defence that does not depend on the client keeping its key. Here for two reasons: the
      // digest is computed from a FULLY VALIDATED row, so a refused draft never leaves a claim
      // behind; and the row lock is held for the shortest span. BELOW THE CONFLICT BRANCH: that
      // branch is idempotent REPLAY — a client retrying its key after a success is handed the
      // stored result. A SEND CARRYING STAGED FILES IS NOT COVERED: staged bytes cannot be seen
      // from this transaction, metadata is not an identity (measured: a one-byte correction kept
      // name/type/size and never left), and ticket ids always differ on a re-stage — a claim
      // keyed on them never matches. Excluded, explicitly; the durable key and the draft-status
      // refusal remain.
      /** The flip every new attempt's reservation ends with: the draft to `sending`, its change recorded. */
      const flip = async (claimed: boolean): Promise<Reservation> => {
        checkBackgroundWrite("send_draft", await tx.update(drafts).set({ status: "sending", updatedAt: ctx.now() })
          .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).returning({ one: sql`1` }));
        const seq = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
        });
        return {
          kind: "new", sendId, mintedMessageId, mailboxId: d.mailboxId, msg,
          seq: Number(seq), ...(forward ? { forward } : {}), attempt, reservedAt, claimed,
          ...(d.forwardSources?.length ? { forwardSources: d.forwardSources } : {}),
          ...(stagedUntil !== null ? { staged: { ids: stagedIds, until: stagedUntil } } : {}),
          draftFiles: serverFiles,
        };
      };
      if (held) {
        // SEND AGAIN: the held attempt's claim on these words, inline file digests included, or
        // nothing. Locked draft, then claim, then the held row (`DraftsService.resolve`'s order);
        // the claim moves to this press and the held row is closed as resent, both or neither.
        const [claim] = await dialect(ctx.db).forUpdate(tx.select({
          id: outboundSendFingerprints.id, sendId: outboundSendFingerprints.sendId,
        }).from(outboundSendFingerprints)
          .where(and(
            eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.mailboxId, d.mailboxId),
            eq(outboundSendFingerprints.fingerprint, fingerprintOf()),
          ))
          .limit(1));
        if (claim?.sendId !== held.id) throw sendAgainChanged();
        checkBackgroundWrite("send_claim", await tx.update(outboundSendFingerprints).set({ sendId, createdAt: reservedAt })
          .where(and(eq(outboundSendFingerprints.id, claim.id), eq(outboundSendFingerprints.accountId, ctx.accountId))).returning({ one: sql`1` }));
        const closed = await tx.update(outboundSends).set({ resolvedBy: "resent", resolvedAt: reservedAt })
          .where(and(
            eq(outboundSends.id, held.id), eq(outboundSends.accountId, ctx.accountId),
            eq(outboundSends.status, "unverified"), isNull(outboundSends.resolvedBy),
          ))
          .returning({ id: outboundSends.id });
        if (closed.length === 0) throw new HeldMoved();
        const r = await flip(true);
        return r.kind === "new" ? { ...r, again: { heldAt: held.createdAt } } : r;
      }
      if (stagedIds.length > 0) return flip(false);
      // A RE-ARMED SEND ALREADY HOLDS ITS CLAIM — `rearm` proved the claim on these words names this
      // row — so only a fresh reservation takes one.
      if (attempt > 1) return flip(true);

      const fingerprint = fingerprintOf();
      const claimNow = ctx.now();
      const claimed = await tx.insert(outboundSendFingerprints).values({
        accountId: ctx.accountId, mailboxId: d.mailboxId, fingerprint,
        sendId, createdAt: claimNow,
      })
        .onConflictDoNothing({
          target: [
            outboundSendFingerprints.accountId,
            outboundSendFingerprints.mailboxId,
            outboundSendFingerprints.fingerprint,
          ],
        })
        .returning({ id: outboundSendFingerprints.id });

      if (claimed.length === 0) {
        // A CLAIM ALREADY STANDS, AND THIS IS WHERE THE RACE IS ARBITRATED BY THE DATABASE.
        //
        // `ON CONFLICT DO NOTHING` does not fail fast against an UNCOMMITTED conflicting row: it
        // BLOCKS on the index until that transaction ends, and then does nothing if it committed
        // or inserts if it aborted. So reaching this line means a committed claim exists — two
        // simultaneous sends of one message cannot both get here, and the loser is decided by
        // Postgres rather than by a read-then-write nothing serializes.
        const [held] = await dialect(ctx.db).forUpdate(
          tx.select().from(outboundSendFingerprints)
            .where(and(
              eq(outboundSendFingerprints.accountId, ctx.accountId),
              eq(outboundSendFingerprints.mailboxId, d.mailboxId),
              eq(outboundSendFingerprints.fingerprint, fingerprint),
            ))
            .limit(1));
        if (!held) {
          // The claim was deleted between the blocked INSERT and this read. The maintenance prune
          // is the only thing that deletes one, so this is the 24-hour sweep landing in the
          // microseconds between two statements. Take the claim now rather than refusing a send
          // over a row that no longer exists.
          const retook = await tx.insert(outboundSendFingerprints).values({
            accountId: ctx.accountId, mailboxId: d.mailboxId, fingerprint,
            sendId, createdAt: claimNow,
          })
            .onConflictDoNothing({
              target: [
                outboundSendFingerprints.accountId,
                outboundSendFingerprints.mailboxId,
                outboundSendFingerprints.fingerprint,
              ],
            })
            .returning({ id: outboundSendFingerprints.id });
          if (retook.length === 0) {
            throw new ServiceError("internal", 500, "the content claim could not be taken");
          }
        } else {
          // `sent_at` rides this SAME read, in the same statement and the same transaction: the
          // refusal below has to name an instant, and this is the only column that holds one. See
          // the block at the throw for why the claim's own stamp is not that instant.
          // scoped-by: held is the fingerprint row claimed earlier in this transaction for this content
          const [prior] = await tx.select({
            status: outboundSends.status, sentAt: outboundSends.sentAt,
          })
            .from(outboundSends).where(eq(outboundSends.id, held.sendId)).limit(1);
          const priorStatus = prior?.status ?? "pending";
          // TWO WAYS A STANDING CLAIM IS RECLAIMED, AND THE SECOND IS NOT AN OPTIMISATION. AGE —
          // the window has passed, so these are two intents rather than one; compared against the
          // REQUEST CLOCK and never left to the prune (the standalone engine has no maintenance
          // pass, so prune-based expiry would be infinite on every desktop). FAILED — the
          // reservation this claim names ended in a DEFINITE NON-DELIVERY: the draft is back at
          // `draft` and the person must be able to press Send again on the same unedited text;
          // without this arm the ordinary "the mail server was down, try again" retry would be
          // broken by the guard meant to protect it. Terminal `sent` and `unverified` do NOT
          // reclaim: something may be in the recipient's inbox.
          const stale = claimNow.getTime() - held.createdAt.getTime() >= SEND_DUPLICATE_WINDOW_MS;
          if (!stale && priorStatus !== "failed") {
            // RETRYABLE ONLY WHILE THE FIRST ATTEMPT IS UNSETTLED. `sent`/`unverified` are
            // terminal — something may be in the recipient's inbox; `pending` is NOT an outcome,
            // and treating it as terminal loses a message: A stalls, B retries and is refused
            // with `pending`, B stops asking, A then fails BEFORE submission — nothing delivered.
            // Retryable under the same key: A `failed` ⇒ the claim reclaims and B SENDS; A
            // terminal ⇒ terminal refusal; A running ⇒ pending again. A WAIT IS ONLY HONEST WHILE
            // THE FIRST ATTEMPT COULD STILL BE RUNNING — bounded by `SEND_STALE_AFTER_MS`: a
            // queued wait outliving the window is admitted after the reclaim and delivers twice
            // with nobody pressing Send. A person pressing again after the hour is a fresh key;
            // this closes the automatic path only.
            const claimAgeMs = claimNow.getTime() - held.createdAt.getTime();
            const stillRunning = priorStatus === "pending" && claimAgeMs < SEND_STALE_AFTER_MS;
            // WHICH INSTANT THIS REFUSAL NAMES, AND WHY IT IS NOT THE CLAIM'S. The time is the
            // one thing a person can act on — they go look in Sent — so it must be the delivery's
            // instant. `held.createdAt` is the WINDOW's clock, restamped at every re-point: the
            // age of an intent. `outbound_sends.sent_at` is the delivery's. They come apart on an
            // ordinary ending: `adapter.send` throws, the reservation stays `pending`,
            // verify-by-Sent settles it later — a press reserved at 09:00 and confirmed at 09:50
            // answered "already sent at 09:00". The gap is bounded by the window. BOTH HALVES
            // MOVE TOGETHER — the sentence and `firstSend.at`. A NULL `sent_at` on a `sent` row
            // should not happen (`finalizeSent` writes both in one statement); if one appears,
            // the claim's stamp is the fallback.
            const firstSendAt = priorStatus === "sent"
              ? (prior?.sentAt ?? held.createdAt)
              : held.createdAt;
            throw new ServiceError(
              "duplicate_send", 409,
              duplicateSendSentence(priorStatus, firstSendAt),
              { firstSend: firstSendFacts(priorStatus, firstSendAt) },
              stillRunning,
            );
          }
          // RE-POINT rather than insert a second row: one claim per piece of content, carried
          // forward to whichever reservation owns it now. `createdAt` is restamped because it is
          // the window's clock and not the row's birthday.
          // scoped-by: held is the fingerprint row claimed earlier in this transaction for this content
          checkBackgroundWrite("send_claim", await tx.update(outboundSendFingerprints)
            .set({ sendId, createdAt: claimNow })
            .where(eq(outboundSendFingerprints.id, held.id)).returning({ one: sql`1` }));
        }
      }

      return flip(true);
    });
  }

  /** Re-arms the key's failed attempt for its same-key replay: the new attempt number, or `null`. */
  private async rearm(
    tx: LedgerTx, ctx: ServiceContext, existing: typeof outboundSends.$inferSelect,
    d: typeof drafts.$inferSelect, draftId: string, stagedIds: readonly string[], fingerprintOf: () => string,
  ): Promise<number | null> {
    // Only a row the window recorded re-armable (`retry_until` ahead, attempts left), about this
    // draft, still a draft, with no staged files, and whose content claim the replay's own words
    // still name: the claim proves the same message, inline file digests included. Then one
    // compare-and-swap back to `pending`; the caller goes on down the new-reservation path under the
    // same key and Message-ID, and any throw there rolls the swap back. `null` leaves the row as it
    // is, and the replay is answered from it.
    const now = ctx.now();
    if (existing.status !== "failed" || existing.retryUntil === null || existing.retryUntil.getTime() <= now.getTime()) return null;
    if (existing.attempts >= SEND_MAX_ATTEMPTS || existing.draftId !== draftId || d.status !== "draft" || stagedIds.length > 0) return null;
    // LOCKED, as a fresh press reads it: that press re-points the claim after reading this row's
    // status, and unlocked it could read `failed` under this uncommitted re-arm and send a twin.
    const [claim] = await dialect(ctx.db).forUpdate(tx.select({ sendId: outboundSendFingerprints.sendId })
      .from(outboundSendFingerprints)
      .where(and(
        eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.mailboxId, d.mailboxId),
        eq(outboundSendFingerprints.fingerprint, fingerprintOf()),
      ))
      .limit(1));
    if (claim?.sendId !== existing.id) return null;
    const [swapped] = await tx.update(outboundSends)
      .set({
        status: "pending", attempts: sql`${outboundSends.attempts} + 1`, retryUntil: null, retryRefusal: null,
        offerState: "unoffered",
      })
      .where(and(eq(outboundSends.id, existing.id), eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.status, "failed")))
      .returning({ attempts: outboundSends.attempts });
    if (swapped && existing.offerState === "complete") {
      await this.dropPreparedCopy(tx, ctx, existing.id);
    }
    return swapped?.attempts ?? null;
  }

  /**
   * READ A FORWARD'S ORIGINAL onto the outgoing message: its words when the store let them go,
   * then its parts. Outside any transaction, on ONE adapter for the ORIGINAL's mailbox, closed in
   * `finally`; nothing read is stored. A STALE LOCATOR IS RE-RESOLVED ONCE PER SEND, shared by the
   * words and the parts: the adapter refuses with `MessageGoneError` rather than hand back what now
   * wears that UID, `messages.native_locator` is re-read as the witness, and a mirror that has not
   * caught up is refused with what is true. A part over the byte budget stops the send.
   */
  private async streamForwardOriginal(
    ctx: ServiceContext,
    forward: ForwardSource,
    msg: OutboundMessage,
    openFetchAdapter: OpenAdapter,
    log: Logger,
  ): Promise<void> {
    if (forward.parts.length === 0 && forward.words.kind === "stored") return;
    // The forward's original is read from the person's own mail server: the send's dial rule.
    const adapter = await atMailServer(() => openFetchAdapter(forward.mailboxId));
    try {
      let locator = forward.locator;
      let reResolved = false;
      // One read against the current locator, retried once against a re-resolved one. The retry is
      // translated too: a re-resolved locator that is ALSO stale must still say what is true.
      const read = async <T>(op: (loc: NativeLocator) => Promise<T>): Promise<T> => {
        try {
          return await atMailServer(() => op(locator));
        } catch (err) {
          if (!isMessageGone(err) || reResolved) throw this.forwardSourceGone(err);
          reResolved = true;
          const fresh = await this.currentLocatorOf(ctx, forward.messageId);
          // A row still naming the locator just tried, or one cleared, has nothing new to say.
          if (!fresh || sameLocator(fresh, locator)) throw this.forwardSourceGone(err);
          locator = fresh;
          try {
            return await atMailServer(() => op(locator));
          } catch (retryErr) {
            throw this.forwardSourceGone(retryErr);
          }
        }
      };

      if (forward.words.kind === "mailbox") {
        const words = forward.words;
        const fetchRaw = adapter.fetchRaw?.bind(adapter);
        if (!fetchRaw) throw forwardOriginalUnavailable();
        // The raw bytes and the parsed tree live in this block only; the words survive it.
        let text: string;
        let html: string | null;
        {
          let parsed: Awaited<ReturnType<typeof normalizeMime>>;
          try {
            const raw = await read((loc) => fetchRaw(loc, { maxBytes: FORWARD_MAX_RAW_BYTES }));
            parsed = await normalizeMime(Buffer.from(raw));
          } catch (err) {
            throw forwardReadRefusal(err);
          }
          text = parsed.textBody;
          // What ingest stores (pipeline.ts), so a husked original quotes exactly as an unhusked one.
          html = prepareHtmlForStorage(parsed.htmlBody);
        }
        const body = composeForward(
          { text: words.note, html: words.noteHtml, blank: words.blankNote }, words.banner, text, html, words.clock,
          inlineCids(forward.parts),
        );
        msg.text = body.text;
        if (body.html !== undefined) msg.html = body.html;
      }

      const fetched: NonNullable<OutboundMessage["attachments"]> = [];
      let total = 0;
      const budget: RepairBudget = { rows: REPAIRS_PER_REQUEST };
      const drawn = drawnCids(msg.html);
      for (const part of forward.parts) {
        const bytes = await forwardedPart(() => read((loc) => repairedPart(part, readerFor(adapter, loc), ctx, { log, budget })));
        total += bytes.body.byteLength;
        if (total > FORWARD_MAX_TOTAL_BYTES) throw forwardTooLarge();
        fetched.push({
          filename: bytes.filename ?? part.filename,
          contentType: bytes.contentType || part.contentType,
          content: bytes.body,
          // A picture the letter does not draw goes as a file: Outlook lists no part with an id nothing points at.
          ...(part.inline && part.contentId && drawn.has(bareCid(part.contentId))
            ? { cid: bareCid(part.contentId) } : {}),
        });
      }
      msg.attachments = [...(msg.attachments ?? []), ...fetched];
    } finally {
      await adapter.close();
    }
  }

  /**
   * THE SENTENCE FOR A FORWARD WHOSE ORIGINAL HAS MOVED — three facts, in the order needed. 1.
   * Nothing was sent — known with certainty (`adapter.send` was not reached). 2. What went wrong,
   * in terms of the mailbox: the message being forwarded moved — not "MessageGoneError", not a
   * UIDVALIDITY lecture. 3. What makes it work, CONDITIONALLY: press Send again once the mailbox
   * has caught up — conditional because `MessageGoneError` also covers a permanent DELETE, where
   * no waiting helps. 409 rather than 410: our state conflicts with the server's, and 410 asserts
   * a permanence that is usually false. The client shows this sentence verbatim with Send live
   * again.
   */
  private forwardSourceGone(err: unknown): unknown {
    if (!isMessageGone(err)) return err;
    return new ServiceError(
      "forward_source_moved", 409,
      "Nothing was sent. The message you're forwarding is no longer where your mail server said "
        + "it was, so its attachments couldn't be read. If it has moved, trying again once your "
        + "mailbox has caught up will work; it may also have been deleted.",
    );
  }

  /**
   * The forward source's locator AS THE MIRROR NOW HAS IT — the re-resolution witness.
   *
   * Account-scoped, like every read in this service: a cross-account message id must resolve to
   * nothing rather than to somebody else's locator. Returns `null` when the row is gone or its
   * locator has been cleared, both of which mean "no better answer than the one that just failed".
   */
  private async currentLocatorOf(ctx: ServiceContext, messageId: string): Promise<NativeLocator | null> {
    const [row] = await ctx.db.select({ locator: messages.nativeLocator })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.accountId, ctx.accountId)))
      .limit(1);
    return (row?.locator as NativeLocator | null) ?? null;
  }

  /**
   * Branch on an already-reserved row (a same-key request):
   *  - `withdrawn`  → 409 `send_withdrawn`: a Cancel tombstoned the key; NOTHING is sent.
   *  - `sent`       → replay the stored result, NO resend.
   *  - `unverified` → surface the terminal ambiguous state, NO resend.
   *  - `failed`     → a failure `reserve` did not re-arm: surface it, NO resend.
   *  - `pending`    → a STALE prior attempt (or concurrent in-flight): VERIFY by
   *                   Sent (recovery). Found ⇒ reconcile `sent`; not found ⇒
   *                   `unverified`. NEVER a blind resend.
   */
  private async resumeExisting(
    ctx: ServiceContext,
    row: typeof outboundSends.$inferSelect,
    mailboxId: string,
    deps: SendDeps,
  ): Promise<SendResult | typeof FORGOTTEN> {
    // A CANCELLED KEY SENDS NOTHING, from any window: first, so a draftless tombstone is not read
    // as a discard below. Terminal and not retryable — the client ends the send as withdrawn.
    if (row.status === "withdrawn") {
      throw new ServiceError("send_withdrawn", 409, SEND_WITHDRAWN_SENTENCE, undefined, false);
    }
    /**
     * THE KEY'S MESSAGE WAS DISCARDED, SO THERE IS NOTHING TO REPLAY (mail 0095: `draft_id` is
     * `ON DELETE SET NULL`). This read is keyed on `(account_id, idempotency_key)` ALONE, so the
     * row need not be about the message the caller holds — replying with the CALLER's `draftId`
     * would claim their open draft was already sent, and `draftId: null` pushes the question into
     * a client with no branch for it. A named refusal instead, mapped to a terminal rollback. A
     * live client cannot produce the sequence — the durable key is released on EVERY terminal
     * outcome — so this arm means a stale client replaying a key for a message that no longer
     * exists.
     */
    if (row.draftId === null && (row.status === "sent" || row.status === "failed" || row.status === "unverified")) {
      throw new ServiceError(
        "send_key_draft_discarded", 409,
        "the message this send belonged to was discarded; a new send makes a new key",
      );
    }
    if (row.status === "sent") {
      /**
       * AND IT SAYS WHOSE SEND IT IS ANSWERING FROM. This arm is reached only when the key
       * already held a reservation, so the caller's press delivered nothing — and without the
       * field it cannot know that: the shape is otherwise identical to a fresh send's 200. A
       * second press over different words is then announced as though the newer words went, and
       * they did not. The instant is the delivery's where the row has one; the reservation's
       * own stamp is the fallback, on the same reasoning the duplicate refusal states at length.
       */
      // A Send again whose own submission may have delivered it: this key sent it, not an earlier one.
      const deliveredId = draftOfTerminalAttempt(row);
      const ownAgain = row.retryRefusal === EARLIER_UNVERIFIED && !SENT_NOTHING.has(row.offerState);
      return {
        status: "sent", providerMessageId: row.providerMessageId,
        draftId: deliveredId, seq: null, sentDraftThrough: await this.sentDraftThrough(ctx, deliveredId),
        ...(ownAgain ? {} : { firstSend: firstSendFacts("sent", row.sentAt ?? row.createdAt) }),
      };
    }
    if (row.status === "unverified") {
      // Its message was sent again: a stale replay of this key is answered from the draft.
      if (row.resolvedBy === "resent") {
        const [d] = await asTx(ctx).select({ status: drafts.status }).from(drafts)
          .where(and(eq(drafts.id, draftOfOpenAttempt(row)), eq(drafts.accountId, ctx.accountId))).limit(1);
        if (d?.status === "sent") return this.answerSentDraft(ctx, draftOfOpenAttempt(row));
        if (d?.status === "sending") return { status: "in_flight", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null };
      }
      return { status: "unverified", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null };
    }
    if (row.status === "failed") {
      // A replay that came after the window it was offered (a phone held offline through it) is
      // told why nothing went, final: the generic `failed` names no reason to press again.
      const lapsed = lapsedRefusal(row, ctx.now());
      if (lapsed !== null) throw lapsed;
      // A dropped upload or a server's refusal is told by name, as the press was.
      const named = finalRefusal(row);
      if (named !== null) throw named;
      return { status: "failed", providerMessageId: null, draftId: draftOfTerminalAttempt(row), seq: null };
    }

    // status === "pending" → is the first attempt STILL RUNNING, or the wreckage of one that
    // died? Every pending row used to be probed immediately, wrong in the most ordinary case: a
    // double-tap or slow-response retry probes Sent WHILE the first attempt is mid-SMTP, finds
    // nothing, and writes `unverified` — marking a succeeding send ambiguous and telling the user
    // to go check Sent. It also made the declared `in_flight` outcome unreachable.
    // `SEND_STALE_AFTER_MS` is the cutoff, deliberately far longer than any invocation can live:
    // younger rows may have a live sender behind them, so the honest answer is `in_flight` (409,
    // retry later); older rows are genuinely orphaned and verify-by-Sent is correct. No longer
    // the ONLY recovery: `runSendReconcilePass` runs the identical resolution on a clock — both
    // through `resolveStale`, the single writer.
    const ageMs = ctx.now().getTime() - row.createdAt.getTime();
    if (ageMs < SEND_STALE_AFTER_MS) {
      return { status: "in_flight", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null };
    }

    // A genuinely STALE reservation → verify-by-Sent recovery. `send` is NEVER called on this
    // path; the client door may always dial, so the factory goes through unwrapped.
    const out = await this.resolveStale(ctx, row, mailboxId, deps.openSendAdapter);
    // `pending` comes back only from a re-read that still saw no terminal state, which on this
    // door means somebody owns the row right now — the same answer a young reservation gets, and
    // the only one that neither claims an outcome nor invites a resend.
    if (out.status === "pending") {
      return { status: "in_flight", providerMessageId: null, draftId: out.draftId, seq: null };
    }
    if (out.status === "forgotten") return FORGOTTEN;
    if (out.status === "failed" && out.by === "not_offered") throw new SendUploadDropped();
    return {
      status: out.status, providerMessageId: out.providerMessageId, draftId: out.draftId, seq: out.seq,
    };
  }

  /**
   * Commit `uploading` on this attempt's reservation, right before its first SMTP traffic. A
   * compare-and-swap on `pending` + `unoffered`: false means the row is no longer this attempt's.
   */
  private async markOffered(ctx: ServiceContext, sendId: string): Promise<boolean> {
    const won = await asTx(ctx).update(outboundSends).set({ offerState: "uploading" })
      .where(and(
        eq(outboundSends.id, sendId), eq(outboundSends.accountId, ctx.accountId),
        eq(outboundSends.status, "pending"), eq(outboundSends.offerState, "unoffered"),
      ))
      .returning({ id: outboundSends.id });
    return won.length > 0;
  }

  /**
   * Commit `complete` before the end-of-data mark may leave: a compare-and-swap on `pending` +
   * `uploading`. False means a resolver decided the row first, and the mark must not be released.
   */
  private async markComplete(ctx: ServiceContext, sendId: string, attempt: number, db: Tx = asTx(ctx)): Promise<boolean> {
    const won = await db.update(outboundSends).set({ offerState: "complete" })
      .where(and(
        eq(outboundSends.id, sendId), eq(outboundSends.accountId, ctx.accountId),
        eq(outboundSends.status, "pending"), eq(outboundSends.offerState, "uploading"), eq(outboundSends.attempts, attempt),
      ))
      .returning({ id: outboundSends.id });
    return won.length > 0;
  }

  /** Commit SMTP's positive reply independently of the draft settlement. */
  private async recordSmtpAcceptance(ctx: ServiceContext, sendId: string, attempt: number, providerMessageId: string): Promise<void> {
    const db = asTx(ctx);
    const awaitingReply = and(
      eq(outboundSends.id, sendId), eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.attempts, attempt),
      or(eq(outboundSends.status, "pending"), and(
        eq(outboundSends.status, "unverified"), eq(outboundSends.offerState, "complete"), isNull(outboundSends.resolvedBy),
      )),
    );
    // scoped-by: awaitingReply matches this account, send and attempt.
    const changed = await db.update(outboundSends).set({ offerState: "accepted", providerMessageId })
      .where(awaitingReply).returning({ id: outboundSends.id });
    // scoped-by: recheck the same account and attempt in case another finalizer retired it.
    if (!changed.length && (await db.select({ id: outboundSends.id }).from(outboundSends).where(awaitingReply)).length) {
      checkBackgroundWrite("send_acceptance", changed);
    }
  }

  /**
   * FORGET A RESERVATION THAT SENT NOTHING — one transaction, scoped by account: its content
   * claim, the row (compare-and-swap on `pending` + the `unoffered` or `uploading` it was read in),
   * the draft from `sending` back to `draft`, and a draft change. A scheduled draft or a row holding
   * no claim of its own (a staged press: its files ride the request, and a replay of a held key
   * carries none) cannot be replayed whole: from `unoffered` it answers `null` and keeps
   * verify-by-Sent, from `uploading` it ends `failed` as dropped. A lost swap answers the winner. The
   * caller vouches no attempt is alive (stale, or inherited by the data-dir lock). Nothing here sends.
   */
  private async forgetUnoffered(
    ctx: ServiceContext, row: typeof outboundSends.$inferSelect,
  ): Promise<ResolveStaleOutcome | null> {
    const draftId = draftOfOpenAttempt(row);
    // `uploading` sent nothing either: its end-of-data mark was never released (`markComplete`).
    const read = row.offerState;
    // A SEND AGAIN THAT OFFERED NOTHING is held again, never forgotten: its earlier attempt may have gone.
    if (row.retryRefusal === EARLIER_UNVERIFIED) {
      const seq = await this.finalizeUnverified(ctx, row.id, draftId, read);
      if (seq === null) return this.answerWinner(ctx, row);
      defaultLog.info("send_again_held_again", { sendId: row.id, accountId: ctx.accountId, draftId });
      return { status: "unverified", providerMessageId: null, draftId, seq, by: "earlier_unverified" };
    }
    const done = await settling(ctx, row.id, () => asTx(ctx).transaction(async (tx): Promise<"forgotten" | "lost" | "kept" | "drop"> => {
      const { sendAt, status: draftStatus } = await settleLocks(tx, ctx, draftId);
      const scheduled = sendAt != null;
      if (scheduled && read !== "uploading") return "kept";
      const [held] = await dialect(ctx.db).forUpdate(tx.select({ id: outboundSends.id }).from(outboundSends)
        .where(and(
          eq(outboundSends.id, row.id), eq(outboundSends.accountId, ctx.accountId),
          eq(outboundSends.status, "pending"), eq(outboundSends.offerState, read),
        ))
        .limit(1));
      if (!held) return "lost";
      // Every inline or re-armed reservation holds its content claim; a staged one never does.
      const [own] = await tx.select({ id: outboundSendFingerprints.id }).from(outboundSendFingerprints)
        .where(and(eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.sendId, row.id)))
        .limit(1);
      // A scheduled or staged upload that dropped cannot be replayed whole: it ends failed instead.
      if (scheduled || !own) return read === "uploading" ? "drop" : "kept";
      // The claim first and by name: the device store's cascade is not relied on.
      checkBackgroundWrite("send_claim", await tx.delete(outboundSendFingerprints)
        .where(and(eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.sendId, row.id))).returning({ one: sql`1` }));
      checkBackgroundWrite("send_claim", await tx.delete(outboundSends)
        .where(and(
          eq(outboundSends.id, row.id), eq(outboundSends.accountId, ctx.accountId),
          eq(outboundSends.status, "pending"), eq(outboundSends.offerState, read),
        )).returning({ one: sql`1` }));
      checkBackgroundWrite("send_draft", await tx.update(drafts).set({ status: "draft", updatedAt: ctx.now() })
        .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId), eq(drafts.status, "sending"))).returning({ one: sql`1` }), Number(draftStatus === "sending"));
      await recordChange(tx, {
        accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
      });
      return "forgotten";
    }));
    if (done === "kept") return null;
    if (done === "lost") return this.answerWinner(ctx, row);
    if (done === "drop") {
      const won = await this.finalizeFailed(ctx, row.id, draftId, SEND_UPLOAD_DROPPED_SENTENCE, null, "send_upload_dropped", "uploading");
      if (!won) return this.answerWinner(ctx, row);
      defaultLog.info("send_upload_dropped", { sendId: row.id, accountId: ctx.accountId, draftId, decidedBy: "not_offered" });
      return { status: "failed", providerMessageId: null, draftId, seq: null, by: "not_offered" };
    }
    defaultLog.info("send_unoffered_forgotten", {
      sendId: row.id, accountId: ctx.accountId, draftId, decidedBy: "not_offered",
    });
    return { status: "forgotten", providerMessageId: null, draftId, seq: null, by: "not_offered" };
  }

  /**
   * THE LAST RUN'S RESERVATIONS THAT OFFERED NOTHING, forgotten at the open before any door serves
   * (the desktop holds its data directory alone, so none has a live attempt). Answers the ids it
   * did not forget, for the reconcile pass. This account's rows only.
   */
  async forgetInherited(
    ctx: ServiceContext, ids: readonly string[],
  ): Promise<{ forgotten: number; remaining: string[] }> {
    if (ids.length === 0) return { forgotten: 0, remaining: [] };
    const rows = await asTx(ctx).select().from(outboundSends)
      .where(and(eq(outboundSends.accountId, ctx.accountId), inArray(outboundSends.id, [...ids])));
    const gone = new Set<string>();
    const held = new Set<string>();
    for (const row of rows) {
      if (row.status !== "pending" || !SENT_NOTHING.has(row.offerState) || row.draftId === null) continue;
      const out = await this.forgetUnoffered(ctx, row);
      if (out?.status === "forgotten" || (out?.status === "failed" && out.by === "not_offered")) gone.add(row.id);
      // A Send again held again is decided, not forgotten.
      else if (out?.by === "earlier_unverified") held.add(row.id);
    }
    return { forgotten: gone.size, remaining: ids.filter((id) => !gone.has(id) && !held.has(id)) };
  }

  /**
   * RESOLVE ONE STALE RESERVATION — the single implementation shared by the same-key retry
   * (`resumeExisting`) and the reconciling pass; both write the SAME terminal states from the
   * SAME evidence: never resend on ambiguity. TWO ARMS, ORDER LOAD-BEARING: 1. MIRROR — an
   * indexed lookup on the minted id, no LOGIN; A MISS SAYS NOTHING (the mirror lags), so only the
   * IMAP arm may write `unverified`. 2. IMAP — found ⇒ `sent`; not found ⇒ `unverified`; a THROW
   * propagates, row untouched. `openAdapter` is `null` for a caller that may NOT dial; `onMiss`
   * says what a miss MEANS. A factory `ServiceError` (credentials gone) resolves `unverified` —
   * no adapter can ever be built again. THE CAS LOSER ANSWERS THE WINNER'S STATE.
   */
  async resolveStale(
    ctx: ServiceContext,
    row: typeof outboundSends.$inferSelect,
    mailboxId: string,
    openAdapter: OpenSendAdapter | null,
    onMiss: "unverified" | "defer" = "unverified",
  ): Promise<ResolveStaleOutcome> {
    // Its attempt is still running here: nothing is probed or written, as for a young row.
    if (this.liveAttempts.has(row.id)) {
      return { status: "pending", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null, by: "deferred" };
    }
    if (row.offerState === "accepted" && row.providerMessageId !== null) {
      return this.settleSent(ctx, row, mailboxId, "accepted");
    }
    // 0. THE UNOFFERED ARM (mail 0162), no dial: an attempt that never committed its offer sent
    // nothing, so the row is forgotten and the person's own press, replayed under its key, sends it.
    // A scheduled draft and a staged press keep the arms below, or end `failed` from `uploading`.
    // `unknown` and `offered` (older rows and code) and `complete` read as possibly delivered.
    if (SENT_NOTHING.has(row.offerState)) {
      const forgotten = await this.forgetUnoffered(ctx, row);
      if (forgotten !== null) return forgotten;
    }
    if (row.offerState === "complete" && await this.hasAcceptedCopy(ctx, row.id, mailboxId)) {
      return this.settleSent(ctx, row, mailboxId, "accepted");
    }
    // 1. The mirror arm. Account-scoped like every read in this service. NORMALIZED, and this is
    // the whole arm: `mintedMessageId` is `<uuid@domain>` WITH angle brackets (`mintMessageId`),
    // while `messages.message_id_header` is written through `normalizeMessageId`, which STRIPS
    // them (`record-at-send.pg.test.ts` pins the column). Comparing the two spellings matches
    // zero rows for every real send, so the arm silently never fired: every row paid a LOGIN, and
    // — far worse — on the no-dial branches the mirror is the ONLY evidence, so a `disabled`
    // mailbox or a give-up would write terminal `unverified` over a message the mirror was
    // holding all along. It shipped green because the first version of the test seeded the header
    // WITH brackets, which no writer in this codebase does.
    const mintedKey = normalizeMessageId(row.mintedMessageId);
    const mirrored = mintedKey === null ? [] : await ctx.db.select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.accountId, ctx.accountId),
        eq(messages.messageIdHeader, mintedKey),
      ))
      .limit(1);
    if (mirrored.length > 0) return this.settleSent(ctx, row, mailboxId, "mirror");

    // ── 2. The IMAP arm, when this caller may dial at all.
    if (openAdapter === null) {
      if (onMiss === "defer") {
        return {
          status: "pending", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null, by: "deferred",
        };
      }
      return this.settleUnverified(ctx, row, "undialable");
    }

    let adapter: SendAdapter;
    try {
      adapter = await openAdapter(mailboxId);
    } catch (err) {
      // A REFUSAL THE FACTORY CALLS TRANSIENT IS NOT EVIDENCE ABOUT THE MESSAGE. It propagates
      // untouched, so the caller defers this row and asks again next cycle. Checked FIRST and
      // kept a distinct class rather than folded into the branch below, because the two are
      // opposite conclusions from a superficially identical event — see {@link
      // TransientDialRefusal}, which records what treating a busy mailbox as a permanent one
      // would write.
      if (err instanceof TransientDialRefusal) throw err;
      // See the docblock: a mailbox that can never be dialled again is decided now, not left to
      // page for ever. Anything that is not a typed refusal is a fault, and propagates.
      if (err instanceof ServiceError) return this.settleUnverified(ctx, row, "undialable");
      throw err;
    }
    try {
      const inSent = await adapter.messageInSent(row.mintedMessageId);
      return inSent
        ? await this.settleSent(ctx, row, mailboxId, "probe")
        : await this.settleUnverified(ctx, row, "probe");
    } finally {
      // SWALLOWED, and it is not defensive tidying. This `finally` REPLACES whatever the try
      // produced, so a close that rejects on an already-broken socket would (a) throw away the
      // `SettleFailed` tag the reconciling pass uses to decide never to give up on a row whose
      // probe had already answered, and (b) on the client door — where this is a real connection,
      // not the pass's no-op wrapper — turn a send that was just committed as `sent` into a 500.
      // The send path's own abandoned-submission close (`send`'s `finally`) is guarded the same
      // way. NOT every close in this file is: the forward-attachment fetch above still awaits a
      // bare `adapter.close()` in its `finally`, where a rejection would fail a forward whose
      // attachments had already been read. Outside this lane's scope, and named rather than
      // implied by a sentence claiming they all are.
      await adapter.close().catch(() => { /* the connection is already broken */ });
    }
  }

  /**
   * LOOK AGAIN FOR A SEND CLOSED `unverified` — the engine answering the delivery question itself.
   * Mirror arm first (an indexed read, no LOGIN); the IMAP arm only when the caller hands an
   * adapter. A hit finalizes `sent` by compare-and-swap on `unverified` with `resolved_by =
   * 'sent_folder'`; a miss writes NOTHING — the row stays as it was, still inside its window.
   * Throws propagate untouched (the pass defers the row). Nothing here can put mail on the wire.
   */
  async recheckUnverified(
    ctx: ServiceContext,
    row: typeof outboundSends.$inferSelect,
    mailboxId: string,
    openAdapter: OpenSendAdapter | null,
  ): Promise<{ status: "sent" | "unverified"; by: "accepted" | "mirror" | "probe" | "none" | "elsewhere"; seq: number | null }> {
    if (row.offerState === "accepted" && row.providerMessageId !== null) {
      const outcome = await this.settleSent(ctx, row, mailboxId, "accepted");
      return outcome.status === "sent"
        ? { status: "sent", by: "accepted", seq: outcome.seq }
        : { status: "unverified", by: "elsewhere", seq: null };
    }
    if (row.offerState === "complete" && row.sentAt === null && await this.hasAcceptedCopy(ctx, row.id, mailboxId)) {
      const outcome = await this.settleSent(ctx, row, mailboxId, "accepted");
      return { status: outcome.status === "sent" ? "sent" : "unverified", by: "elsewhere", seq: outcome.seq };
    }
    const mintedKey = normalizeMessageId(row.mintedMessageId);
    const mirrored = mintedKey === null ? [] : await ctx.db.select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.accountId, ctx.accountId), eq(messages.messageIdHeader, mintedKey)))
      .limit(1);
    if (mirrored.length > 0) {
      const seq = await this.finalizeSentFromUnverified(ctx, row, mailboxId);
      return seq === null ? { status: "unverified", by: "elsewhere", seq: null } : { status: "sent", by: "mirror", seq };
    }
    if (openAdapter === null) return { status: "unverified", by: "none", seq: null };
    const adapter = await openAdapter(mailboxId);
    try {
      const inSent = await adapter.messageInSent(row.mintedMessageId);
      if (!inSent) return { status: "unverified", by: "probe", seq: null };
      const seq = await this.finalizeSentFromUnverified(ctx, row, mailboxId);
      return seq === null ? { status: "unverified", by: "elsewhere", seq: null } : { status: "sent", by: "probe", seq };
    } finally {
      await adapter.close().catch(() => { /* the connection is already broken */ });
    }
  }

  /**
   * `finalizeSent`'s twin for a row already closed `unverified`: the CAS is on `unverified` with no
   * resolution yet, and the resolver is named on the row. The draft follows only while it still
   * says `unverified` — a row a person already recovered stays where they put it.
   */
  private async finalizeSentFromUnverified(
    ctx: ServiceContext, row: typeof outboundSends.$inferSelect, mailboxId: string,
  ): Promise<number | null> {
    const now = ctx.now();
    const draftId = draftOfOpenAttempt(row);
    const seq = await settling(ctx, row.id, () => asTx(ctx).transaction(async (tx) => {
      const { erasedAt, status, bcc } = await settleLocks(tx, ctx, draftId);
      const sentBcc = erasedAt == null && status === "unverified" && bcc.length > 0
        ? { mailboxId, recipients: bcc }
        : null;
      // scoped-by: row.id names one reservation; the status + resolved_by predicate makes the CAS single-winner
      const won = await tx.update(outboundSends)
        .set({ status: "sent", providerMessageId: row.mintedMessageId, sentAt: now, sentBcc, resolvedBy: "sent_folder", resolvedAt: now })
        .where(and(
          eq(outboundSends.id, row.id), eq(outboundSends.status, "unverified"),
          sql`${outboundSends.resolvedBy} is null`,
        ))
        .returning({ id: outboundSends.id });
      if (won.length === 0) return null;
      if (erasedAt == null && row.offerState === "complete") {
        await this.activatePreparedCopy(tx, ctx, row.id, mailboxId, now);
      }
      checkBackgroundWrite("send_draft", await tx.update(drafts).set({ status: "sent", replyAlternate: null, sendAt: null, sendKey: null, updatedAt: now })
        .where(and(
          eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId), eq(drafts.status, "unverified"),
        )).returning({ one: sql`1` }), Number(status === "unverified"));
      // The letter is gone, and its files with it: their bytes are the clean-up's now.
      if (status === "unverified") await endDraftFiles(tx, ctx.accountId, [draftId], now);
      // The doorbell, as `finalizeSent` rings it: the Sent copy exists, so the mirror should show it soon.
      // scoped-by: mailboxId came off the reservation's own draft in the claim
      await tx.update(mailboxes).set({ syncRequestedAt: now }).where(sql`${mailboxes.id} in (
        select ${mailboxes.id} from ${mailboxes} where ${mailboxes.id} = ${mailboxId}
        ${dialect(ctx.db).lockClause({ mode: "update", skipLocked: true })}
      )`);
      return publishSentReaderChanges(tx, ctx.accountId, draftId, sentBcc?.mailboxId, row.mintedMessageId);
    }));
    return seq === null ? null : Number(seq);
  }

  private async hasAcceptedCopy(ctx: ServiceContext, sendId: string, mailboxId: string): Promise<boolean> {
    const [copy] = await asTx(ctx).select({ sendId: outboundSentCopies.sendId }).from(outboundSentCopies)
      .where(and(
        eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId),
        eq(outboundSentCopies.mailboxId, mailboxId), eq(outboundSentCopies.seq, 0), acceptedCopyPredicate(),
      )).limit(1);
    return copy !== undefined;
  }

  /** `finalizeSent`, plus the CAS-loser re-read. See {@link SendService.resolveStale}. */
  private async settleSent(
    ctx: ServiceContext, row: typeof outboundSends.$inferSelect, mailboxId: string,
    by: ResolveStaleBy,
  ): Promise<ResolveStaleOutcome> {
    // A THROW HERE IS A WRITE FAILURE, NOT A PROBE FAILURE — tagged so the reconciling pass
    // cannot apply its give-up to it and record `unverified` for a message the Sent folder had
    // just confirmed. See {@link SettleFailed}.
    // `answerWinner` IS INSIDE THE TRY, not after it. Its re-read is part of settling: a pool
    // fault there is still "the mailbox answered and the database could not record it", and
    // leaving it untagged would let the reconciling pass apply its give-up to a row whose probe
    // had already spoken.
    try {
      const accepted = by === "accepted";
      const providerMessageId = accepted ? row.providerMessageId ?? row.mintedMessageId : row.mintedMessageId;
      const preparedCopy = accepted || row.offerState === "complete" ? { dueAt: ctx.now() } : undefined;
      const seq = await this.finalizeSent(ctx, row.id, providerMessageId, draftOfOpenAttempt(row), mailboxId,
        accepted ? "accepted" : null, preparedCopy);
      if (seq === null) return await this.answerWinner(ctx, row);
      return { status: "sent", providerMessageId, draftId: draftOfOpenAttempt(row), seq, by };
    } catch (err) {
      throw new SettleFailed("sent", err);
    }
  }

  /** `finalizeUnverified`, plus the CAS-loser re-read. See {@link SendService.resolveStale}. */
  private async settleUnverified(
    ctx: ServiceContext, row: typeof outboundSends.$inferSelect, by: ResolveStaleBy,
  ): Promise<ResolveStaleOutcome> {
    // See {@link SettleFailed} — the evidence was in; only the write failed.
    // `answerWinner` inside the try, for `settleSent`'s reason.
    try {
      const seq = await this.finalizeUnverified(ctx, row.id, draftOfOpenAttempt(row));
      if (seq === null) return await this.answerWinner(ctx, row);
      return { status: "unverified", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq, by };
    } catch (err) {
      throw new SettleFailed("unverified", err);
    }
  }

  /**
   * THE STATE THE WINNER WROTE, read back after a lost CAS.
   *
   * `sent` and `unverified` are the only states a resolver can have written; `failed` is
   * reachable too (the pre-SMTP window finalizes it) and is answered honestly rather than
   * flattened, because a caller told "unverified" about a row that definitively never left would
   * be sent to look in a Sent folder for a message that provably is not there. A row that somehow
   * reads `pending` again is answered as a defer: nothing was written and nothing is claimed.
   */
  private async answerWinner(
    ctx: ServiceContext, row: typeof outboundSends.$inferSelect,
  ): Promise<ResolveStaleOutcome> {
    const [now] = await ctx.db.select({
      status: outboundSends.status, providerMessageId: outboundSends.providerMessageId,
    }).from(outboundSends)
      .where(and(eq(outboundSends.id, row.id), eq(outboundSends.accountId, ctx.accountId)))
      .limit(1);
    const status = (now?.status ?? "pending") as ResolveStaleOutcome["status"];
    if (status === "pending") {
      return {
        status: "pending", providerMessageId: null, draftId: draftOfOpenAttempt(row), seq: null, by: "deferred",
      };
    }
    return {
      status,
      providerMessageId: status === "sent" ? (now?.providerMessageId ?? row.mintedMessageId) : null,
      draftId: draftOfOpenAttempt(row),
      seq: null,
      by: "elsewhere",
    };
  }

  /**
   * FINALIZE-sent tx: mark reservation + draft `sent`, emit the `draft` change — AND stamp the
   * mailbox for an ENFORCED SYNC (`sync_requested_at`), so the Sent copy shows in seconds. A
   * doorbell, not state; stamped only on the DEFINITE-sent finalize. IT MAY NEVER WAIT FOR A LOCK
   * — `SKIP LOCKED`: by now THE MESSAGE HAS LEFT, and an UPDATE waiting on the disabler's `FOR
   * UPDATE` stalls the finalize — the reservation stays `in_flight`, the invocation killed
   * mid-transaction (`send-disabled-mailbox.pg.test.ts` timed out). A held row is simply not
   * stamped; the ordinary poll covers that send. INSIDE this transaction: a stamp outliving a
   * rolled-back finalize would reconcile a send that did not happen.
   */
  private async finalizeSent(
    ctx: ServiceContext, sendId: string, providerMessageId: string, draftId: string, mailboxId: string,
    evidence: "accepted" | "sent_folder" | null = null,
    preparedCopy?: PreparedCopy,
  ): Promise<number | null> {
    const now = ctx.now();
    const accepted = evidence === "accepted";
    const result = await settling(ctx, sendId, () => asTx(ctx).transaction(async (tx) => {
      /* The account's erasure stamp, FIRST — the fence's lock order against `deleteAccount` — and
         then the draft row (`settleLocks`). An accepted send still finalizes after erasure. The
         stamp prevents retaining its copy or learning its recipients again. */
      const { erasedAt, status, bcc } = await settleLocks(tx, ctx, draftId);
      const draftMatchesAttempt = status === "sending" || (accepted && status === "unverified");
      const sentBcc = erasedAt == null && draftMatchesAttempt && bcc.length > 0
        ? { mailboxId, recipients: bcc }
        : null;
      // A stale replay can miss the letter before the provider answers. A positive answer for
      // this attempt can still confirm it while its released reservation remains unresolved.
      const pending = eq(outboundSends.status, "pending");
      const canSettle = accepted ? or(pending, and(
        eq(outboundSends.status, "unverified"),
        inArray(outboundSends.offerState, ["complete", "accepted"]),
        isNull(outboundSends.resolvedBy),
      )) : pending;
      // scoped-by: sendId names the reservation this request minted; the status predicate makes the CAS single-winner
      const [won] = await tx.update(outboundSends)
        .set({
          status: "sent", providerMessageId, sentAt: now, sentBcc,
          ...(evidence === "sent_folder" ? { resolvedBy: evidence, resolvedAt: now } : {}),
        })
        .where(and(eq(outboundSends.id, sendId), canSettle))
        .returning({ mintedMessageId: outboundSends.mintedMessageId });
      // THE CAS LOST — see {@link SendService.resolveStale}. Nothing else in this transaction may
      // run: the draft belongs to whoever won, and a `recordChange` here would publish a `draft`
      // update announcing a state this call did not write.
      if (!won) return null;
      const keptCopy = preparedCopy !== undefined && erasedAt == null && status !== undefined
        && await this.activatePreparedCopy(tx, ctx, sendId, mailboxId, preparedCopy.dueAt);
      // `sendAt`/`sendKey` cleared IN THE SAME transaction that records the terminal outcome
      // (mail 0077): they are the scheduled-send recovery predicate, and an appointment that
      // outlived its delivery would be re-claimed by the sweep and replayed forever. A manual
      // send carries NULLs here anyway, so this is byte-identical for it.
      //
      // The draft follows while it is still waiting for the outcome of the attempt.
      checkBackgroundWrite("send_draft", await tx.update(drafts).set({ status: "sent", replyAlternate: null, sendAt: null, sendKey: null, updatedAt: now })
        .where(and(
          eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId),
          or(eq(drafts.status, "sending"), accepted ? eq(drafts.status, "unverified") : undefined),
        )).returning({ one: sql`1` }), Number(draftMatchesAttempt));
      // The letter is gone, and its files with it: their bytes are the clean-up's now.
      if (draftMatchesAttempt) await endDraftFiles(tx, ctx.accountId, [draftId], now);
      /* SOMEBODY YOU HAVE WRITTEN TO IS NOT A STRANGER. `contacts` is what routing reads as
         "senders this account knows", and nothing kept it current. Here, not in the Sent
         projection, which is best-effort and skipped for an adapter that cannot say what it
         appended. Inside the CAS, so a lost race writes nothing; skipped for an erased account;
         no delta — `contacts` is REST-only for the change log, like its other writers. */
      const learned = erasedAt == null ? await this.recipientsOf(tx, ctx, draftId) : [];
      if (learned.length > 0) {
        await tx.insert(contacts)
          .values(learned.map((address) => ({ accountId: ctx.accountId, address, source: "person" })))
          .onConflictDoUpdate({
            target: [contacts.accountId, contacts.address],
            set: { source: "person" },
            setWhere: or(eq(contacts.source, "inferred"), eq(contacts.source, "thread_admission")),
          });
      }
      // See the note above: the doorbell is skipped rather than waited on, because waiting
      // strands a message already sent. `SKIP LOCKED` needs the row selected, so the update is
      // driven by a subquery rather than `where id = ...` directly. REVERTED TO THE STATEMENT'S
      // OWN TEXT, measured rather than argued: `inArray(mailboxes.id, d.skipLocked(subquery))`
      // compiles and runs — and against real Postgres it turned twelve of fifteen send-suite
      // cases red where three were red before; whatever drizzle renders for a locked builder
      // embedded as a subquery, it is not this statement. The clause stays INLINE, emitted by the
      // seam: `lockClause` renders exactly this text on the server and nothing on the device
      // store, where one serialized writer means nobody to exclude.
      // scoped-by: mailboxId was proved this account's when the draft was loaded upstream in this send
      await tx.update(mailboxes).set({ syncRequestedAt: now }).where(sql`${mailboxes.id} in (
        select ${mailboxes.id} from ${mailboxes} where ${mailboxes.id} = ${mailboxId}
        ${dialect(ctx.db).lockClause({ mode: "update", skipLocked: true })}
      )`);
      const seq = await publishSentReaderChanges(tx, ctx.accountId, draftId, sentBcc?.mailboxId, won.mintedMessageId);
      return { seq, keptCopy };
    }));
    if (preparedCopy !== undefined && result?.keptCopy) {
      preparedCopy.activation = result.keptCopy;
      this.owedRecorded.set(mailboxId, this.owedCopiesRecorded(mailboxId) + 1);
    }
    return result === null ? null : Number(result.seq);
  }

  /** A copy-store failure must leave the confirmed delivery recorded. */
  private async activatePreparedCopy(tx: LedgerTx, ctx: ServiceContext, sendId: string, mailboxId: string, dueAt: Date): Promise<false | "active" | "deferred"> {
    try {
      return await tx.transaction(async (savepoint) => {
        // Mailbox erasure removes the reservation and cascades to the copy.
        const [mailbox] = await savepoint.select({ erasedAt: mailboxes.erasedAt }).from(mailboxes)
          .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, ctx.accountId))).limit(1);
        if (mailbox?.erasedAt !== null) return false;
        const pieces = await savepoint.update(outboundSentCopies).set({ nextAttemptAt: dueAt, filesUntil: null, filesNextAttemptAt: null })
          .where(and(
            eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId),
            eq(outboundSentCopies.filesUntil, SEND_COPY_AWAITING_ACCEPTANCE), isNull(outboundSentCopies.stagedParts),
          )).returning({ seq: outboundSentCopies.seq });
        return pieces.some(({ seq }) => seq === 0) ? "active" as const : false;
      });
    } catch (err) {
      defaultLog.warn("send_sent_copy_unrecorded", { accountId: ctx.accountId, sendId, err });
      return "deferred";
    }
  }

  /**
   * Every address this draft was sent to, lower-cased and once each — To, Cc and Bcc. A person you
   * blind-copied is a person you wrote to: what Bcc keeps private is the list on the wire. IN ORDER
   * OF ADDRESS: two settles of one account then take the contacts they share in one order, where
   * the drafts' own orders could be opposite (the send path's lock order).
   */
  private async recipientsOf(tx: LedgerTx, ctx: ServiceContext, draftId: string): Promise<string[]> {
    // scoped-by: draftId is the reservation's own draft, loaded by (id, accountId) upstream
    const [d] = await tx.select({ to: drafts.to, cc: drafts.cc, bcc: drafts.bcc, workflowDedupKey: drafts.workflowDedupKey })
      .from(drafts).where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId))).limit(1);
    // An invitation's answer teaches nobody: one No to a stranger's invitation must not admit them.
    if (!d || isInvitationAnswerDraft(d)) return [];
    return [...new Set(
      [...(d.to as EmailAddress[]), ...(d.cc as EmailAddress[]), ...(d.bcc as EmailAddress[])]
        .map((a) => a?.address?.trim().toLowerCase())
        .filter((a): a is string => Boolean(a)),
    )].sort();
  }

  /** FINALIZE-failed tx: the message definitively did not go out. True if it won. */
  private async finalizeFailed(
    ctx: ServiceContext, sendId: string, draftId: string, sentence: string,
    offer: { until: Date; refusal: string } | null = null,
    /** A named final refusal's code, kept so the key's replay is told it (`finalRefusal`). */
    finalCode: string | null = null,
    /** Only while the row is still in this offer state. */
    onlyFrom: string | null = null,
  ): Promise<boolean> {
    // The code KNOWS it did not go. `failed` was declared and handled from day one — and NOTHING
    // EVER WROTE IT: a pre-SMTP failure left a `pending` row, finalized `unverified` — "check your
    // Sent folder" for mail that never left. `failed` is final for this KEY unless `offer` re-arms it
    // for its replay, does not brick the draft (the client releases the key on any final outcome),
    // and returns the draft to `draft`. `sendAt`/`sendKey` are cleared — an appointment outliving a
    // definite non-delivery would be replayed. IT CARRIES THE SENTENCE: on a schedule, `send_error`
    // is the only channel. GATED ON `send_at` STANDING: `send_error` means "the appointment could not
    // be kept". (In the body, not on the member: esbuild keeps a member's note in the phone engine.)
    const now = ctx.now();
    return settling(ctx, sendId, () => asTx(ctx).transaction(async (tx) => {
      const { status: draftStatus } = await settleLocks(tx, ctx, draftId);
      // Compare-and-swap, for {@link SendService.finalizeSent}'s reason: exactly one resolver
      // writes a terminal state. This one is reachable only from the pre-SMTP window, which owns
      // the reservation it is finalizing — but "the only writer today" is not a property a
      // predicate-free UPDATE preserves, and a `failed` written over a `sent` would be the one
      // thing this whole path exists to prevent, one direction reversed.
      // scoped-by: sendId names the reservation this request minted; the status predicate makes the CAS single-winner
      const won = await tx.update(outboundSends)
        .set({ status: "failed", retryUntil: offer?.until ?? null, retryRefusal: offer?.refusal ?? finalCode })
        .where(and(
          eq(outboundSends.id, sendId), eq(outboundSends.status, "pending"), ne(outboundSends.offerState, "accepted"),
          ...(onlyFrom === null ? [] : [eq(outboundSends.offerState, onlyFrom)]),
        ))
        .returning({ id: outboundSends.id });
      if (won.length === 0) return false;
      checkBackgroundWrite("send_draft", await tx.update(drafts)
        .set({
          status: "draft", sendAt: null, sendKey: null, updatedAt: now,
          sendError: sql`case when ${drafts.sendAt} is not null then ${sentence}
                              else ${drafts.sendError} end`,
        })
        .where(and(
          eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId), eq(drafts.status, "sending"),
        )).returning({ one: sql`1` }), Number(draftStatus === "sending"));
      await recordChange(tx, {
        accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
      });
      return true;
    }));
  }

  /**
   * A HELD SEND LATER KEEPS A CLAIM SEND AGAIN CAN PROVE: the hold clears the appointment, so the
   * claim the scheduled send took (its digest includes `send_at` and its files) is re-keyed to the
   * digest without `send_at`, the files still folded. Left alone when another claim holds that digest.
   */
  private async rekeyScheduledClaim(tx: LedgerTx, ctx: ServiceContext, sendId: string, draftId: string): Promise<void> {
    const [d] = await tx.select().from(drafts)
      .where(and(eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId), eq(drafts.status, "sending"))).limit(1);
    if (!d || d.sendAt === null) return;
    // The claim the pass took folded the appointment's files; read while the key still stands.
    const files = d.sendFiles > 0 && d.sendKey !== null
      ? await scheduledFilesMeta(tx, ctx.accountId, draftId, d.sendKey) : [];
    const held = contentFingerprintOf(d, {}, files);
    const unscheduled = contentFingerprintOf({ ...d, sendAt: null }, {}, files);
    const [taken] = await tx.select({ id: outboundSendFingerprints.id }).from(outboundSendFingerprints)
      .where(and(
        eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.mailboxId, d.mailboxId),
        eq(outboundSendFingerprints.fingerprint, unscheduled),
      )).limit(1);
    if (taken) return;
    await tx.update(outboundSendFingerprints).set({ fingerprint: unscheduled })
      .where(and(
        eq(outboundSendFingerprints.accountId, ctx.accountId), eq(outboundSendFingerprints.sendId, sendId),
        eq(outboundSendFingerprints.fingerprint, held),
      ));
  }

  /**
   * FINALIZE-unverified tx: the ambiguous terminal state; the draft surfaces `unverified`.
   * Compare-and-swap on the reservation, and on the draft, for {@link SendService.finalizeSent}'s
   * reasons — `null` when the CAS matched nothing, which means somebody else resolved this row.
   */
  private async finalizeUnverified(
    ctx: ServiceContext, sendId: string, draftId: string,
    /** Only while the row is still in this offer state. */
    onlyFrom: string | null = null,
  ): Promise<number | null> {
    const now = ctx.now();
    const seq = await settling(ctx, sendId, () => asTx(ctx).transaction(async (tx) => {
      const { status: draftStatus } = await settleLocks(tx, ctx, draftId);
      const won = await tx.update(outboundSends).set({ status: "unverified", heldAt: now })
        .where(and(
          eq(outboundSends.id, sendId), eq(outboundSends.accountId, ctx.accountId), eq(outboundSends.status, "pending"),
          ne(outboundSends.offerState, "accepted"),
          ...(onlyFrom === null ? [] : [eq(outboundSends.offerState, onlyFrom)]),
          notExists(tx.select({ id: outboundSentCopies.sendId }).from(outboundSentCopies).where(and(
            eq(outboundSentCopies.sendId, sendId), eq(outboundSentCopies.accountId, ctx.accountId), eq(outboundSentCopies.seq, 0),
            acceptedCopyPredicate(),
          ))),
        ))
        .returning({ id: outboundSends.id });
      // THE SHARPEST OF THE THREE. Without this predicate a reconciling pass that probed while a
      // late `finalizeSent` committed would overwrite `sent` with `unverified` — turning a
      // message the user demonstrably sent into "we couldn't confirm this", and sending them to
      // look for it in a folder it is already in.
      if (won.length === 0) return null;
      await this.rekeyScheduledClaim(tx, ctx, sendId, draftId);
      // The appointment bookkeeping ends with the terminal outcome — `finalizeSent`'s rule.
      checkBackgroundWrite("send_draft", await tx.update(drafts).set({ status: "unverified", sendAt: null, sendKey: null, updatedAt: now })
        .where(and(
          eq(drafts.id, draftId), eq(drafts.accountId, ctx.accountId), eq(drafts.status, "sending"),
        )).returning({ one: sql`1` }), Number(draftStatus === "sending"));
      return recordChange(tx, {
        accountId: ctx.accountId, entityType: "draft", entityId: draftId, op: "update", meta: null,
      });
    }));
    return seq === null ? null : Number(seq);
  }
}

/**
 * THE DRAFT A STILL-OPEN ATTEMPT IS ABOUT, which cannot be absent — and a 500 if it ever is.
 * `draft_id` became nullable `ON DELETE SET NULL` (mail 0095) so a settled send's draft can be
 * discarded while the attempt's record survives. Every caller here is on a `pending` or
 * `unverified` row, and neither can have lost its draft: `DraftsService.sendOnRecord` refuses the
 * discard under a `FOR UPDATE` serialized against the reservation's `FOR KEY SHARE`; the
 * reconcile pass joins `drafts`. A THROW rather than a silent fallback or an `if` nobody can
 * watch fail: null a `pending` row's `draft_id` by hand and the recovery answers 500 instead of
 * finalizing the wrong thing.
 */
/**
 * The draft of a TERMINAL attempt, past the refusal that owns its absent case.
 *
 * Separate from {@link draftOfOpenAttempt} on purpose: there, a missing draft is unreachable and a
 * throw records an invariant. Here it is perfectly reachable — somebody discarded the message —
 * and `resumeExisting` answers it with a named 409 several lines above every call of this. This
 * function therefore narrows a state that has ALREADY been refused, and says which refusal, so
 * that deleting that arm turns this into a 500 rather than a fabricated `draftId`.
 */
function draftOfTerminalAttempt(row: { id: string; draftId: string | null }): string {
  if (row.draftId === null) {
    throw new ServiceError(
      "internal", 500,
      `send reservation ${row.id} has no draft and was not refused as discarded`,
    );
  }
  return row.draftId;
}

/**
 * `unverified` CAN lose its draft since the discard of a held row was admitted (the ledger row
 * survives with `resolved_by = 'discard'`): `resumeExisting` refuses that case by name before
 * reaching here, and the reconciling pass reaches its rows through `INNER JOIN drafts`, so a
 * null here is still an invariant broken, not a state.
 */
function draftOfOpenAttempt(row: { id: string; draftId: string | null }): string {
  if (row.draftId === null) {
    throw new ServiceError(
      "internal", 500,
      `send reservation ${row.id} is still open but names no draft`,
    );
  }
  return row.draftId;
}

export const sendService = new SendService();
