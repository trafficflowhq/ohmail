import { readSelfCheck, selfCheckSaid, type SelfCheckDiffer, type SelfCheckSaid } from "@ohmail/client-engine/diagnostics";
import { faultDetail, refuse, sayArg, type Refusal } from "../refusal";
import type { PhoneServer } from "../engine/standalone-door";
import type { ConnectedSession } from "./pairing.js";

/** What these reads and verbs take from a session: its transport and where to point it. Either surface's. */
type MailboxSession = Pick<ConnectedSession, "fetch" | "profile">;
/* THE ONE BASE EVERY REQUEST IS COMPOSED OFF — see `request-base.ts`. */
import { requestBase } from "./request-base";
/**
 * The mailbox facts over the paired server — `GET /mailboxes`, the phone's first read of it.
 * The route is `cost: "read"` with no step-up and mounted on `localRoutes`, which all three
 * door tables spread, so one path serves ohmail Cloud, an operator's server and a desktop
 * host. Routine reads skip the message aggregate. Search requests counts explicitly when it
 * shows the total across the account. Transport: `session.fetch`
 * only, bound to one origin — this file holds no origin of its own. `null` means "could not
 * ask", never "no mailboxes": an empty list is a real answer, and a caller reading them alike
 * would blank the banner and un-recognise the reader on every flaky request.
 */

/** One mailbox, reduced to the facts this phone can actually use. */
/** The account's own addresses as the server counts them — the one set every own-mail question here reads. */
export function ownAddressesOf(rows: readonly Pick<PhoneMailbox, "address" | "addressIsOwn">[]): string[] {
  return rows.filter((r) => r.addressIsOwn !== false).map((r) => r.address);
}

/**
 * The roster without its removed copies: a removal leaves a `disabled` row, one per remove of the
 * address, still carrying its role and holder. The same array when nothing was removed.
 */
export function liveMailboxRows<T extends { status: string | null }>(rows: readonly T[]): readonly T[] {
  return rows.some((r) => r.status === "disabled") ? rows.filter((r) => r.status !== "disabled") : rows;
}

