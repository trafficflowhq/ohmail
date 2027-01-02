/**
 * THE MAILBOX LIST, NARROWED — over an injected transport, and with no door in this module.
 *
 * `GET /mailboxes` is asked by two surfaces: the desktop window over its bridge
 * (`local-mailbox-facts.ts`) and the served host client over its bearer socket
 * (`apps/paired-page/src/transports.ts`), so the narrowing — which fields are forwarded, and the
 * absent-versus-null discipline — lives once for both. It imports no transport because the
 * served host client has no bridge; a file shared with the bridge binding would put the shell
 * command's name into the bundle a phone is handed, which `scan:host` refuses.
 */

import type { FirstReadProjection, MailboxListOptions } from "@ohmail/wire";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import { mailboxListPath } from "@ohmail/app-logic/mailboxes/pane/calls";
import { mailboxTotalOf } from "@ohmail/app-logic/search";

const isStoreRefusals = (v: unknown): v is { count: number; retrying: number; exact: boolean } => {
  const r = v as { count?: unknown; retrying?: unknown; exact?: unknown } | null | undefined;
  return !!r && Number.isInteger(r.count) && Number.isInteger(r.retrying) && typeof r.exact === "boolean";
};

/** What `GET /mailboxes` answers with, narrowed to the fields these two surfaces read. */
interface MailboxWire extends FirstReadProjection {
  service?: { state: "ok" | "updating" | "catching_up" | "delayed"; since: string | null; until: string | null } | null;
  id: string;
  address: string;
  provider?: string;
  failedAt?: string | null;
  retryCount?: number;
  setAside?: number;
  erasure?: { remaining: number };
  /** The mailbox's user-facing label — `MailboxDTO.displayName`, null when nobody typed one. */
  displayName?: string | null;
  /** `MailboxDTO.senderNameOffer`: the person's own name, while nobody was ever asked about this mailbox's. */
  senderNameOffer?: string;
  /** `MailboxDTO.senderNameDecidedAt`. */
  senderNameDecidedAt?: string;
  status: string;
  errorCode?: string | null;
  /** The allowlisted token beside it — one of them changes the row's sentence. */
  errorDetail?: string | null;
  /** Beside `auth`/`timeout`: that server is on this computer (the engine's overlay says so). */
  errorLocalServer?: boolean;
  /** The Cloud mirror's refused-row count beside `errorCode: "storage"` (`decorateStoreStuck`). */
  storeRefusals?: { count: number; retrying: number; exact: boolean };
  /** The local door's outage clock (`MailboxFacts.unreachableSince`); absent while it answers. */
  unreachableSince?: string | null;
  disabledReason?: string | null;
  syncBlockedReason?: string | null;
  syncBlockedSince?: string | null;
  /**
   * WHO ORGANIZES THIS MAILBOX, and whether that is this install.
   *
   * Unconditional on the polled row, so a reader is visible while `status` is `connected` —
   * which is the whole point of the split: a reader is CONNECTED AND SYNCING, not disabled.
   * Optional here because an engine older than the field is an ordinary state on a desktop that
   * updates on its own schedule; absent reads as `organizer`, which is what every install was
   * before the field existed.
   */
  organizerRole?: "organizer" | "reader";
  organizedBy?: { kind?: string | null; name?: string | null; since?: string | null } | null;
  organizerState?: "held" | "stopped" | null;
  lastSyncAt: string | null;
  inboxCheckedAt?: string | null;
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  smtpMaxSizeBytes?: number | null;
  /** Does ohmail read this mailbox's provider's word on a sender; absent where the engine cannot say. See `MailboxFacts`. */
  providerConfirms?: boolean;
  /** The provider's own Junk folder, canonical path — absent/null when there is none. See `MailboxFacts`. */
  junkFolder?: string | null;
  /** The Sent folder the attach recorded (mail 0132) — absent/null when none. See `MailboxFacts`. */
  sentFolder?: string | null;
  /** Why sending is not set up, or absent/null when it is. See `MailboxFacts`. */
  sendingUnsettledReason?: string | null;
  /**
   * How many messages the ACCOUNT holds for this mailbox, as the local engine learned it from
   * the hosted mailbox list. Absent on a local-only install (there is no other copy to be
   * behind), absent before the engine's first counted refresh, and absent from any engine that
   * predates the field — all three are "cannot tell", which is what the shell's ladder does with
   * an absent number. Never confused with a count of the mirror: see `MailboxFacts`.
   */
  hostedMessageCount?: number;
  /** The ACCOUNT's first-import stamp, on the Cloud door only (`MailboxFacts.hostedImportCompletedAt`). */
  hostedImportCompletedAt?: string | null;
  /** Cloud's own scan of the mailbox, on the Cloud door only (`MailboxFacts.hostedLastSyncAt`). */
  hostedLastSyncAt?: string | null;
  /**
   * MESSAGES IN THE STORE THIS IMPORT WRITES INTO — `GET /mailboxes?counts=1` only, which is why
   * the read below takes an argument. It is the first sync's true numerator: the renderer's own
   * row count is a 90-day, 5 000-row projection and pins at that floor over a large mailbox, so
   * the progress sentence read from it stalls while the import runs on. Absent must arrive
   * ABSENT — "not asked" is not "none".
   */
  messageCount?: number;
  /**
   * HOW MUCH MAIL THE SERVER SAYS IS IN THIS MAILBOX — the local door's own Σ of
   * `mailbox_folders.server_exists` over the folders a cycle has opened (mail 0083).
   * It is the first pull's denominator: the mirror's own count is the numerator, and without
   * this there is no horizon — dropped, the first-run pull stage shows no remaining count, no
   * progress bar and never an ETA. Grows as the folder tree is walked, so a consumer must
   * clamp the remainder at zero rather than treat it as a fixed total (`pull-rate.ts` owns
   * that rule).
   */
  serverMessageCount?: number;
  /**
   * WHERE A BUDGETED FIRST SYNC IS CONTINUING (mail 0115) — the folder the last pass's byte
   * budget stopped at, from the store rather than from the engine's memory, because it is the
   * restart the fact is about. Absent is an engine that predates the column, `null` is "no pass
   * stopped"; both leave the strip's sentence unrendered.
   */
  firstSyncStopFolder?: string | null;
  /** When this install was told it may organize this mailbox (mail 0083); null pre-consent. */
  organizeConsentedAt?: string | null;
  /**
   * The once-only organizer notice's evidence pair, on the same rule as the quiet pair below:
   * absent is an engine that predates the columns, and the line is derived from a COMPARISON of
   * the two, so a `?? null` would turn silence into "changed, never acknowledged".
   */
  organizerEventAt?: string | null;
  organizerEventSeenAt?: string | null;
  /** When this install last gave this mailbox up on purpose — the pane's permanent line. */
  organizerReleasedAt?: string | null;
  /** When a closed account's park released it (mail 0135) — no release or stop sentence while set. */
  organizerParkedAt?: string | null;
  /** The standing "stop organizing here" ask, pending until the engine's pass confirms it. */
  releaseRequestedAt?: string | null;
  /** Why that ask has not finished — `sibling_lapse` is a clone's live claim (mail 0121). */
  releaseRefusal?: "sibling_lapse" | null;
  /** The standing "organize here" press, spent by the gate's next pass. */
  takeoverAuthorizedAt?: string | null;
  /** The gap offer's count (mail 0151), non-null only while it waits for the person's answer. */
  gapLetters?: number | null;
  /** Its stranger count (mail 0158), beside it: letters File puts in the Screener. */
  gapStrangers?: number | null;
  /** `false` while this engine has not read the lease for a reader row yet; absent otherwise. */
  organizerChecked?: boolean;
  /** The server's answer to whether this address is the account's own (`MailboxDTO.addressIsOwn`). */
  addressIsOwn?: boolean;
  /** Whether a decision made here would be accepted by whoever organizes this mailbox. */
  organizerAcceptsRequests?: boolean;
  /** How this mailbox is signed in — it decides one sentence about why a refusal is permanent. */
  authKind?: "password" | "oauth";
  /** Its servers reached without encryption, as the last proof found them. Absent: none, or an older server. */
  plaintextServers?: readonly ("imap" | "smtp")[];
  /** OUR filings this mailbox has not applied yet — the strip's `filing` arm reads it. */
  pendingMoves?: number;
  /**
   * WHY those filings are outstanding — the count above split by the operand that decides.
   *
   * The local engine answers it like any other DTO field, with `lastCycleAt` null: there is no
   * heartbeat row here, because the organizer IS this process. The strip reads that null as
   * silence on the "last pass" clause rather than as "no pass has ever run", which is the whole
   * reason the field is nullable — a desktop must never be told its own organizer is dead.
   */
  filing?: {
    due: number;
    deferred: number;
    oldestPendingAt: string | null;
    nextAttemptAt: string | null;
    attempts: number;
    lastRefusalClass: string | null;
    /** The stuck rows alone — absent from an older engine, whose strip keeps the old count. */
    stuck?: number;
    stuckSince?: string | null;
    stuckRefusalClass?: string | null;
    asOf: string;
    lastCycleAt: string | null;
  };
  /**
   * Whether new mail is being fetched. The local engine answers `null`: its organizer is this
   * process and keeps no heartbeat, and a desktop must never be told its own organizer is behind.
   * A Cloud account's rows carry the server's answer.
   */
  fetching?: { behind: boolean; since: string | null } | null;
  /**
   * The forwarding-detection notice's evidence pair (mail 0078): a standing quiet episode's
   * newest genuine inbound date, and this mailbox's dismissal. Absent on an engine that
   * predates the columns; forwarded by the `in`-spread below on the same rule as its
   * neighbours, because absent must render nothing rather than a false "no episode".
   */
  inboundQuietSince?: string | null;
  inboundQuietDismissedAt?: string | null;
  createdAt?: string;
}