export interface PhoneMailbox {
  service?: { state: "ok" | "updating" | "catching_up" | "delayed"; since: string | null; until: string | null } | null;
  id: string;
  /** The mailbox's own address — what makes the reader recognisable in a To/Cc list. */
  address: string;
  /**
   * `false` where the server does not count this address as the account's own
   * (`MailboxDTO.addressIsOwn`: erased or removed). Absent is yes, as from a server older than it.
   */
  addressIsOwn?: false;
  /**
   * The mailbox's user-facing label — `MailboxDTO.displayName`, nullable on the wire and ABSENT
   * where an older server sent none. Read so that a mailbox this phone names is the one the
   * browser names: both fall back to the address, so one mailbox has one face on every surface.
   */
  displayName?: string | null;
  /**
   * WHAT THE ANSWERING SERVER IS TO THIS MAILBOX — `MailboxDTO.organizerRole`, and the only field
   * that separates "the server this phone is paired with organizes it" from "nothing organizes
   * it". Dropped from this reduction, the panel read `organizedBy === null` as nobody and told a
   * Cloud-paired phone "Nothing organizes this mailbox" about every mailbox the Cloud organizes.
   * `null` is "this server named no role" — a server older than the column, which is neither
   * answer and gets no chip rather than a guessed one.
   */
  organizerRole: "organizer" | "reader" | null;
  /**
   * WHEN SOMEBODY AGREED to let ohmail organize this mailbox — `MailboxDTO.organizeConsentedAt`,
   * `null` where nobody ever did and where a server older than the column answered.
   *
   * Read for one thing: `organizerRole === "reader"` alone cannot tell a mailbox somebody
   * stopped from one nobody ever asked ohmail to organize, and the standalone strip offers to
   * re-start only the first kind (`ui/lifecycle-strip.ts#stoodDown`). An absent consent is
   * therefore never a stopped mailbox — the direction that cannot invite somebody to resume what
   * they never began.
   */
  organizeConsentedAt: string | null;
  /**
   * THE GAP OFFER (mail 0151) — `MailboxDTO.gapLetters`: letters that arrived while no device was
   * organizing this mailbox and that the person's rules would file. A positive count only while it
   * waits for their answer, 0 beside strangers; absent or `null` otherwise. Nothing moves without
   * the press.
   */
  gapLetters?: number | null;
  /** Its stranger count (mail 0158): letters from senders the gate does not know, for the Screener. */
  gapStrangers?: number | null;
  /**
   * WHEN THE CLOSED ACCOUNT'S PARK RELEASED IT (mail 0135) — `MailboxDTO.organizerParkedAt`. While
   * set, the mailbox is paused, not free and not stopped: the paired server resumes it on its own.
   * `null` where it is not paused and where a server older than the column answered.
   */
  organizerParkedAt?: string | null;
  /**
   * WHO ORGANIZES IT, when it is not the server this phone is paired with — `null` when that
   * server organizes it itself, and `null` when nobody ever has.
   *
   * Carried through from `MailboxDTO.organizedBy` UNCHANGED in that respect: the DTO is
   * explicit that the field is null when "this install does", and the phone must not turn that
   * into a name. `name` is the holder's own machine name and is the only part a person reads.
   */
  organizedBy: { kind: string | null; name: string | null } | null;
  /**
   * IS THE CLAIM ON THIS MAILBOX THE ANSWERING SERVER'S OWN — `MailboxDTO.organizedByThisInstall`,
   * the server's own id comparison rather than a category the phone could re-derive. It only ever
   * ADMITS the paired-server arm and never gates it: on the live hosted service it reads `false`
   * while the role reads `organizer`, so a rule requiring it would keep the defect it is here to
   * help close. `false` also where nobody holds the mailbox and where another install does.
   */
  organizedByThisInstall: boolean;
  /**
   * Whether that organizer is still renewing (`held`) or stopped and left its claim behind
   * (`stopped`); `null` is "the answering server has not looked", which is every organizer's
   * own row and every reader's row before its first cycle.
   */
  organizerState: "held" | "stopped" | null;
  /** The server's proof that the holder can accept decisions from this reader. */
  organizerAcceptsRequests?: boolean;
  takeoverAuthorizedAt?: string | null;
  organizerReleasedAt?: string | null;
  /**
   * The mailbox's lifecycle status, raw. Read by {@link junkFolderSaid}: `"disabled"` is another
   * install's mailbox, and this app must not speak for it; and by `compose-sender.ts`, since the
   * server sends from no `disabled` row. `null` where the wire named none, which every caller
   * treats as "not disabled".
   */
  status: string | null;
  /**
   * The provider's OWN Junk folder, canonical path — `MailboxDTO.junkFolder`, discovered at the
   * organizer's last attach. ohmail never mirrors that folder, so junked mail is in no list on
   * this phone; the More screen's folders group names it so the person hunting for a message
   * knows where it went. `null` is "no Junk folder, or nothing has attached yet" — both silent.
   */
  junkFolder: string | null;
  /**
   * The Sent folder the attach recorded — `MailboxDTO.sentFolder` (mail 0132), the canonical path
   * as the server wrote it. The engine takes it (`setSentFolders`) so the account's own letters in
   * a Sent folder by another name ('Envoyés') are its own. `null`: none recorded, or not said.
   */
  sentFolder: string | null;
  /**
   * WHEN THIS MAILBOX'S FIRST IMPORT FINISHED — `MailboxDTO.initialImportCompletedAt`, `null` while
   * it runs. The held-claim term reads it (`ConsentOptions.firstImportDoneAt`). ABSENT where a server
   * older than the field answered, which the partition reads as an import finished.
   */
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  /** `MailboxDTO.createdAt`, the first-import floor's clock; absent where the wire named none. */
  createdAt?: string;
  /**
   * The submission server's RFC 1870 `SIZE` announcement — `MailboxDTO.smtpMaxSizeBytes`, what
   * the composer's attach cap is derived from (`composeAttachCap`, the one shared bound). `null`
   * is "never probed, or this server predates the field": the cap falls to the strict constant,
   * never to unbounded. Zero and negative land as `null` — `SIZE 0` is "no fixed maximum"
   * (RFC 1870 §6), which is not a ceiling.
   */
  smtpMaxSizeBytes: number | null;
  /**
   * DOES OHMAIL READ THIS MAILBOX'S PROVIDER'S WORD ON A SENDER — `MailboxDTO.providerConfirms`. Where
   * no mailbox's is read, a screen-out unsubscribes nobody by itself and the press says none
   * (`autoUnsubscribeConfirms`). Absent where the server cannot say, which keeps the sentence.
   */
  providerConfirms?: boolean;
  /**
   * WHERE A BUDGETED FIRST SYNC IS CONTINUING — `MailboxDTO.firstSyncStopFolder`, the folder the
   * last pass's byte budget stopped at. A first sync of a large mailbox runs in bounded passes
   * and pauses between them; without this the chrome shows a mirror that fills in steps and says
   * nothing about why it pauses. `null` is "no pass stopped, or this server cannot say" — both
   * silent, on {@link junkFolder}'s rule.
   */
  firstSyncStopFolder: string | null;
  /**
   * THE LAST CHECK — `MailboxDTO.lastSyncAt` (the scan start, stamped on quiet cycles too) and the
   * current block's start, `MailboxDTO.syncBlockedSince`. The Ohbox's "Checked" line reads them
   * (`lastCheckedAt`). An empty string lands as `null`; absent where the wire sent no key.
   */
  lastSyncAt?: string | null;
  syncBlockedSince?: string | null;
  syncBlockedReason?: string;
  /** Cloud's own scan, from a Cloud-paired desktop host only; forwarded only when the row has the key. */
  hostedLastSyncAt?: string | null;
  /**
   * THE FILINGS THAT WAIT ON THE MAIL SERVER — `MailboxDTO.filing`, the aggregate the web's strip
   * reads. Absent where the wire sent none (an older server, or a row nothing filed): silence.
   * `stuck` is the server's own split, never a threshold this phone computes.
   */
  filing?: PhoneFiling;
  /** `MailboxDTO.errorCode` and `authKind`, read only to class the support mail's block; absent where the wire sent none. */
  errorCode?: string;
  failedAt?: string | null;
  unreachableSince?: string | null;
  authKind?: string;
  provider?: string;
  messageCount?: number;
  /**
   * IS NEW MAIL BEING FETCHED FOR THIS MAILBOX — `MailboxDTO.fetching`: `behind` when nothing
   * fetches or fetching has fallen behind, `since` the last finished pass. `null`: the answering
   * server does not say (a mailbox it does not fetch, a computer or this phone's own engine).
   * Absent where a server older than the field answered. Neither is "up to date": both are silence.
   */
  fetching?: PhoneFetching | null;
}

export interface PhoneFetching {
  behind: boolean;
  since: string | null;
}

export interface PhoneFiling {
  due: number;
  deferred: number;
  stuck: number;
  stuckSince: string | null;
  stuckRefusalClass: string | null;
  lastRefusalClass: string | null;
  nextAttemptAt: string | null;
  asOf: string | null;
}

/** A whole count of 0 or more, else 0. */
const countOf = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const wordOf = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function filingOf(raw: unknown): PhoneFiling | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const f = raw as Record<string, unknown>;
  return {
    due: countOf(f.due), deferred: countOf(f.deferred), stuck: countOf(f.stuck),
    stuckSince: instantOf(f.stuckSince), stuckRefusalClass: wordOf(f.stuckRefusalClass),
    lastRefusalClass: wordOf(f.lastRefusalClass), nextAttemptAt: instantOf(f.nextAttemptAt), asOf: instantOf(f.asOf),
  };
}

/** The wire's `fetching`: an object is read, with only a plain `true` behind; anything else says nothing. */
function fetchingOf(raw: unknown): PhoneFetching | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  return { behind: f.behind === true, since: instantOf(f.since) };
}

/** A non-empty string or `null` — an empty string is not an instant. */
const instantOf = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A `{kind,name}` holder, kept only when the wire really names one. */
function holderOf(raw: unknown): PhoneMailbox["organizedBy"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as { kind?: unknown; name?: unknown };
  const kind = typeof o.kind === "string" && o.kind !== "" ? o.kind : null;
  const name = typeof o.name === "string" && o.name !== "" ? o.name : null;
  /* AN OBJECT OF NULLS IS NOT A HOLDER. The DTO guarantees `organizedBy` is null as a WHOLE
     when nobody is named, and the webapp's derivation tests `kind || name` rather than the
     object for exactly this reason — a server that starts sending `{null,null,null}` must not
     put a banner over a mailbox with no holder. Same test, same reason, one client further. */
  return kind === null && name === null ? null : { kind, name };
}

/** `held`/`stopped`, or null for anything else — an unknown verdict is "has not looked". */
function stateOf(raw: unknown): PhoneMailbox["organizerState"] {
  return raw === "held" || raw === "stopped" ? raw : null;
}

/**
 * `organizer`/`reader`, or null for anything else. Deliberately NOT the server's own fallback to
 * `reader`: there the coercion happens beside the column and absent means "this row said nothing",
 * while here absent means "this SERVER says nothing" — a deployment older than the role. Reading
 * that as `reader` would put "Nothing organizes this mailbox" over a mailbox such a server may
 * well be organizing, which is the sentence this field exists to stop.
 */
function roleOf(raw: unknown): PhoneMailbox["organizerRole"] {
  return raw === "organizer" || raw === "reader" ? raw : null;
}

/**
 * Read the account's mailboxes, or `null` for "could not ask".
 *
 * Rows with no usable `id`/`address` are dropped rather than kept as blanks: every consumer
 * here is either matching an address or naming a holder, and a row that can do neither is a
 * row that can only produce a wrong answer.
 */
/** The same session with every request bound to one abort signal: the phone page's mailbox answer is cancelled
 * as a whole when the page leaves or the session ends. */
export function mailboxSessionWithSignal(session: MailboxSession, signal: AbortSignal): MailboxSession {
  return { profile: session.profile, fetch: (path, init) => session.fetch(path, { ...(init as RequestInit), signal }) };
}