/**
 * The same read over an INJECTED transport — the served host-client asks the identical question
 * over its bearer socket (`apps/paired-page/src/transports.ts`), and the absent-versus-null discipline
 * below must not be duplicated to be reused.
 */
export async function readMailboxFactsVia(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
  opts: MailboxListOptions = {},
): Promise<(MailboxFacts & FirstReadProjection)[]> {
  const rows = await readMailboxWire(fetchImpl, opts);
  if (!Array.isArray(rows)) throw new Error("The engine did not answer with a mailbox list");
  return rows.map(mailboxFactsOf);
}

/** Search only prints a count when the response explicitly supplies the complete counted roster. */
export async function readSearchMailboxTotalVia(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
): Promise<number | null> {
  const body = await readMailboxResponse(fetchImpl, { counts: true });
  return Array.isArray(body?.items) ? mailboxTotalOf(body.items) : null;
}

/** The same complete list, with the additional facts only the Settings pane reads. */
export async function readMailboxRowsVia(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
  opts: MailboxListOptions = {},
) {
  const rows = await readMailboxWire(fetchImpl, opts);
  if (!Array.isArray(rows)) throw new Error("The engine did not answer with a mailbox list");
  return rows.map((item) => {
    if (!item || typeof item.address !== "string" || typeof item.status !== "string") {
      throw new Error("The engine did not name every mailbox on the list");
    }
    return {
      ...mailboxFactsOf(item),
      provider: typeof item.provider === "string" ? item.provider : "",
      ...(typeof item.retryCount === "number" ? { retryCount: item.retryCount } : {}),
      ...(typeof item.setAside === "number" ? { setAside: item.setAside } : {}),
      ...(typeof item.erasure?.remaining === "number" ? { erasure: { remaining: item.erasure.remaining } } : {}),
    };
  });
}