export async function readMailboxes(session: MailboxSession, counts = false): Promise<PhoneMailbox[] | null> {
  try {
    const res = await session.fetch(`${requestBase(session)}/mailboxes${counts ? "?counts=1" : ""}`, { method: "GET" });
    if (res.status !== 200) return null;
    const body = (await res.json()) as unknown;
    /**
     * The route answers `{ items }`, and this read once named every shape but that one — so
     * every door's roster read returned `null` ("could not ask") and the two surfaces behind
     * it drew nothing: the Settings "This phone" panel (gated on `mailboxes.known`) and the
     * More screen's organizer banner. Built, shipped and unreachable — invisible here because
     * this file's own fixtures answered a bare array, the parser and its evidence agreeing
     * with each other; read on a device. All three shapes stay, and that is not indecision:
     * an envelope that grows a second name is a client reporting "no mailboxes" — a real
     * answer — rather than one that cannot ask.
     */
    const envelope = body as { items?: unknown; mailboxes?: unknown; service?: unknown } | null;
    const service = serviceOf(envelope?.service);
    const rows = Array.isArray(body)
      ? body
      : Array.isArray(envelope?.items)
        ? envelope.items
        : Array.isArray(envelope?.mailboxes)
          ? envelope.mailboxes
          : null;
    if (rows === null) return null;
    const out: PhoneMailbox[] = [];
    for (const raw of rows) {
      if (typeof raw !== "object" || raw === null) continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== "string" || r.id === "") continue;
      if (typeof r.address !== "string" || r.address === "") continue;
      out.push({
        id: r.id,
        address: r.address,
        ...(service !== undefined ? { service } : {}),
        ...(r.addressIsOwn === false ? { addressIsOwn: false as const } : {}),
        ...(typeof r.displayName === "string" && r.displayName !== ""
          ? { displayName: r.displayName }
          : {}),
        organizerRole: roleOf(r.organizerRole),
        /* A non-empty string or `null`, like every other optional stamp on this wire: an empty
           string is not an instant, and a server that predates the column sends nothing. */
        organizeConsentedAt:
          typeof r.organizeConsentedAt === "string" && r.organizeConsentedAt !== ""
            ? r.organizeConsentedAt
            : null,
        organizerParkedAt:
          typeof r.organizerParkedAt === "string" && r.organizerParkedAt !== "" ? r.organizerParkedAt : null,
        /* Whole counts of 0 or more: a strangers-only offer carries `gapLetters: 0`. */
        ...(Number.isInteger(r.gapLetters) && (r.gapLetters as number) >= 0 ? { gapLetters: r.gapLetters as number } : {}),
        ...(Number.isInteger(r.gapStrangers) && (r.gapStrangers as number) >= 0 ? { gapStrangers: r.gapStrangers as number } : {}),
        organizedBy: holderOf(r.organizedBy),
        /* The server's own comparison, taken only as `true` — anything else, including a server
           that predates the field, is "not the answering install's", the safe direction. */
        organizedByThisInstall: r.organizedByThisInstall === true,
        organizerState: stateOf(r.organizerState),
        ...(typeof r.organizerAcceptsRequests === "boolean" ? { organizerAcceptsRequests: r.organizerAcceptsRequests } : {}),
        ...(r.takeoverAuthorizedAt === null ||
            (typeof r.takeoverAuthorizedAt === "string" && r.takeoverAuthorizedAt !== "")
          ? { takeoverAuthorizedAt: r.takeoverAuthorizedAt } : {}),
        ...(r.organizerReleasedAt === null ||
            (typeof r.organizerReleasedAt === "string" && r.organizerReleasedAt !== "")
          ? { organizerReleasedAt: r.organizerReleasedAt } : {}),
        status: typeof r.status === "string" && r.status !== "" ? r.status : null,
        /* An empty string is not a folder name. A server that predates the field sends nothing
           here, which lands as `null` — the same instruction as "no Junk folder": say nothing. */
        junkFolder: typeof r.junkFolder === "string" && r.junkFolder !== "" ? r.junkFolder : null,
        // Untouched: the engine matches it exactly.
        sentFolder: typeof r.sentFolder === "string" && r.sentFolder !== "" ? r.sentFolder : null,
        ...(typeof r.firstImportProgressUntil === "string" ? { firstImportProgressUntil: r.firstImportProgressUntil } : {}),
        ...(r.initialImportCompletedAt === null
          ? { initialImportCompletedAt: null }
          : typeof r.initialImportCompletedAt === "string" && r.initialImportCompletedAt !== ""
            ? { initialImportCompletedAt: r.initialImportCompletedAt }
            : {}),
        ...(typeof r.createdAt === "string" && r.createdAt !== "" ? { createdAt: r.createdAt } : {}),
        /* A positive finite number or `null` — the cap rule's own admissibility test, applied at
           the wire so no consumer re-derives it. */
        smtpMaxSizeBytes:
          typeof r.smtpMaxSizeBytes === "number" && Number.isFinite(r.smtpMaxSizeBytes) && r.smtpMaxSizeBytes > 0
            ? r.smtpMaxSizeBytes
            : null,
        /* Only a boolean the server sent; anything else is a server that cannot say. */
        ...(typeof r.providerConfirms === "boolean" ? { providerConfirms: r.providerConfirms } : {}),
        /* Same normalisation, same reason: an empty string is not a folder name, and a server
           that predates the field sends nothing — both land as `null`, which says nothing. */
        firstSyncStopFolder: typeof r.firstSyncStopFolder === "string" && r.firstSyncStopFolder !== ""
          ? r.firstSyncStopFolder
          : null,
        /* Each by the `in` spread: a server that sends no key says nothing about it. */
        ...("lastSyncAt" in r ? { lastSyncAt: instantOf(r.lastSyncAt) } : {}),
        ...("failedAt" in r ? { failedAt: instantOf(r.failedAt) } : {}),
        ...("unreachableSince" in r ? { unreachableSince: instantOf(r.unreachableSince) } : {}),
        ...("syncBlockedSince" in r ? { syncBlockedSince: instantOf(r.syncBlockedSince) } : {}),
        ...(typeof r.syncBlockedReason === "string" ? { syncBlockedReason: r.syncBlockedReason } : {}),
        ...("hostedLastSyncAt" in r ? { hostedLastSyncAt: instantOf(r.hostedLastSyncAt) } : {}),
        ...(filingOf(r.filing) === undefined ? {} : { filing: filingOf(r.filing)! }),
        ...(typeof r.provider === "string" ? { provider: r.provider } : {}),
        ...(typeof r.messageCount === "number" && Number.isSafeInteger(r.messageCount) && r.messageCount >= 0
          ? { messageCount: r.messageCount } : {}),
        ...(typeof r.errorCode === "string" && r.errorCode !== "" ? { errorCode: r.errorCode } : {}),
        ...(typeof r.authKind === "string" && r.authKind !== "" ? { authKind: r.authKind } : {}),
        ...("fetching" in r ? { fetching: fetchingOf(r.fetching) } : {}),
      });
    }
    return out;
  } catch {
    return null;
  }
}

function serviceOf(raw: unknown): PhoneMailbox["service"] | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  if (s.state !== "ok" && s.state !== "updating" && s.state !== "catching_up" && s.state !== "delayed") return undefined;
  return { state: s.state, since: instantOf(s.since), until: instantOf(s.until) };
}

/**
 * THE NAME A STANDALONE MAILBOX'S LETTERS CARRY — `PATCH /local/mailboxes/:id/name`, this phone's own
 * engine's door (the shared route asks a second factor this phone never has). `null` clears it. The
 * caller re-reads the roster after a write; a refusal or no answer wrote nothing.
 */
export async function writeMailboxName(
  session: MailboxSession,
  mailboxId: string,
  displayName: string | null,
): Promise<{ k: "written"; displayName: string | null } | { k: "refused" } | { k: "failed" }> {
  try {
    const res = await session.fetch(
      `${requestBase(session)}/local/mailboxes/${encodeURIComponent(mailboxId)}/name`,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ displayName }) },
    );
    if (res.status !== 200) return { k: "refused" };
    const body = (await res.json()) as { displayName?: unknown } | null;
    return { k: "written", displayName: typeof body?.displayName === "string" && body.displayName !== "" ? body.displayName : null };
  } catch {
    return { k: "failed" };
  }
}

/**
 * HAND A MAILBOX BACK — `POST /mailboxes/:id/release`, the hosted route's local twin.
 *
 * 202 is the honest success: the claim lives in the customer's IMAP folder and the organizer's own
 * next pass is what expunges it, so this returns "asked for" and never "done". Anything else is a
 * refusal, and the caller keeps saying "Organizing" rather than a state nothing confirmed.
 *
 * No step-up, mirroring the route: this direction GIVES UP control, keeps every credential and
 * every message, and is reversible with the press beside it.
 */
export async function releaseMailbox(
  session: MailboxSession,
  mailboxId: string,
): Promise<"requested" | "already" | "refused"> {
  try {
    const res = await session.fetch(
      `${requestBase(session)}/mailboxes/${encodeURIComponent(mailboxId)}/release`,
      { method: "POST" },
    );
    if (res.status === 202) return "requested";
    return res.status === 200 ? "already" : "refused";
  } catch {
    return "refused";
  }
}

/**
 * THE ANSWER TO A GAP OFFER (mail 0151, 0158) — `POST /mailboxes/:id/gap-letters`, `{ file, count,
 * strangers }`. 202 is the filing asked for (the organizer's next drain files and screens that set);
 * 200 is the offer left; 409 is a pair of counts that moved since it was shown, and the next mailbox
 * read carries the new one.
 */
export async function answerGapLetters(
  session: MailboxSession,
  mailboxId: string,
  answer: { file: boolean; count: number; strangers: number },
): Promise<"pressed" | "left" | "changed" | "refused"> {
  try {
    const res = await session.fetch(
      `${requestBase(session)}/mailboxes/${encodeURIComponent(mailboxId)}/gap-letters`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(answer) },
    );
    return res.status === 202 ? "pressed" : res.status === 200 ? "left" : res.status === 409 ? "changed" : "refused";
  } catch {
    return "refused";
  }
}

/**
 * The consent — `POST /local/mailboxes/:id/organize`. A mailbox nobody consented to organizing is
 * read and nothing else (no claim, no `ohmail/*` tree), which on the standalone door left the phone
 * reading its own mailbox for ever. Continue on the fourth door's limitations screen is the same
 * statement the web's "Organize here" takes, pressed here because a relaunch adopts the session with
 * no screen in front of it. The body is `{"consent":"person"}` alone: a finger pressed (the claim
 * watch never sends it), so the door records the consent even while another install holds the
 * mailbox. The password is the engine's and `screening` the account's; this door asks for neither.
 */
export type OrganizeOutcome =
  /** The consent is recorded and one organizing is authorized. The engine claims on its next cycle. */
  | { kind: "authorized" }
  /** This install already organizes it and consent is already recorded — a second press is not a second becoming. */
  | { kind: "already" }
  /**
   * ANOTHER INSTALL IS RENEWING ITS CLAIM, and the door refused. Nothing was written.
   *
   * Its own arm rather than a `refused` with a status in it, because it is the one refusal that is
   * not a fault: the mailbox is being organized, the panel already names the machine doing it, and
   * a sentence about a request that could not be made would be noise over a true state. `name` is
   * `""` where the claim named nothing — "named nobody" and "nobody holds it" are different facts
   * and the STATUS is what tells them apart, so an absent member here would collapse them.
   */
  | {
    kind: "held"; name: string; holderKind: string;
    /** The door recorded this person's agreement without a claim (`consentRecorded`); absent reads false. */
    consentRecorded: boolean;
    /** The press waits to be carried out once the claims it was refused over lapse (`joinWaits`); absent reads false. */
    joinWaits: boolean;
  }
  /** Nothing was recorded, and the sentence says what the route answered. */
  | { kind: "refused"; reason: Refusal };