async function readMailboxWire(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
  opts: MailboxListOptions,
): Promise<MailboxWire[] | undefined> {
  const answer = await readMailboxResponse(fetchImpl, opts);
  return answer.items?.map((item) => answer.service === undefined ? item : { ...item, service: answer.service });
}

async function readMailboxResponse(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
  opts: MailboxListOptions,
): Promise<{ items?: MailboxWire[]; service?: MailboxWire["service"] }> {
  const res = await fetchImpl(mailboxListPath(opts));
  if (!res.ok) throw new Error(`the mail engine answered ${res.status} for the mailbox list`);
  return res.json();
}

function mailboxFactsOf(m: MailboxWire): MailboxFacts & FirstReadProjection {
  return {
    id: m.id,
    address: m.address,
    ...(typeof m.provider === "string" ? { provider: m.provider } : {}),
    ...(m.service !== undefined ? { service: m.service } : {}),
    ...("displayName" in m ? { displayName: m.displayName } : {}),
    ...(typeof m.senderNameOffer === "string" ? { senderNameOffer: m.senderNameOffer } : {}),
    ...(typeof m.senderNameDecidedAt === "string" ? { senderNameDecidedAt: m.senderNameDecidedAt } : {}),
    status: m.status,
    errorCode: m.errorCode ?? null,
    errorDetail: m.errorDetail ?? null,
    ...(typeof m.retryCount === "number" ? { retryCount: m.retryCount } : {}),
    ...(typeof m.failedAt === "string" || m.failedAt === null ? { failedAt: m.failedAt } : {}),
    ...(m.errorLocalServer === true ? { errorLocalServer: true } : {}),
    // Forwarded only in its whole shape: a partial one would state a count nobody measured.
    ...(isStoreRefusals(m.storeRefusals) ? { storeRefusals: m.storeRefusals } : {}),
    ...(typeof m.unreachableSince === "string" ? { unreachableSince: m.unreachableSince } : {}),
    disabledReason: m.disabledReason ?? null,
    syncBlockedReason: m.syncBlockedReason ?? null,
    syncBlockedSince: m.syncBlockedSince ?? null,
    /* ABSENT READS AS `organizer`, deliberately: every install was one before the column existed,
       and an engine that predates it cannot have demoted anybody. The dangerous default is the
       other one — a window that assumed `reader` would put a claim banner on a mailbox this
       machine is already organizing. */
    organizerRole: m.organizerRole === "reader" ? "reader" : "organizer",
    /* ── SPREAD, BECAUSE ABSENT AND `null` ARE DIFFERENT ANSWERS HERE TOO ──────────────────
     * The DTO declares `organizedBy` non-optional (`dto/types.ts`) and the service projects it
     * unconditionally, so ABSENT can only mean an engine older than the field or a body that
     * did not answer — never "nobody organizes this mailbox". Normalizing absent to null here
     * made the first-run claim question's "no answer" arm unreachable: a lagging read took the
     * screen away and the next press authorizes a takeover. The object's own fields are still
     * normalized — a present object with missing members is a shape this narrowing owns. */
    ...("organizedBy" in m
      ? {
          organizedBy: m.organizedBy
            ? {
                kind: m.organizedBy.kind ?? null,
                name: m.organizedBy.name ?? null,
                since: m.organizedBy.since ?? null,
              }
            : null,
        }
      : {}),
    organizerState: m.organizerState ?? null,
    /* Read HERE and nowhere else: one line above coerces the absent role away, and this is the
       last point at which "the engine never sent one" can be told from "the engine said
       organizer". See `MailboxFacts.legacyStandDown`. */
    legacyStandDown: m.organizerRole === undefined && m.status === "disabled" && Boolean(m.disabledReason),
    lastSyncAt: m.lastSyncAt,
    ...("firstImportProgressUntil" in m ? { firstImportProgressUntil: m.firstImportProgressUntil } : {}),
    ...("inboxCheckedAt" in m ? { inboxCheckedAt: m.inboxCheckedAt } : {}),
    ...("initialImportCompletedAt" in m
      ? { initialImportCompletedAt: m.initialImportCompletedAt }
      : {}),
    // WHAT THIS MAILBOX'S SUBMISSION SERVER SAID IT WILL ACCEPT (the connect-time probe's
    // RFC 1870 `SIZE`). Forwarded untouched, same rule as the line above: `null` is a server
    // that announced no ceiling, an ABSENT field is an engine that predates the column, and
    // the compose surface resolves both to the strict constant — but collapsing them here
    // would erase a distinction this shape documents. This field is the whole reason the
    // standalone door's attach cap can follow the user's own server instead of the hosted
    // constant; the engine has served it all along, and this narrowing used to drop it.
    ...("smtpMaxSizeBytes" in m ? { smtpMaxSizeBytes: m.smtpMaxSizeBytes } : {}),
    // Whose word on a sender is read, by the same spread: absent keeps the unsubscribe disclosure.
    ...("providerConfirms" in m ? { providerConfirms: m.providerConfirms } : {}),
    // The provider's own Junk folder (mail 0065), spread on this file's rule: absent is an
    // engine that predates the field, `null` is a mailbox with no Junk folder, and the note
    // both surfaces render is silent for either — but the distinction is not this seam's to
    // collapse. Without it the standalone door's rail and search never name the folder at all.
    ...("junkFolder" in m ? { junkFolder: m.junkFolder } : {}),
    // The recorded Sent folder (mail 0132), spread and untouched: the engine matches it exactly.
    ...("sentFolder" in m ? { sentFolder: m.sentFolder } : {}),
    /* SPREAD, on the rule this file follows for every optional field: absent means an engine that
       predates the field and has nothing to say, which is a different answer from `null`
       ("sending is settled") even though both render the same. */
    ...("sendingUnsettledReason" in m
      ? { sendingUnsettledReason: m.sendingUnsettledReason }
      : {}),
    // THE ACCOUNT'S OWN COUNT, forwarded by the same `in` spread and for a sharper version of the
    // same reason: this is the denominator of the sentence "this device holds N of M", so a `?? 0`
    // here would not merely lose a field, it would assert that the account is empty and turn the
    // strip's comparison upside down. Absent must arrive absent. This seam has dropped a field
    // exactly once before — `smtpMaxSizeBytes`, on the line above — and it did so silently.
    ...("hostedMessageCount" in m ? { hostedMessageCount: m.hostedMessageCount } : {}),
    // The ACCOUNT's first-import stamp, by the same `in` spread: absent is a door that sent none.
    ...("hostedImportCompletedAt" in m ? { hostedImportCompletedAt: m.hostedImportCompletedAt } : {}),
    // Cloud's own scan, by the same `in` spread: present-but-null is "not known yet", absent is the local door.
    ...("hostedLastSyncAt" in m ? { hostedLastSyncAt: m.hostedLastSyncAt } : {}),
    // THE IMPORT'S NUMERATOR, by the same `in` spread and for the same reason: absent means the
    // read did not ask for counts, and a `?? 0` would say the store is empty while it fills.
    ...("firstReadCounts" in m ? { firstReadCounts: m.firstReadCounts } : {}),
    ...("messageCount" in m ? { messageCount: m.messageCount } : {}),
    // ── THE FIELD THAT SAYS WHERE THE PULL ENDS ───────────────────────────────────────────
    // `serverMessageCount` is the local door's Σ of `server_exists`; unforwarded, `pullRemaining`
    // has no denominator and no surface can tell "the walk reached the end" from "still going".
    // Absent must arrive ABSENT, on `hostedMessageCount`'s rule above: a `?? 0` would claim the
    // server holds no mail — a confident wrong answer rather than a missing one.
    // A hand-written field list beside a growing wire drops fields silently, so
    // `test/desktop-facts-census.test.ts` derives the required set from `MailboxFacts` itself
    // and fails on any key this map does not forward.
    ...("serverMessageCount" in m ? { serverMessageCount: m.serverMessageCount } : {}),
    /* WHERE THE FIRST SYNC IS CONTINUING (mail 0115), by the same `in` spread: absent is an
       engine that predates the column and `null` is "no pass stopped". Unforwarded, the one
       surface that watches a large local import runs in silence between its passes. */
    ...("firstSyncStopFolder" in m ? { firstSyncStopFolder: m.firstSyncStopFolder } : {}),
    ...("organizeConsentedAt" in m ? { organizeConsentedAt: m.organizeConsentedAt } : {}),
    // THE ORGANIZER NOTICE'S PAIR, ITS RELEASE STAMP AND THE HOLDER'S ANSWER, forwarded by the
    // same `in` spread as every optional field here. The notice is a comparison of two instants
    // and the decision controls hang off the last of them, so absent must arrive absent: on an
    // engine that predates the columns the line stays silent and the controls stay withheld,
    // which is what a build that cannot tell should do.
    ...("organizerEventAt" in m ? { organizerEventAt: m.organizerEventAt } : {}),
    ...("organizerEventSeenAt" in m ? { organizerEventSeenAt: m.organizerEventSeenAt } : {}),
    ...("organizerReleasedAt" in m ? { organizerReleasedAt: m.organizerReleasedAt } : {}),
    ...("organizerParkedAt" in m ? { organizerParkedAt: m.organizerParkedAt } : {}),
    // THE TWO PENDING ASKS, forwarded by the same `in` spread: absent is an engine that predates
    // the columns and withholds the pending sentence, which is what such an engine reports.
    ...("releaseRequestedAt" in m ? { releaseRequestedAt: m.releaseRequestedAt } : {}),
    // The refusal rides only with its request (mail 0121): absent is an engine that predates the
    // column, and the pending sentence stands — which is what such an engine can truthfully say.
    ...("releaseRefusal" in m ? { releaseRefusal: m.releaseRefusal } : {}),
    ...("takeoverAuthorizedAt" in m ? { takeoverAuthorizedAt: m.takeoverAuthorizedAt } : {}),
    /* THE GAP OFFER'S COUNT (mail 0151), by the same `in` spread: absent is an engine that predates
       the column. Unforwarded, no desktop door drew the offer its engine or the account counted. */
    ...("gapLetters" in m ? { gapLetters: m.gapLetters } : {}),
    ...("gapStrangers" in m ? { gapStrangers: m.gapStrangers } : {}),
    ...("organizerChecked" in m ? { organizerChecked: m.organizerChecked } : {}),
    ...("addressIsOwn" in m ? { addressIsOwn: m.addressIsOwn } : {}),
    ...("organizerAcceptsRequests" in m ? { organizerAcceptsRequests: m.organizerAcceptsRequests } : {}),
    ...("authKind" in m ? { authKind: m.authKind } : {}),
    // Absent is none, or an engine older than the field: the form then asks only once a server has refused.
    ...("plaintextServers" in m ? { plaintextServers: m.plaintextServers } : {}),
    ...("pendingMoves" in m ? { pendingMoves: m.pendingMoves } : {}),
    // The filing SPLIT, by the same `in` spread and the same rule: an engine that predates it
    // must arrive with no key at all, so the strip falls back to the count alone rather than
    // rendering an arm with no reason in it.
    ...("filing" in m ? { filing: m.filing } : {}),
    ...("fetching" in m ? { fetching: m.fetching } : {}),
    // THE FORWARDING-DETECTION PAIR (mail 0078), forwarded by the same `in` spread and for the
    // same reason as every optional field above: absent is an engine that predates the columns
    // and must arrive absent, so the pane renders nothing rather than asserting "no episode".
    ...("inboundQuietSince" in m ? { inboundQuietSince: m.inboundQuietSince } : {}),
    ...("inboundQuietDismissedAt" in m ? { inboundQuietDismissedAt: m.inboundQuietDismissedAt } : {}),
    // ── NEVER `?? new Date()` ─────────────────────────────────────────────────────────────
    // `importFloorSpeaks` trusts an unwritten `initial_import_completed_at` absolutely for
    // `IMPORT_FLOOR_MAX_MS` (24 h) after `createdAt`. Defaulting an absent `createdAt` to NOW
    // re-based that window on every poll, so the bound could never elapse and the strip said
    // "Syncing your mail" for ever over a finished mirror.
    // The empty string is "the engine did not say", and every reader already treats an
    // unparseable stamp as unknown rather than as a time: `importFloorSpeaks`'s
    // `Number.isFinite` guard takes the CORROBORATED path, `earliest` skips it and
    // `minutesSince` answers null.
    createdAt: m.createdAt ?? "",
  };
}