export async function organizeHere(
  session: MailboxSession,
  mailboxId: string,
): Promise<OrganizeOutcome> {
  let res: Response;
  try {
    res = await session.fetch(
      `${requestBase(session)}/local/mailboxes/${encodeURIComponent(mailboxId)}/organize`,
      // `screenBacklog`: the screen this press follows stated what agreeing does to mail already there.
      {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ consent: "person", screenBacklog: true }),
      },
    );
  } catch (err) {
    /* The transport, quoted. On this door that is a call into this process, so a throw here is the
       engine's own and belongs in the sentence verbatim. */
    return { kind: "refused", reason: refuse("organizeHereUnreachable", faultDetail(err)) };
  }
    /* ══ WHY THE `/local/` SPELLING, AND WHY THE STATUS NO LONGER DECIDES ══════════════════════
     *
     * The shared route is `stepUp: true` and a standalone install stamps its second factor once at
     * boot, so it answers 403 from five minutes after launch — measured on a device at +6 m 06 s
     * and +14 m 30 s. `/local/` is the door the desktop shell has always used and `claimHere`
     * presses.
     *
     * That door answers 200 for every outcome and names it in the body, so the OUTCOME is read and
     * the status is only a floor. `already_organizing` is never a fresh consent. */
  if (res.status === 200) {
    /**
     * FOUR OUTCOMES SHARE THIS STATUS and two of them are a claim. `no_mailbox` and `removed` mean
     * the mailbox is off this phone, and reporting either as organizing would leave an Ohbox that
     * never fills behind a state the app called healthy.
     */
    let body: { outcome?: unknown };
    try {
      body = (await res.json()) as { outcome?: unknown };
    } catch {
      return { kind: "refused", reason: refuse("organizeHereUnreadable") };
    }
    if (body.outcome === "authorized") return { kind: "authorized" };
    if (body.outcome === "already_organizing") return { kind: "already" };
    return { kind: "refused", reason: refuse("organizeHereDisconnected") };
  }
  /* 409 is another install's live claim, and the claim this comment made is now true. This block
   * said "the route answers 409 where another install holds the mailbox" and the route did not:
   * `MailboxService.organizeHere` writes a stamp and leaves the decision to the gate, right for a
   * desktop where the press is a finger. On a phone the same 202 answered a LAUNCH and moved a live
   * laptop's mailbox onto a phone that organizes only while open. The refusal is at the phone's own
   * door now (`apps/sidecar/src/mobile.ts`): this build has no takeover verb, so a live foreign
   * holder is a 409 with the holder named, whoever pressed. The holder rides the body (no other
   * source), and a malformed body is still a `held` — the STATUS is the fact, the name the detail. */
  if (res.status === 409) {
    const body = await res.json().then(
      (b) => b as { holder?: { name?: unknown; kind?: unknown }; consentRecorded?: unknown; joinWaits?: unknown },
      () => undefined,
    );
    const held = body?.holder;
    return {
      kind: "held",
      name: typeof held?.name === "string" ? held.name : "",
      holderKind: typeof held?.kind === "string" ? held.kind : "",
      consentRecorded: body?.consentRecorded === true,
      joinWaits: body?.joinWaits === true,
    };
  }
  /* ── A LOOK THAT DID NOT LAND IS NOT A NUMBER ─────────────────────────────────────────────
   *
   * The door answers 503 `organizer_unreadable` exactly where it could not see whether anybody
   * holds the mailbox, and deliberately never 409 — "nobody is told a machine has their mailbox on
   * a look that did not land". Every phone mailbox is born a consent-less reader, so the FIRST
   * consent press always takes the live look, and on a slow network it is made while the launch is
   * still dialling: the ordinary way to meet this. It arrived as the numbered sentence below,
   * which got both halves wrong at once — a status a person cannot act on, and "another machine
   * may hold it", the very claim the door had refused to make. The CODE and not the status, so a
   * 503 this app does not recognise keeps its number. */
  if (res.status === 503) {
    const code = await res.json().then(
      (b) => (b as { error?: { code?: unknown } }).error?.code,
      () => undefined,
    );
    if (code === "organizer_unreadable") {
      return { kind: "refused", reason: refuse("organizeHereStillLooking") };
    }
    /* The gate refused for a reason fixed on the server or the phone's clock: the desktop row's words. */
    if (code === "organizer_folders_unavailable") return { kind: "refused", reason: refuse("phoneStateOrganizerFoldersUnavailable") };
    if (code === "meta_folder_full") return { kind: "refused", reason: refuse("phoneStateMetaFolderFull") };
    if (code === "meta_undeletable") return { kind: "refused", reason: refuse("phoneStateMetaUndeletable") };
    if (code === "mailbox_full") return { kind: "refused", reason: refuse("phoneStateMailboxFull") };
    if (code === "clock_off") return { kind: "refused", reason: refuse("phoneStateClockOff") };
  }
  /* EVERY OTHER STATUS IS A REFUSAL WITH ITS NUMBER IN IT. 400 is a screening answer the door
     would not store, 404 an engine older than the local spelling; none is a state this app can
     mend, and all are sentences a person can act on — which an Ohbox that never fills is not. */
  return { kind: "refused", reason: refuse("organizeHereRefused", res.status) };
}

/** What a re-supplied password settled. `refused` carries the server's own words. */
export type ResupplyOutcome =
  /** The password was tried, accepted and sealed; this mailbox dials with it from now. */
  | { kind: "sealed" }
  /** Nothing was written down — the detail is the engine's sentence, shown as it came. */
  | { kind: "refused"; detail: string };

/**
 * GIVE THIS MAILBOX THE PASSWORD IT IS REFUSED WITH — `PATCH /local/mailboxes/:id`, the door in
 * this process, and the reason a password change stopped meaning removing the mailbox.
 *
 * The body carries the password and nothing else: the server, port and username live in the
 * credential this mailbox was proved against, and no surface on this phone is told them. The
 * shared `PATCH /mailboxes/:id` is step-up gated and a standalone install stamps its second
 * factor once at boot, so it is the same permanent 403 `organizeHere` names above. The engine
 * tries the password before it stores it, so a refusal leaves this phone exactly as it was.
 */
export function patchLocalMailbox(session: MailboxSession, mailboxId: string, patch: object): Promise<Response> {
  return session.fetch(`${requestBase(session)}/local/mailboxes/${encodeURIComponent(mailboxId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function resupplyPassword(
  session: MailboxSession,
  mailboxId: string,
  password: string,
): Promise<ResupplyOutcome> {
  let res: Response;
  try {
    res = await patchLocalMailbox(session, mailboxId, { imap: { pass: password } });
  } catch (err) {
    /* The transport's own words, rendered HERE so the sentence beside the field is in the
       language that is active now — a store fault classifies, anything else quotes. */
    return { kind: "refused", detail: sayArg(faultDetail(err)) };
  }
  if (res.ok) return { kind: "sealed" };
  /* The engine's own sentence, which is the one beside the field — it names the mail server's
     answer, and a status number in its place would be a thing nobody can act on. */
  const said = await res.json().then(
    (b) => (b as { error?: { message?: unknown } }).error?.message,
    () => undefined,
  );
  return {
    kind: "refused",
    detail: typeof said === "string" && said !== "" ? said : String(res.status),
  };
}

/** What a server-settings change settled: kept, or refused with the sentence for its field. */
export type ServerChangeOutcome = { kind: "kept" } | { kind: "refused"; reason: Refusal };

/**
 * CHANGE WHERE THIS MAILBOX'S SERVERS ARE — `PATCH /local/mailboxes/:id`, the door "Sign in again"
 * presses, with both blocks and the password. The engine dials the new settings before it keeps
 * them, so a refusal leaves the working ones; the outgoing host rides the incoming block too, as
 * the record of which submission server this password was saved for.
 */
export async function changeServerSettings(
  session: MailboxSession,
  mailboxId: string,
  change: { imap: PhoneServer; smtp: PhoneServer | null; password: string },
): Promise<ServerChangeOutcome> {
  const { imap, smtp, password } = change;
  let res: Response;
  try {
    res = await patchLocalMailbox(session, mailboxId, {
      imap: { ...imap, pass: password, ...(smtp !== null ? { smtpHost: smtp.host } : {}) },
      ...(smtp !== null ? { smtp: { ...smtp, pass: password } } : {}),
    });
  } catch (err) {
    return { kind: "refused", reason: refuse("serverSettingsRefused", faultDetail(err)) };
  }
  if (res.ok) return { kind: "kept" };
  const error = await res.json().then(
    (b) => (b as { error?: ServerChangeError }).error,
    () => undefined,
  );
  return { kind: "refused", reason: serverChangeRefusal(res.status, error) };
}

/** The door's error body, as far as this phone reads it. */
export interface ServerChangeError {
  code?: unknown;
  message?: unknown;
  details?: {
    transport?: unknown; reason?: unknown;
    /** Why a `tls` probe refused: `tls_unavailable` is a server with no TLS, every other kind a certificate. */
    tls?: { kind?: unknown } | null;
    holder?: { name?: unknown; kind?: unknown } | null;
  };
}

/**
 * THE SENTENCE A REFUSED CHANGE WEARS — from the probe's transport and reason, so it lands on the
 * field it is about in the reader's language; anything else quotes the engine's own words.
 */
export function serverChangeRefusal(status: number, error: ServerChangeError | undefined): Refusal {
  if (error?.code === "organizer_host_change_refused") {
    /* A HOLDER ON THE NEW SERVER is named; without one the way through is the stop-and-start. */
    const holder = error.details?.holder;
    if (holder === undefined || holder === null) return refuse("serverSettingsHostWhileOrganizing");
    const name = typeof holder.name === "string" ? holder.name.trim() : "";
    return name === "" ? refuse("serverSettingsHostHeldUnnamed") : refuse("serverSettingsHostHeld", name);
  }
  const d = error?.details;
  if (error?.code === "mailbox_probe_failed" && d !== undefined) {
    const out = d.transport === "smtp";
    if (d.reason === "auth") return refuse(out ? "standaloneSmtpSignInRefused" : "standaloneSignInRefused");
    if (d.reason === "tls" && out) return refuse("standaloneSmtpNoEncryption");
    /* A certificate the probe refused is encrypted: only a server offering no TLS at all is "no
       encryption" (the desktop's `tls_unavailable`); a `tls` with no detail is its certificate sentence. */
    if (d.reason === "tls") {
      return refuse(d.tls?.kind === "tls_unavailable" ? "standaloneNoEncryption" : "standaloneCertificateRefused");
    }
    return refuse(out ? "standaloneSmtpUnreachable" : "serverSettingsImapUnreachable");
  }
  const said = error?.message;
  return refuse("serverSettingsRefused", typeof said === "string" && said !== "" ? said : String(status));
}

/**
 * CHECK THIS MAILBOX — `GET /mailboxes/:id/self-check` over the session's own transport; on a
 * standalone phone that is the engine in this process, which holds the copy the check compares.
 * The reading is narrowed by the desktop's reader into the sentence's parts; a reading for another
 * mailbox, or none, is `refused`. The raw reading is kept for the session so the diagnostic file
 * can carry it as hashes and classes. Nothing here runs unless somebody pressed.
 */
export type { SelfCheckDiffer, SelfCheckSaid };
export type MailboxCheck = { k: "said"; said: SelfCheckSaid } | { k: "refused" };

const lastReadings = new Map<string, unknown>();

export async function readMailboxCheck(session: MailboxSession, mailboxId: string) {
  const res = await session.fetch(
    `${requestBase(session)}/mailboxes/${encodeURIComponent(mailboxId)}/self-check`, { method: "GET" },
  );
  if (res.status !== 200) return null;
  const wire = (await res.json().catch(() => null)) as unknown;
  const check = readSelfCheck(wire);
  return check !== null && check.mailboxId === mailboxId ? { wire, check } : null;
}

export async function checkMailbox(session: MailboxSession, mailboxId: string): Promise<MailboxCheck> {
  const answer = await readMailboxCheck(session, mailboxId);
  if (answer === null) return { k: "refused" };
  lastReadings.set(mailboxId, answer.wire);
  return { k: "said", said: selfCheckSaid(answer.check) };
}

/** The readings this session took, by mailbox id — the diagnostic file's input. */
export function selfChecksThisSession(): Record<string, unknown> {
  return Object.fromEntries(lastReadings);
}

/**
 * SETTINGS → THIS PHONE → THE FILINGS THAT WAIT — `GET /mailboxes/:id/filings` and its two presses,
 * the routes the web's block reads (`MailboxFilings.tsx`). `null` is "could not ask", never
 * "nothing waits". Neither press moves mail: Try again re-arms the schedule (the engine in this
 * process rings its organizer), Leave settles the intent on the folder the mail is in.
 */
export interface PhoneFilingsGroup {
  folder: string;
  count: number;
  deletes: number;
  since: string | null;
  through: string | null;
  nextAttemptAt: string | null;
  at: string | null;
  reasons: Array<{ reason: string | null; count: number }>;
}

export async function readFilings(session: MailboxSession, mailboxId: string): Promise<PhoneFilingsGroup[] | null> {
  try {
    const res = await session.fetch(`${requestBase(session)}/mailboxes/${encodeURIComponent(mailboxId)}/filings`, { method: "GET" });
    if (res.status !== 200) return null;
    const b = (await res.json()) as { mailboxId?: unknown; groups?: unknown } | null;
    if (!b || b.mailboxId !== mailboxId || !Array.isArray(b.groups)) return null;
    const out: PhoneFilingsGroup[] = [];
    for (const g of b.groups as Array<Record<string, unknown> | null>) {
      const folder = wordOf(g?.folder);
      if (g === null || folder === null || !Array.isArray(g.reasons)) return null;
      out.push({
        folder, count: countOf(g.count), deletes: countOf(g.deletes), since: instantOf(g.since),
        through: instantOf(g.through), nextAttemptAt: instantOf(g.nextAttemptAt), at: wordOf(g.at),
        reasons: (g.reasons as Array<Record<string, unknown> | null>).map((r) => ({ reason: wordOf(r?.reason), count: countOf(r?.count) })),
      });
    }
    return out;
  } catch {
    return null;
  }
}

/** What a press on the block answered: its count, another install organizes it now (409), or no answer. */
export type FilingsPress = { k: "retried" | "left"; count: number } | { k: "elsewhere" } | { k: "failed" };

async function filingsPress(
  session: MailboxSession, mailboxId: string, verb: "retry" | "leave", body: Record<string, string>,
): Promise<FilingsPress> {
  try {
    const res = await session.fetch(
      `${requestBase(session)}/mailboxes/${encodeURIComponent(mailboxId)}/filings/${verb}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    if (res.status === 409) return { k: "elsewhere" };
    if (res.status !== 200 && res.status !== 202) return { k: "failed" };
    const b = (await res.json()) as { reset?: unknown; settled?: unknown } | null;
    return verb === "retry" ? { k: "retried", count: countOf(b?.reset) } : { k: "left", count: countOf(b?.settled) };
  } catch {
    return { k: "failed" };
  }
}

export const retryFilings = (session: MailboxSession, mailboxId: string, folder: string): Promise<FilingsPress> =>
  filingsPress(session, mailboxId, "retry", { folder });

export const leaveFilings = (session: MailboxSession, mailboxId: string, folder: string, through: string): Promise<FilingsPress> =>
  filingsPress(session, mailboxId, "leave", { folder, through });

