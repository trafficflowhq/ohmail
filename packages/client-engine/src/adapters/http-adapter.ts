import { platformZone } from "../zone.js";
import { IMAP_ADMISSION_WINDOW_MS } from "@ohmail/imap-admission-policy";
import { hasEditedQuotedHistory } from "@trafficflow/core/outbound-text";
import { BODY_PRELOAD_IDS_MAX, BODY_PRELOAD_LIMIT_HEADER } from "@trafficflow/core/drain-policy";
import { requireDraftQuoteEcho } from "./draft-quote-echo.js";
import { requireDraftSourceEcho } from "./draft-source-echo.js";
import type { DraftBodyRead, DraftStanding } from "./adapter.js";
import type { DraftFilesDoor } from "../draft-files-door.js";
import { saveReceipt } from "../engine/letter-save.js";
import { BODIES_IDS_MAX } from "../engine/server-wire.js";
import { narrowStoredBody as narrowBody } from "../session-body.js";
import {
  CursorExpiredError,
  FOLDER_OF_VIEW,
  isWithheldMarker,
  MutationRejectedError,
  SyncAbortedError,
  UnsupportedMutationError,
  type SyncChange,
} from "../types.js";
import type {
  ListOlderWire,
  ListTrashWire,
  RestoreFromTrashWire,
  ServerAddressOpts,
  ServerAddressWire,
  ServerSearchFacets,
  ServerSearchInit,
  ServerSearchOpts,
  ServerSearchWire,
} from "../engine.js";
import type {
  CreatedDraftRow, EngineAdapter,
  ReadIntent, SyncPage, SyncParams, WithdrawSendAnswer, ScheduleFilesAnswer,
  FetchingStanding, PullRing,
} from "./adapter.js";
import { retryAfterMsOf, retryingRead } from "./retrying-read.js";
import { isMissingOutboxTarget, logObsoleteOutboxChanges, OUTBOX_WITHDRAWN_CODE, STAGING_UNREACHABLE_CODE } from "./refusal-shape.js";
import type { WindowSyncFailure } from "../window-sync-failure.js";
import type { WindowSearchPhases } from "../search-phases.js";
import { classifyRefusal, UPDATE_ANSWER_CODES, type RefusalKind, type UpdateAnswerCode } from "./refusal-shape.js";
import { sessionEndedResponse } from "../session-gate.js";
import { sendFingerprint } from "../send-fingerprint.js";
import { responseBlob } from "../bytes-blob.js";
import { readTimelineWire, type StoreMonthSeek, type StoreTimeline } from "../store-pages.js";
import { waitingRequestsOf } from "../organizer-requests-wire.js";
import { PUBLISHED_RULE_ID } from "@trafficflow/core/rule-order";
import type {
  AddressSearchResult,
  AnswerOf,
  AttachmentWire,
  AutoFiledItemWire,
  AutoFiledUndoWire,
  AutoFiledWire,
  CalendarConnectBody,
  CalendarConnectionRecord,
  CalendarEventAct,
  CalendarProposalAct,
  CalendarPatchBody,
  CalendarRecord,
  CalendarSettingsWire,
  CalendarSignInBody,
  CalendarWay,
  CalendarWriteAnswer,
  ComposeAttachment,
  DraftPressSeen,
  EngineMessage,
  EngineMutation,
  HeldReleaseGroupWire,
  HeldReleaseResultWire,
  HeldReleaseSenderWire,
  HeldReleaseWire,
  MessageBodyBatchWire,
  MessageBodyWire,
  MessageDTO,
  MutationAnswer,
  MutationOutcome,
  MutationQueued,
  OhmailView,
  PlaceSuggestAnswer,
  PlaceSuggestBody,
  RequestOf,
  RouteName,
  RuleEntity as RuleDTO,
  ScreenerWaitingItemWire,
  ScreenerWaitingWire,
  ScheduledFilesPage,
  SearchPlaceCount,
  SearchResult,
  StayedWire,
  SyncSnapshotPage,
  UnscreenedGroupWire,
  UnscreenedPileWire,
  UnscreenedResultWire,
  UnscreenedWire,
  UnsubscribeRefusal,
  UnsubscribeResult,
  Untrusted,
  WaitingRequestWire,
} from "@ohmail/wire";
import { wireFailed } from "../wire-reask.js";
import { routePath, type CallOf, type WireCall } from "./route-path.js";
import { calendarWaysOf, type CalendarSetupTransport } from "../calendar-connect.js";
import { calendarWindowOf } from "../calendar-window.js";
import { plannedNames } from "../mutations.js";
import type { SnapshotParams } from "../engine/server-wire.js";

/**
 * The pull answer's `fetching`, as the wire gave it: `null` stays null (this server does not say),
 * a readable object is carried, and anything else is `undefined`, the absent key of an older
 * server. A shape this build cannot read is never turned into "not behind".
 */
function fetchingOf(wire: unknown): FetchingStanding | null | undefined {
  if (wire === null) return null;
  if (typeof wire !== "object" || wire === undefined) return undefined;
  const { behind, since } = wire as { behind?: unknown; since?: unknown };
  if (typeof behind !== "boolean") return undefined;
  return { behind, since: typeof since === "string" ? since : null };
}

function serviceOf(wire: unknown): PullRing["service"] | undefined {
  if (wire === null) return null;
  if (typeof wire !== "object" || wire === undefined) return undefined;
  const s = wire as { state?: unknown; since?: unknown; until?: unknown };
  if (s.state !== "ok" && s.state !== "updating" && s.state !== "catching_up" && s.state !== "delayed") return undefined;
  return {
    state: s.state,
    since: typeof s.since === "string" ? s.since : null,
    until: typeof s.until === "string" ? s.until : null,
  };
}

/** The unsubscribe requests a decision's answer says did not go through; nothing where it says none, or nothing. */
function unsubscribesLeft(answer: unknown): { unsubscribesLeft?: number } {
  const said = (answer as { unsubscribed?: { done?: unknown; of?: unknown } | null } | null)?.unsubscribed;
  const left = typeof said?.done === "number" && typeof said.of === "number" ? said.of - said.done : 0;
  return left > 0 ? { unsubscribesLeft: left } : {};
}

/**
 * Where a rule verb goes: a row's id, or a published rule's address with its key in the body. A
 * `held:` id that carries no key names nothing the server holds and is refused here, unsent.
 */
function ruleAddress(m: { ruleId: string; key?: unknown }): string {
  if (m.key !== undefined) return PUBLISHED_RULE_ID;
  if (m.ruleId.startsWith("held:")) {
    throw new MutationRejectedError("a published rule is changed by its key", { status: 400, code: "validation_failed" });
  }
  return m.ruleId;
}

/** The store's facets, read defensively; `null` when the answer carried none (the page part). */
function facetsOf(wire: unknown): ServerSearchFacets | null {
  if (typeof wire !== "object" || wire === null) return null;
  const w = wire as { folder?: unknown; sender?: unknown; hasAttachments?: unknown; unread?: unknown };
  const pair = (x: unknown) => {
    const p = x as { true?: unknown; false?: unknown } | null;
    return { true: typeof p?.true === "number" ? p.true : 0, false: typeof p?.false === "number" ? p.false : 0 };
  };
  // No prototype: a folder named `__proto__` on the wire is a folder, not the prototype chain.
  const folder: Record<string, number> = Object.create(null);
  if (typeof w.folder === "object" && w.folder !== null) {
    for (const [k, v] of Object.entries(w.folder as Record<string, unknown>)) if (typeof v === "number") folder[k] = v;
  }
  const sender = Array.isArray(w.sender)
    ? (w.sender as { address?: unknown; count?: unknown }[])
      .filter((x) => typeof x?.address === "string" && typeof x?.count === "number")
      .map((x) => ({ address: x.address as string, count: x.count as number }))
    : [];
  return { folder, sender, hasAttachments: pair(w.hasAttachments), unread: pair(w.unread) };
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface HttpAdapterOptions {
  /** The host may supply one authenticated first page for this exact mirror cursor. */
  firstPage?: (mode: "snapshot" | "delta", since?: string, types?: readonly string[], limit?: number) => Promise<Response | undefined>;
  calendarOnly?: boolean;
  /** e.g. "" (same origin), "/api/v1", or "http://localhost" in tests. */
  baseUrl?: string;
  /** Only the web host offers writes to account-wide calendar settings. */
  saveCalendarSettings?: CalendarSetupTransport["saveCalendarSettings"];
  /** Injectable fetch — tests bridge it straight into `app.handle`; the future
   *  localhost engine points it at 127.0.0.1. Defaults to global fetch. */
  fetch?: FetchLike;
  /** Cookie reader for the double-submit CSRF token; defaults to document.cookie. */
  getCookie?: (name: string) => string | null;
  /** Cookie carrying the CSRF token (contract §1.3). */
  csrfCookieName?: string;
  /**
   * The wait a retried READ takes, for a guard that must assert the interval rather than sit
   * through it. Production leaves it unset and the wrapper uses `setTimeout`.
   */
  readWaitFor?: (ms: number) => Promise<void>;
  /**
   * The wait a send's save takes when the server put it off ({@link SAVE_PUT_OFF_WAIT_MAX_MS}), for
   * a guard that must assert the interval. Production leaves it unset and `setTimeout` waits.
   */
  saveWaitFor?: (ms: number) => Promise<void>;
  /**
   * The reader's IANA zone, asked at each History rail read so its months are the ones the rows
   * are dated in. Defaults to the platform's zone, the one every stamp renders in.
   */
  readerZone?: () => string | null;
  /** Extra headers on every request (e.g. Authorization for bearer mode). */
  headers?: () => Record<string, string>;
  /**
   * May this client stage attachment bytes out of the send request?
   * Default: no. On, a send whose base64 bytes exceed the request-body
   * limit mints a ticket per file (`POST /attachments/staging`), PUTs the
   * bytes at the given URL and sends references — the ceiling becomes the
   * mailbox's own announced limit. The default is the safety property: this
   * adapter is both desktop doors' transport — the standalone engine has no
   * object storage, the cloud door must forward sends byte-identical — and
   * neither passes options, so neither stages; the browser opts in.
   */
  stageAttachments?: boolean;
  /** A send's own writes ask the door to answer before its copy echoes them (`x-ohmail-echo: later`). */
  sendEchoLater?: boolean;
  /** A desktop copy can echo a confirmed move, read or decision after answering. */
  copyEchoLater?: boolean;
  /**
   * May this client PUT a staged upload to this URL? Asked before each PUT; a grant it refuses ends
   * the send (`staging_refused`) instead of failing the same way on every retry. The browser passes
   * its page policy's answer (`engine-config.ts`); absent, every grant is admitted.
   */
  uploadAdmits?: (url: string) => boolean;
  /**
   * THE TRANSPORT A STAGED UPLOAD RIDES — a plain fetch that adds nothing. Absent, the adapter's own
   * `fetch` carries it, as it always has. A host whose `fetch` stamps a credential on every URL (the
   * phone's bearer manager) passes one here, so the storage host never sees that credential.
   */
  uploadFetch?: FetchLike;
  /**
   * Where a window's failed pull is reported ({@link EngineAdapter.reportSyncFailure}). Set by the
   * desktop's bridge adapter, which posts the record to the local engine; absent on the hosted
   * client, so `reportSyncFailure` is absent too and no request is ever made for it.
   */
  syncFailureSink?: (record: WindowSyncFailure) => Promise<void>;
  /** Where a Search's timings go ({@link EngineAdapter.reportSearchPhases}); the desktop's sink only. */
  searchPhasesSink?: (record: WindowSearchPhases) => Promise<void>;
  /**
   * MAY THIS CLIENT ASK AT ALL? Consulted before every request, and `false` answers it with
   * {@link sessionEndedResponse} — the server's own 401 shape — without touching the wire.
   *
   * A client whose session is over has no door that can succeed and several that keep trying:
   * sync drains, body reads, attachment lists, each classified and retried by machinery that is
   * right about a server and wrong about a session. Default `true` for ever — the standalone
   * desktop and the paired phone have no Cloud session to lose. The browser passes one
   * (`engine-config.ts`).
   */
  mayAsk?: () => boolean;
  /**
   * A DEADLINE ON THE DRAIN'S TWO READS, `GET /sync` and `GET /sync/snapshot`: the answer within
   * `answerMs`, then its body within `bodyMs`. Either one aborts the request and rejects with a
   * retryable `timeout`, which the drive reports as a failed drain. Absent, nothing changes: the
   * browser opts in (`engine-config.ts`), the desktop bridge bounds its own requests, and the
   * engine's `DRAIN_REQUEST_CEILING_MS` is the belt for every door.
   */
  syncDeadlines?: { answerMs: number; bodyMs: number };
  /**
   * ASK `GET /hello` BEFORE A FORWARD THAT NAMES ITS PARTS, on every attempt: a server that does not
   * announce `forwardParts` would send every file. Off by default (the phone asks on its own door);
   * on, {@link HttpAdapter.forwardPartsAnnounced} exists too.
   */
  forwardPartsCheck?: boolean;
  /**
   * SEND LATER MAY CARRY FILES where the door says it keeps them (`GET /hello`: `scheduleFiles` on
   * the desktop's own engine, `scheduleFilesDays` on a server, mail 0179, 0180): a letter with files
   * is scheduled at `/drafts/:id/schedule-with-files`, inside the announced horizon, the door asked
   * on every attempt. Off by default, and then such a schedule is refused before any request. On,
   * {@link HttpAdapter.scheduleFilesAnnounced} exists too. Every door's client sets it.
   */
  scheduleFilesCheck?: boolean;
}

function defaultGetCookie(name: string): string | null {
  const doc = (globalThis as { document?: { cookie?: string } }).document;
  if (!doc?.cookie) return null;
  // The `__Host-` spelling wins when both are present: only this host can have set it.
  let bare: string | null = null;
  for (const part of doc.cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === `__Host-${name}`) return part.slice(eq + 1).trim();
    if (key === name && bare === null) bare = part.slice(eq + 1).trim();
  }
  return bare;
}

interface WireError {
  /** `details` is the refusal's structured facts — opaque here, read by the surface that knows the code. */
  error?: { code?: string; message?: string; retryable?: boolean; details?: unknown };
}

// ── the two view vocabularies ──────────────────────────────────────────────
//
// Two names for every pile, overlapping in exactly one place. The client's
// vocabulary is {@link OhmailView} (`ohbox`, `reads`, `receipts`, `screener`,
// `screened`, `spam`); the server's message-list route speaks another, and
// the only shared name is `screened` — so a client that puts its own word on
// the wire works for one view out of six. The translation happens here, in
// the wire client: nothing above this file should know the server's words.

/**
 * The server's message-view vocabulary, mirrored from the `MessageView` union its message-list
 * service declares.
 *
 * Seven names, of which this client asks for five. `new_for_you` and `previously_seen` are the
 * server's unread/read split of the Imbox; the client makes that split itself, out of the mirror
 * it already has, so it never asks for them. They are named here anyway because this type's job
 * is to be a faithful copy of the server's list — a partial copy would make the drift check below
 * pass while the vocabularies diverged.
 */
export type ServerMessageView =
  | "imbox" | "feed" | "paper_trail" | "screened" | "quarantine"
  | "new_for_you" | "previously_seen";

/**
 * Client view → server view, the one place the two vocabularies meet.
 * `null` means the server has no message-list for that view — a real answer:
 * `screener` is a queue of senders at the door, not a pile of mail with a
 * paging cursor. A request would be refused, so none is made. Exhaustive by
 * `Record<OhmailView, …>`: adding a view without deciding what the server
 * calls it does not compile.
 */
export const SERVER_VIEW_OF: Record<OhmailView, ServerMessageView | null> = {
  ohbox: "imbox",
  reads: "feed",
  receipts: "paper_trail",
  screened: "screened",
  spam: "quarantine",
  screener: null,
};

/**
 * How long the client waits for `GET /messages/:id/attachments`. `fetch` has
 * no default deadline, so a request the server accepts and never answers (a
 * dead proxy, a half-open connection) left `loadAttachments` in
 * `{state: "loading"}` for the life of the tab, with no bound anywhere on
 * the path. Twelve seconds is chosen against the user, not derived from
 * `maxDuration`: the route is `cost: "read"`, one indexed row, fired on
 * every message open — 12 s leaves room for a cold lambda on a slow mobile
 * link (~8 s floor) and stays short of "the app is broken, reload".
 */
export const ATTACHMENT_LIST_TIMEOUT_MS = 12_000;

/** One page of a scheduled letter's files, 3 MiB at most: time for a slow phone link. */
export const SCHEDULED_FILES_PAGE_TIMEOUT_MS = 90_000;

/** Allow the admission slot to expire before inviting a retry on silent response headers. */
export const ATTACHMENT_HEADERS_TIMEOUT_MS = IMAP_ADMISSION_WINDOW_MS + 15_000;

/** Restart the silence deadline with each piece of the attachment body. */
export const ATTACHMENT_IDLE_MS = 30_000;

/**
 * How long the client waits for `GET /messages/:id/attachments`. `fetch`
 * has no default deadline, so a request the server accepts and never
 * answers (a dead proxy, a half-open connection) left `loadAttachments` in
 * `{state: "loading"}` for the life of the tab. Twelve seconds is chosen
 * against the user, not derived from `maxDuration`: the route is
 * `cost: "read"`, one indexed row, fired on every message open — 12 s
 * leaves room for a cold lambda on a slow mobile link (~8 s floor) and
 * stays short of "the app is broken, reload".
 */
export const BODY_FETCH_TIMEOUT_MS = 12_000;

/**
 * The worker-doorbell ring (`POST /sync/pull`). Shorter than the read deadlines: the route is
 * one guarded UPDATE — nothing streams — and the ring is an ACCELERANT in front of a sync that
 * proceeds regardless, so a slow answer is worth less than the gesture staying live. 8 s keeps
 * a cold serverless start inside the window and still leaves the webapp's 30 s settle cap
 * meaningfully about the SCAN rather than about the POST.
 */
export const PULL_RING_TIMEOUT_MS = 8_000;

/**
 * The longest a send waits for a save the server put off (a 503 or a 429 naming its wait) before it
 * saves once more. The API names 5 s when its database is busy; a longer wait named by anything in
 * front of it is not sat through inside a press.
 */
export const SAVE_PUT_OFF_WAIT_MAX_MS = 10_000;

/** How long a Cancel's question to the server may take before it is `unreachable` (asked again later). */
export const WITHDRAW_SEND_TIMEOUT_MS = 12_000;

/** How long a forward that names its parts waits for `GET /hello`; the engine puts no limit on a send. */
export const FORWARD_PARTS_HELLO_MS = 8_000;
/** Naming a draft's file or taking it off; and one piece of a megabyte on a slow line. A write that ran out may have arrived. */
export const DRAFT_FILE_ACT_MS = 30_000;
export const DRAFT_FILE_PIECE_MS = 120_000;

/**
 * HOW LONG `GET /sync` AND `GET /sync/snapshot` MAY TAKE TO ANSWER, on a door that asks for a bound
 * ({@link HttpAdapterOptions.syncDeadlines}). A request sent over a connection that died silently
 * (sleep, a network change) never answers, and the drive awaiting it held every later drain and
 * outbox replay until a reload. 30 s covers a cold start and the `db_busy` retries (two 5 s waits).
 */
export const SYNC_ANSWER_TIMEOUT_MS = 30_000;

/**
 * How long an answered drain page's BODY may take to arrive, counted from the answer: a dense backlog
 * page (2000 rows, a megabyte or two) can take longer than {@link SYNC_ANSWER_TIMEOUT_MS} on a slow
 * link, while a dead connection never answers at all.
 */
export const SYNC_BODY_TIMEOUT_MS = 60_000;

/**
 * How long the client waits for `GET /messages/:id/body` — the same silence
 * as {@link ATTACHMENT_LIST_TIMEOUT_MS}, on the route that shows a reader
 * the message, where the stuck spinner is unrecoverable: the single-flight
 * map clears in the request's own `.finally`, so a hung request keeps its
 * entry for the tab's life and even Retry joins the promise that never
 * settles — this deadline makes `loading` a state that ends. Twelve, not
 * longer: the same read cost class as its sibling, the response is gzipped,
 * and timing out late costs the reader those seconds with nothing offered.
 */
/**
 * THE FIVE ANSWERS `POST /drafts/:id/send` SPEAKS. Anything else at a status that says the server
 * ACTED is ambiguity — see the guard that reads this set.
 *
 * Named as a set rather than inlined because the guard sits ABOVE the per-status branches (it has
 * to, or `draftForKey` is already gone by the time it runs) and would otherwise swallow the very
 * answers those branches exist to handle. It did: lifting the guard turned a `409 {status:"failed"}`
 * — a definitively-undelivered attempt, terminal and NOT retryable — into a retryable
 * `send_in_flight`, and the existing send suite said so immediately.
 */
const SEND_WIRE_STATUSES = new Set(["sent", "unverified", "queued", "in_flight", "failed"]);

/**
 * THE SAVE REFUSALS THE EDIT ITSELF CAUSED, as `DraftsService.update` raises them before it reads
 * the row: a field it cannot take (400 `validation_failed` — subject, body, html, an address, the
 * mailbox, a reply and a forward at once) or a size over a bound (413 `draft_too_large`, 413
 * `payload_too_large` — the body, the recipient list). Any other refusal says nothing about the
 * words and is retried under the key (`drafts-sent-words-frozen.test.ts` pins each code).
 */
export const EDIT_OWN_REFUSALS = new Set(["400 validation_failed", "413 draft_too_large", "413 payload_too_large"]);

/**
 * Edited quotes include both fields so servers that cannot keep the edit reject the write.
 * Otherwise one of `body`/`html` goes on the wire. `html: null` (kept by `Engine.enrich` only for a row
 * the mirror holds as formatted) rides beside `body` and makes that row plain.
 */
function bodyOnWire(m: { body: string; html?: string | null }): { html: string; body?: string } | { body: string; html?: null } {
  if (typeof m.html === "string" && m.html !== "") {
    return hasEditedQuotedHistory(m.html) ? { html: m.html, body: m.body } : { html: m.html };
  }
  return m.html === null ? { body: m.body, html: null } : { body: m.body };
}

/** `POST /drafts/:id/send` answers this shape at 200 AND at 409 — never the error envelope. A server may state fewer fields. */
type SendWire = Partial<AnswerOf<"POST /drafts/:id/send">>;

const SENT_COPY_STATES: ReadonlySet<string> = new Set(["filed", "pending", "missing"]);
/** The reasons a server names for a copy not filed; any other value is dropped. */
const SENT_COPY_REASONS: ReadonlySet<string> = new Set(["too_big", "full", "refused", "unreachable"]);

/**
 * A 2xx whose body will not parse is ambiguity, not a refusal: the server
 * acted and we cannot read what it said — the row may exist, the ticket may
 * be minted. Letting the raw SyntaxError escape made `dispatch` wrap it as
 * `retryable: false`, so the client dropped its Idempotency-Key and the next
 * attempt created a second draft. Retryable, under the same key, carrying
 * the response's own status so the give-up ceiling can attribute it. See
 * the send route's equivalent arm.
 */
async function readJsonOrAmbiguous<T>(res: Response, what: string): Promise<T> {
  try {
    const body = (await res.json()) as T;
    // A body that PARSES but is not an object — `null`, a bare string, a number — is the same
    // ambiguity as one that will not parse, and it used to be worse: `null` threw a TypeError on
    // the first field access, which `dispatch` wrapped as a terminal refusal. The server acted and
    // we cannot read what it said; a create that may already exist must not be reported as one
    // that does not.
    if (body === null || typeof body !== "object") throw new Error("unusable body");
    return body;
  } catch {
    throw new MutationRejectedError(
      `We could not read the server's answer to this ${what}. ohmail will ask again under the same key.`,
      { status: res.status, code: "unreadable_response", retryable: true, retryAfterMs: retryAfterMsOf(res) },
    );
  }
}

/**
 * The real protocol (api-contract.md): `GET /sync?since=` with 410 → CursorExpired,
 * mutations with a client `Idempotency-Key`, `X-CSRF-Token` echoed from the
 * `tf_csrf` cookie on unsafe requests (cookie-auth web mode; bearer is exempt
 * server-side, sending it is harmless), and `X-Sync-Seq` awareness (§3.4) so the
 * engine can apply the read-your-writes echo immediately.
 */
export class HttpAdapter implements EngineAdapter {
  private readonly baseUrl: string;
  private readonly firstPage: HttpAdapterOptions["firstPage"];
  private readonly fetchImpl: FetchLike;
  /**
   * The SAME transport with {@link retryingRead} around it — used for GETs and nothing else.
   *
   * Built once in the constructor rather than per call so there is one wrapper per adapter, and
   * kept beside `fetchImpl` rather than replacing it because the wrapper REFUSES a write.
   */
  private readonly readImpl: FetchLike;
  /** {@link HttpAdapterOptions.saveWaitFor}, resolved once. */
  private readonly saveWaitFor: (ms: number) => Promise<void>;
  private readonly getCookie: (name: string) => string | null;
  private readonly readerZone: () => string | null;
  private readonly csrfCookieName: string;
  private readonly extraHeaders: () => Record<string, string>;
  /** See {@link HttpAdapterOptions.stageAttachments}. `false` unless a host asked for it. */
  private readonly stageAttachments: boolean;
  private readonly sendEchoLater: boolean;
  private readonly copyEchoLater: boolean;
  /** See {@link HttpAdapterOptions.uploadAdmits}. Admits every grant unless a host supplied one. */
  private readonly uploadAdmits: (url: string) => boolean;
  /** See {@link HttpAdapterOptions.uploadFetch}. */
  private readonly uploadFetch: FetchLike;
  /** See {@link HttpAdapterOptions.mayAsk}. `() => true` unless a host supplied one. */
  private readonly mayAsk: () => boolean;
  /** See {@link HttpAdapterOptions.syncDeadlines}. `null` unless a host asked for them. */
  private readonly syncDeadlines: { answerMs: number; bodyMs: number } | null;
  /** Highest X-Sync-Seq observed across mutations — converged once the /sync cursor reaches it. */
  lastSyncSeq: number | null = null;
  /**
   * `Idempotency-Key → draftId` for in-flight sends. A send is TWO requests — create the draft, then send it — and
   * only the second is idempotent server-side (`POST /drafts` is not `idempotent`-marked, so `withIdempotency`
   * short-circuits and a replay writes a SECOND draft). Remembering the draft this key already created means the
   * engine's retry re-sends the same draft instead of minting another. A reload re-seeds it from the outbox row's
   * `createdRow`. A resume whose words differ from {@link fingerprintForKey} PUTs them first, and the SERVER decides
   * whether they still may land: a row a reservation already holds answers 409, never a rewrite. Never a second
   * delivery either way — `outbound_sends` is UNIQUE on `(accountId, idempotencyKey)`.
   */
  private readonly draftForKey = new Map<string, string>();
  /**
   * THE WORDS THE ROW UNDER THIS KEY HOLDS, as {@link sendFingerprint} of the mutation that last wrote it (the create
   * or an accepted PUT). Absent means unknown, and unknown PUTs — the conservative arm. Keyed and cleared with
   * {@link draftForKey}.
   */
  private readonly fingerprintForKey = new Map<string, string>();
  /**
   * THE ROW VERSION THIS SEND WAS COMPOSED AGAINST, per Idempotency-Key — the revision the PUT (or
   * the create) answered with, carried on the send so the server can refuse a row another window
   * rewrote in between. Keyed and cleared exactly as `draftForKey` is, so a same-key retry vouches
   * for the same row and the map cannot outlive the sends it belongs to.
   */
  private readonly revisionForKey = new Map<string, string>();
  /**
   * THE LAST ROW VERSION THIS CLIENT WAS TOLD, per draft id — what a send falls back to when its
   * own PUT failed. Every successful save already answers with the row's revision and the autosave
   * used to discard it; remembering it is what lets such a press vouch for a version this client
   * SAW rather than for nothing, so another window's row is refused instead of delivered. It is
   * never a fresh read: a revision nobody showed this client is a version it cannot vouch for.
   * Bounded at {@link DRAFT_REVISIONS_KEPT}, oldest evicted — an unbounded map on a long-lived
   * shell is its own defect, and a draft older than the last few dozen saved is one whose press
   * refuses and asks for a save, which is the safe answer.
   */
  private readonly revisionForDraft = new Map<string, string>();
  /** How many drafts' revisions are kept. Far above any one composing session's rows. */
  private static readonly DRAFT_REVISIONS_KEPT = 64;
  /**
   * EACH VERSION CHANGE THIS CLIENT'S OWN SAVES CAUSED, per row: from → to. A save queued offline,
   * or retried after a lost answer, states the version its editor saw; moved forward along this
   * chain it never refuses against this client's own earlier save. Bounded: 64 rows × 32 steps.
   * `last` is where this client's latest save left the row: the version is a digest of the words,
   * so words typed back to an earlier text make the chain a cycle, and the walk stops at `last`.
   */
  private readonly ownSteps = new Map<string, { steps: Map<string, string>; last: string }>();

  private noteOwnStep(row: string, from: string | undefined, to: unknown): void {
    if (!from || typeof to !== "string" || to === "" || to === from) return;
    const steps = this.ownSteps.get(row)?.steps ?? new Map<string, string>();
    this.ownSteps.delete(row);
    this.ownSteps.set(row, { steps, last: to });
    steps.delete(from);
    steps.set(from, to);
    while (steps.size > 32) steps.delete(steps.keys().next().value!);
    while (this.ownSteps.size > HttpAdapter.DRAFT_REVISIONS_KEPT) this.ownSteps.delete(this.ownSteps.keys().next().value!);
  }

  /** A stated version, moved forward along this client's own saves of the row, never past the latest. */
  private ownVersion(row: string, stated: string | undefined): string | undefined {
    const own = this.ownSteps.get(row);
    let at = stated;
    for (let i = 0; at !== undefined && at !== own?.last && own?.steps.has(at) && i < 32; i += 1) at = own.steps.get(at);
    return at;
  }

  /** One send key's per-request memory, dropped together — the two maps have one lifetime. */
  private forgetSendKey(key: string): void {
    this.draftForKey.delete(key);
    this.revisionForKey.delete(key);
    this.fingerprintForKey.delete(key);
  }

  /**
   * Record a revision the server named for a row — insertion-ordered, oldest dropped at the cap.
   * A non-string or empty value is no observation and is ignored: an API that predates the field
   * leaves this client exactly where it was.
   */
  private noteDraftRevision(draftId: string, revision: unknown): void {
    if (typeof revision !== "string" || revision.length === 0) return;
    this.revisionForDraft.delete(draftId);
    this.revisionForDraft.set(draftId, revision);
    while (this.revisionForDraft.size > HttpAdapter.DRAFT_REVISIONS_KEPT) {
      const oldest = this.revisionForDraft.keys().next();
      if (oldest.done) break;
      this.revisionForDraft.delete(oldest.value);
    }
  }
  /**
   * Keys whose `POST /drafts` went out and came back unreadable.
   *
   * `POST /drafts` is NOT idempotent — it ignores the key it is given — so a retry under the same
   * key creates a second draft rather than returning the first. This is what stops that: the key
   * is remembered, and the next attempt refuses instead of repeating a create the server may
   * already have committed.
   */
  private readonly createAttempted = new Set<string>();

  private readonly calendarOnly: boolean;
  private readonly saveCalendarSettings: CalendarSetupTransport["saveCalendarSettings"];

  constructor(opts: HttpAdapterOptions = {}) {
    this.firstPage = opts.firstPage;
    this.calendarOnly = opts.calendarOnly === true;
    this.saveCalendarSettings = opts.saveCalendarSettings;
    this.baseUrl = (opts.baseUrl ?? "").replace(/\/$/, "");
    const injected = opts.fetch;
    const global = globalThis.fetch as FetchLike | undefined;
    if (!injected && !global) throw new Error("no fetch implementation available — pass HttpAdapterOptions.fetch");
    // BIND THE GLOBAL. `request()` calls this through `this.fetchImpl(...)`, which makes the
    // receiver the adapter — and a browser's native `fetch` refuses any receiver that is not
    // its own global: "Failed to execute 'fetch' on 'Window': Illegal invocation", thrown
    // BEFORE a request leaves. Every test injects `opts.fetch` (a plain function, which has no
    // receiver requirement), so this default branch only ever ran in a browser and no suite
    // could see it. It made the Cloud client's `/sync` drain die on its first call, silently.
    this.fetchImpl = injected ?? (global!.bind(globalThis) as FetchLike);
    this.readImpl = retryingRead(this.fetchImpl, {
      ...(opts.readWaitFor ? { waitFor: opts.readWaitFor } : {}),
    });
    this.saveWaitFor = opts.saveWaitFor ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    this.readerZone = opts.readerZone ?? platformZone;
    this.getCookie = opts.getCookie ?? defaultGetCookie;
    this.csrfCookieName = opts.csrfCookieName ?? "tf_csrf";
    this.extraHeaders = opts.headers ?? (() => ({}));
    // `=== true` rather than `?? false`, so nothing truthy-but-not-boolean can turn this on.
    this.stageAttachments = opts.stageAttachments === true;
    this.sendEchoLater = opts.sendEchoLater === true;
    this.copyEchoLater = opts.copyEchoLater === true;
    this.uploadAdmits = opts.uploadAdmits ?? (() => true);
    this.uploadFetch = opts.uploadFetch ?? this.fetchImpl;
    // The capability EXISTS only where a sink was given, so `typeof adapter.reportSyncFailure`
    // answers the engine's question the way `requestPull` does: absent means "no door for this".
    if (opts.syncFailureSink) {
      const sink = opts.syncFailureSink;
      this.reportSyncFailure = (record: WindowSyncFailure): Promise<void> => sink(record);
    }
    if (opts.searchPhasesSink) {
      const sink = opts.searchPhasesSink;
      this.reportSearchPhases = (record: WindowSearchPhases): Promise<void> => sink(record);
    }
    this.mayAsk = opts.mayAsk ?? (() => true);
    this.syncDeadlines = opts.syncDeadlines ?? null;
    this.forwardPartsCheck = opts.forwardPartsCheck === true;
    if (this.forwardPartsCheck) this.forwardPartsAnnounced = () => this.askForwardParts();
    this.scheduleFilesCheck = opts.scheduleFilesCheck === true;
    if (this.scheduleFilesCheck) this.scheduleFilesAnnounced = () => this.askScheduleFiles();
  }

  /** See {@link HttpAdapterOptions.scheduleFilesCheck}; present only where it is on. */
  scheduleFilesAnnounced?: () => Promise<ScheduleFilesAnswer | null>;
  private readonly scheduleFilesCheck: boolean;

  /** What this adapter's own `/hello` says about keeping a letter's files; `null` when there is no answer. */
  private async askScheduleFiles(): Promise<ScheduleFilesAnswer | null> {
    try {
      return await this.withDeadline(FORWARD_PARTS_HELLO_MS, async (signal) => {
        const res = await this.call("GET /hello", signal ? { signal } : {});
        if (!res.ok) return null;
        const body = await this.readUntrusted<"GET /hello">(res).catch(() => null);
        if (body?.product !== "ohmail") return null;
        const days = body.features?.scheduleFilesDays;
        const horizon = typeof days === "number" && Number.isInteger(days) && days > 0 ? days : null;
        return { kept: body.features?.scheduleFiles === true || horizon !== null, days: horizon };
      });
    } catch {
      return null;
    }
  }

  /** See {@link HttpAdapterOptions.forwardPartsCheck}; present only where it is on. */
  forwardPartsAnnounced?: () => Promise<boolean | null>;
  private readonly forwardPartsCheck: boolean;

  /**
   * DOES THIS SERVER SEND ONLY THE FORWARDED PARTS A SEND NAMES — `features.forwardParts` on
   * `GET /hello`, through this adapter's own transport, so it is the server that will send. `false`
   * only from ohmail's own `/hello` without it; anything else (network, deadline, a non-2xx, a body
   * that is not ohmail's) is `null`, no answer.
   */
  private async askForwardParts(): Promise<boolean | null> {
    try {
      return await this.withDeadline(FORWARD_PARTS_HELLO_MS, async (signal) => {
        const res = await this.call("GET /hello", signal ? { signal } : {});
        if (!res.ok) return null;
        const body = await this.readUntrusted<"GET /hello">(res).catch(() => null);
        return body?.product === "ohmail" ? body.features?.forwardParts === true : null;
      });
    } catch {
      return null;
    }
  }

  /** The files of drafts on the account's server ({@link DraftFilesDoor}). */
  readonly draftFiles: DraftFilesDoor = {
    kept: async () => {
      try {
        return await this.withDeadline(FORWARD_PARTS_HELLO_MS, async (signal) => {
          const res = await this.call("GET /hello", signal ? { signal } : {});
          const body = res.ok ? await this.readUntrusted<"GET /hello">(res).catch(() => null) : null;
          return body?.product === "ohmail" ? body.features?.draftFiles === true : null;
        });
      } catch {
        return null;
      }
    },
    announce: (draftId, body, signal) => this.fileCall(DRAFT_FILE_ACT_MS, signal, async (until) => {
      const res = await this.call("POST /drafts/:id/files", { params: { id: draftId }, body, signal: until });
      if (!res.ok) throw await this.rejectionOf(res);
      return { answer: await this.readAnswer<"POST /drafts/:id/files">(res), seq: this.noteSeq(res) };
    }),
    piece: (draftId, file, body, signal) => this.fileCall(DRAFT_FILE_PIECE_MS, signal, async (until) => {
      const res = await this.call("POST /drafts/:id/files/:fileId/pieces", { params: { id: draftId, fileId: file }, body, signal: until });
      if (!res.ok) throw await this.rejectionOf(res);
      return { file: await this.readAnswer<"POST /drafts/:id/files/:fileId/pieces">(res), seq: this.noteSeq(res) };
    }),
    read: (draftId, file, piece, signal) => this.fileCall(DRAFT_FILE_PIECE_MS, signal, async (until) => {
      const res = await this.call("GET /drafts/:id/files/:fileId", {
        params: { id: draftId, fileId: file }, query: `piece=${piece}`, signal: until,
      });
      if (!res.ok) throw await this.rejectionOf(res, "read");
      return this.readAnswer<"GET /drafts/:id/files/:fileId">(res);
    }),
    remove: (draftId, file, signal) => this.fileCall(DRAFT_FILE_ACT_MS, signal, async (until) => {
      const res = await this.call("DELETE /drafts/:id/files/:fileId", { params: { id: draftId, fileId: file }, signal: until });
      if (!res.ok) throw await this.rejectionOf(res);
      this.noteSeq(res);
    }),
  };

  /**
   * AN ANSWER BROKEN OFF AFTER ITS FIRST BYTES IS THE WIRE'S FAILURE, as a request that never got through is: reading a
   * body raises the runtime's own error, which names no refusal and no way on. `json` adds the decoder's own `SyntaxError`
   * — a stream that ends inside the JSON, clean or not, is the same broken-off answer; without it a byte read keeps its
   * exact handling.
   */
  private async read<T>(body: Promise<T>, json = false): Promise<T> {
    try {
      return await body;
    } catch (err) {
      if (err instanceof MutationRejectedError) throw err;
      const named = (err as Error | null)?.name ?? null;
      if (!json && !wireFailed(named)) throw err;
      throw new MutationRejectedError(`the answer broke off: ${String(err)}`, { code: "network", retryable: true });
    }
  }

  /** A call about a file ends at its deadline or with the caller's own signal, whichever comes first. */
  private fileCall<T>(ms: number, signal: AbortSignal | undefined, run: (until: AbortSignal | undefined) => Promise<T>): Promise<T> {
    return this.withDeadline(ms, (deadline) => {
      if (signal === undefined || deadline === undefined) return run(signal ?? deadline);
      const both = new AbortController();
      const end = (): void => both.abort();
      if (signal.aborted) end();
      signal.addEventListener("abort", end);
      deadline.addEventListener("abort", end);
      return run(both.signal).finally(() => {
        signal.removeEventListener("abort", end);
        deadline.removeEventListener("abort", end);
      });
    });
  }

  /** See {@link HttpAdapterOptions.syncFailureSink}; assigned in the constructor when one was given. */
  reportSyncFailure?: (record: WindowSyncFailure) => Promise<void>;
  /** See {@link HttpAdapterOptions.searchPhasesSink}; assigned in the constructor when one was given. */
  reportSearchPhases?: (record: WindowSearchPhases) => Promise<void>;

  /** The SSE wake-signal attach point (same origin/base as the sync API). */
  eventsUrl(): string {
    return `${this.baseUrl}/events`;
  }

  /**
   * `signal` is OPTIONAL AND UNSET BY DEFAULT, and that is the blast-radius decision. This method is shared by every
   * call the client makes — sync drains, bodies, search, the byte fetches, and every mutation. A deadline installed
   * HERE would bound all of them at one number, and they do not deserve one number: a `/sync` drain legitimately runs
   * longer than a list read, a mutation aborted mid-flight is ambiguous in a way a GET never is (the outbox bounds how
   * long one holds the others instead, `OUTBOX_HOLD_CEILING_MS`, aborts the write it ends there so nothing more of it
   * leaves, and replays it under its key, which every write route honours; a send, whose files may still be
   * uploading, is left to its own request), and the two
   * `cost: "connection"` byte routes hold a slot in `imap-admission` that a CLIENT giving up
   * does not hand back, so a deadline there plus the retry it invites double-counts against the per-mailbox cap and
   * produces a `mailbox_busy` the user caused. So the mechanism is here and the POLICY is at the call site.
   */

  /**
   * The callers that pass a signal: the bounded reads, through {@link HttpAdapter.withDeadline}, the drain's two
   * reads, through {@link HttpAdapter.underSyncDeadlines}, and every write but a send, with the engine's own.
   */
  private async request(
    method: string, path: string,
    init: { body?: unknown; ifMatch?: string; idempotencyKey?: string; signal?: AbortSignal; pressAgeMs?: number; urgent?: boolean; searchLane?: string; echoLater?: boolean; copyEchoLater?: boolean; bodyPreload?: boolean; cache?: RequestCache; once?: boolean } = {},
  ): Promise<Response> {
    /*
     * THE GATE, AHEAD OF EVERY DOOR AND AHEAD OF EVERY HEADER. A client whose session is
     * confirmed over answers itself with the 401 the server would have sent (`sessionEndedResponse`,
     * ohmail's own envelope) and asks nothing — measured need: three routes at twice a second for
     * eight minutes under a dead session, each refusal starting a refresh that was refused the same
     * way. It is here rather than per method because every method funnels through this one, and a
     * per-door rule is a rule the next door forgets.
     */
    if (!this.mayAsk()) return sessionEndedResponse();
    const headers: Record<string, string> = { ...this.extraHeaders() };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.ifMatch !== undefined) headers["if-match"] = `"${init.ifMatch}"`;
    if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
    // The press's age, whole ms, never negative: the server's floor is its own clock minus this.
    if (init.pressAgeMs !== undefined) headers["x-ohmail-press-age"] = String(Math.max(0, Math.floor(init.pressAgeMs)));
    // The walker and its question, `<lane>.<generation>` (`ServerSearchOpts.lane`): no query text.
    if (init.searchLane !== undefined) headers["x-ohmail-search-lane"] = init.searchLane;
    if (init.echoLater === true) headers["x-ohmail-echo"] = "later";
    if (init.copyEchoLater === true) headers["x-ohmail-echo"] = "copy";
    if (init.bodyPreload === true) headers[BODY_PRELOAD_LIMIT_HEADER] = String(BODY_PRELOAD_IDS_MAX);
    if (method !== "GET") {
      const csrf = this.getCookie(this.csrfCookieName);
      if (csrf) headers["x-csrf-token"] = csrf;
    }
    try {
      /* A GET IS THE ONLY THING THAT MAY BE ASKED TWICE. `readImpl` refuses anything else, so the
         branch is the enforcement and not merely a routing choice — see {@link retryingRead}.
         A file is asked once here: the engine asks again itself, for whether it still may stands above this. */
      const transport = method === "GET" && init.once !== true ? this.readImpl : this.fetchImpl;
      return await transport(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
        // A read the person waits for: the browser and the web client's resume lane send it first.
        ...(init.urgent === true ? { priority: "high" as const } : {}),
        ...(init.cache !== undefined ? { cache: init.cache } : {}),
      });
    } catch (err) {
      if (err instanceof SyncAbortedError) throw err;
      // Network failure — safe to retry with the SAME Idempotency-Key (§1.6). An abort raised by
      // `withDeadline` (or by the engine's ceiling on a write) also lands here, as an `AbortError`;
      // it becomes the LOSING branch of that race and is swallowed there, so this classification
      // never reaches a surface.
      throw new MutationRejectedError(`network failure: ${String(err)}`, { code: "network", retryable: true });
    }
  }

  /**
   * ONE CALL, BY THE WIRE'S NAME FOR IT. Every request this client makes goes through here: the
   * name picks the route's entry in `@ohmail/wire`, which says what the path needs, what the body
   * may carry and what comes back, so a field the server renamed does not compile here, and one
   * renamed here does not compile there, in a spread member either ({@link WireCall}). `query`
   * rides after a `?` exactly as given, an empty one included; everything else is
   * {@link HttpAdapter.request}'s own, unchanged.
   */
  private readonly call: WireCall = <R extends RouteName>(name: R, o: CallOf<R>): Promise<Response> => {
    const { params, query, ...init } = o as CallOf<R> & { params?: Readonly<Record<string, unknown>>; query?: URLSearchParams | string };
    const { method, path } = routePath(name, params ?? {});
    return this.request(method, query === undefined ? path : `${path}?${String(query)}`, init);
  };

  /** The 2xx body as the wire says this route answers it. Where the code trusts the server's shape. */
  private async readAnswer<R extends RouteName>(res: Response): Promise<AnswerOf<R>> {
    return (await res.json()) as AnswerOf<R>;
  }

  /** The same body with the same field names, each still to be checked. Where the code narrows every field. */
  private async readUntrusted<R extends RouteName>(res: Response): Promise<Untrusted<AnswerOf<R>>> {
    return (await res.json()) as Untrusted<AnswerOf<R>>;
  }

  /**
   * Run one request-and-parse under a deadline, ABORTING it when the deadline fires. It is a race
   * AND an abort, both load-bearing: the abort makes the sentence true about the socket (a timeout
   * that left the request running would say it failed while it may yet succeed, and leak a
   * connection per hung open); the race makes the bound unconditional — a transport that ignores
   * `signal` would hang exactly as before, and every injected `fetch` in this repo's suites is such
   * a transport. It wraps the whole body, `res.json()` included: a deadline ending at the
   * `Response` would miss a server that sends headers and stalls the stream.
   */

  /**
   * The loser's rejection is swallowed at mint time: the abandoned request rejects later with nobody awaiting it, and
   * an unhandled rejection is a console error about a request the app deliberately dropped. `Promise.race` already
   * registers a handler on `attempt`, so the explicit `.catch()` is redundant TODAY and no test can distinguish its
   * presence — stated plainly rather than dressed as a guard. It is kept because the swallow is a property of this
   * method, not of the operator it currently uses: express the bound any other way and the handler goes away silently
   * with it. The thrown error is `code: "timeout"`, `retryable: true` — not a hedge: nothing was established about
   * the server, the call is a side-effect-free GET, and the surface must offer the button (`AttachmentStrip`'s
   * failure row reads exactly this flag).
   */
  private async withDeadline<T>(timeoutMs: number, run: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
    const Ctor = (globalThis as { AbortController?: typeof AbortController }).AbortController;
    const controller = Ctor ? new Ctor() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new MutationRejectedError(`ohmail did not answer within ${timeoutMs} ms`, {
          code: "timeout",
          retryable: true,
        }));
      }, timeoutMs);
    });

    const attempt = run(controller?.signal);
    attempt.catch(() => { /* the loser of the race has no reader — see the note above */ });

    try {
      return await Promise.race([attempt, deadline]);
    } finally {
      // On the success path this is what stops the timer firing over a list that already arrived,
      // which would replace a good answer with a failure — the silent hang inverted, and worse.
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Only an already absent target fulfils a delete. A missing route leaves the change unresolved. */
  private async absentTarget(res: Response, kind: EngineMutation["kind"]): Promise<boolean> {
    if (res.status !== 404) return false;
    // Older tag servers acknowledge an already deleted tag with an empty response.
    if (kind === "tag_delete" && res.body === null) return true;
    const error = await this.rejectionOf(res);
    if (!isMissingOutboxTarget(error, kind)) throw error;
    return true;
  }

  private async rejectionOf(res: Response, kind: RefusalKind = "write"): Promise<MutationRejectedError> {
    let wire: WireError = {};
    try {
      const parsed = (await res.json()) as WireError;
      // A read whose body names no error is still an answer from the server: read it by status.
      wire = kind === "read" && parsed?.error == null ? {} : parsed;
    } catch {
      /* non-JSON body — classified by status, see classifyRefusal */
    }
    const shape = classifyRefusal(res.status, wire.error, kind);
    return new MutationRejectedError(wire.error?.message ?? `HTTP ${res.status}`, {
      status: res.status,
      code: shape.code,
      retryable: shape.retryable,
      retryAfterMs: retryAfterMsOf(res),
      // The refusal's facts, as the send path forwards them: `organized_elsewhere` carries
      // `{ by, reason }` and a list's refused unsubscribe the letter's own link
      // (`unsubscribe_list_refused`); without them no surface can say why a press was refused.
      ...(wire.error?.details !== undefined ? { details: wire.error.details } : {}),
    });
  }

  /**
   * `Retry-After` as milliseconds, or `null` when the server named no interval. RFC 9110 allows both spellings and
   * the API uses the numeric one on the `503 db_busy` its starved-pool refusal raises; the HTTP-date form is parsed
   * anyway because a proxy in front of the API may rewrite it, and a misparse here does not merely lose an
   * optimisation — it turns a server's "wait, I know when" into a failure that counts toward the outbox's give-up
   * ceiling. A date in the past clamps to 0 rather than going negative: the server has spoken, and the answer is
   * "now".
   */

  /** The desktop copy's hosted watermark. It must never stamp a row in the local feed. */
  private copySequence(res: Response): number | undefined {
    const value = res.headers.get("x-ohmail-copy-seq");
    if (value === null || !/^\d+$/.test(value)) return undefined;
    const seq = Number(value);
    return Number.isSafeInteger(seq) ? seq : undefined;
  }

  private noteSeq(res: Response): number | null {
    const raw = res.headers.get("x-sync-seq");
    if (raw == null) return null;
    const seq = Number(raw);
    if (!Number.isFinite(seq)) return null;
    if (this.lastSyncSeq === null || seq > this.lastSyncSeq) this.lastSyncSeq = seq;
    return seq;
  }

  // ── sync ─────────────────────────────────────────────────────────────────

  private preloadLimit = BODIES_IDS_MAX;

  bodyPreloadLimit(): number {
    return this.preloadLimit;
  }

  private readBodyPreloadLimit(res: Response): void {
    this.preloadLimit = res.headers.get(BODY_PRELOAD_LIMIT_HEADER) === String(BODY_PRELOAD_IDS_MAX)
      ? BODY_PRELOAD_IDS_MAX : BODIES_IDS_MAX;
  }

  async sync(params: SyncParams): Promise<SyncPage> {
    const q = new URLSearchParams({ since: params.since });
    if (params.limit !== undefined) q.set("limit", String(params.limit));
    if (params.types && params.types.length > 0) q.set("types", params.types.join(","));
    if (params.peek) q.set("peek", "1");
    return this.underSyncDeadlines(async (signal, answered) => {
      const initial = this.firstPage && !params.calendarOnly && !params.peek && this.mayAsk()
        ? await this.firstPage("delta", params.since, params.types ?? [], params.limit) : undefined;
      const route = params.calendarOnly ? "GET /calendar/sync" : "GET /sync";
      const res = initial ?? await this.call(route, { query: q, ...(signal ? { signal } : {}) });
      if (params.calendarOnly && (res.status === 404 || res.headers.get("content-type")?.includes("text/html"))) throw this.calendarUnavailable();
      answered();
      if (res.status === 410) throw new CursorExpiredError();
      if (!res.ok) throw await this.rejectionOf(res);
      if (!params.calendarOnly) this.readBodyPreloadLimit(res);
      const page = await this.readAnswer<"GET /sync">(res);
      const copiedThrough = this.copySequence(res);
      return copiedThrough === undefined ? page : {
        ...page, copiedThrough,
        copyCatchingUp: res.headers.get("x-ohmail-copy-catching-up") === "1",
      };
    });
  }

  private calendarUnavailable(): MutationRejectedError {
    return new MutationRejectedError("this server does not offer calendar sync", { code: "calendar_unavailable", retryable: false });
  }

  /**
   * ONE DRAIN READ UNDER {@link HttpAdapterOptions.syncDeadlines}: one controller and one timer, armed
   * at `answerMs` and re-armed at `bodyMs` when `run` says the answer arrived. Either firing rejects
   * with a retryable `timeout` and aborts the request — the rejection first, so a transport that
   * rejects at once on abort cannot win the race with an AbortError. The loser is swallowed, as in
   * {@link withDeadline}. Without the option the read runs as it always did.
   */
  private async underSyncDeadlines<T>(
    run: (signal: AbortSignal | undefined, answered: () => void) => Promise<T>,
  ): Promise<T> {
    const d = this.syncDeadlines;
    if (d === null) return run(undefined, () => {});
    const Ctor = (globalThis as { AbortController?: typeof AbortController }).AbortController;
    const controller = Ctor ? new Ctor() : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    let fail!: (err: MutationRejectedError) => void;
    const deadline = new Promise<never>((_resolve, reject) => { fail = reject; });
    const arm = (ms: number): void => {
      // Never re-armed once the race is over: an answer landing as the deadline fired leaves no timer.
      if (over) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        over = true;
        fail(new MutationRejectedError(`ohmail did not answer within ${ms} ms`, { code: "timeout", retryable: true }));
        controller?.abort();
      }, ms);
    };
    arm(d.answerMs);
    const attempt = run(controller?.signal, () => arm(d.bodyMs));
    attempt.catch(() => { /* the loser of the race has no reader — see `withDeadline` */ });
    try {
      return await Promise.race([attempt, deadline]);
    } finally {
      over = true;
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  calendarSetupTransport(): CalendarSetupTransport {
    return {
      calendarWays: this.calendarWays.bind(this),
      calendarConnections: this.calendarConnections.bind(this),
      ...(!this.calendarOnly ? { icloudMailboxes: async () => {
        const answer = await this.call("GET /calendar/connect", {});
        if (!answer.ok) return [];
        const rows = (await this.readUntrusted<"GET /calendar/connect">(answer)).icloudMailboxes;
        return Array.isArray(rows) ? rows.filter((row) => typeof row?.id === "string" && typeof row?.address === "string") : [];
      },
      linkedMailboxIds: async () => {
        const answer = await this.call("GET /calendar/connect", {});
        if (!answer.ok) throw await this.rejectionOf(answer, "read");
        const ids = (await this.readUntrusted<"GET /calendar/connect">(answer)).linkedMailboxIds;
        return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
      } } : {}),
      connectCalendar: this.connectCalendar.bind(this),
      removeCalendarConnection: this.removeCalendarConnection.bind(this),
      checkCalendarConnection: this.checkCalendarConnection.bind(this),
      signInCalendarAgain: this.signInCalendarAgain.bind(this),
      setCalendar: this.setCalendar.bind(this),
      ...(this.saveCalendarSettings ? { saveCalendarSettings: this.saveCalendarSettings } : {}),
    };
  }

  async setSuggestionDismissed(id: string, dismissed: boolean): Promise<void> {
    const res = await this.call("PATCH /calendar/suggestions/:id", { params: { id }, body: { dismissed } });
    if (!res.ok) throw await this.rejectionOf(res);
    this.noteSeq(res);
  }

  async calendarSettings(): Promise<CalendarSettingsWire> {
    const res = await this.call("GET /calendar/settings", {});
    if (!res.ok) throw await this.rejectionOf(res);
    return this.readAnswer<"GET /calendar/settings">(res);
  }

  async patchCalendarSettings(body: RequestOf<"PATCH /calendar/settings">): Promise<CalendarSettingsWire> {
    const res = await this.call("PATCH /calendar/settings", { body });
    if (!res.ok) throw await this.rejectionOf(res);
    this.noteSeq(res);
    return this.readAnswer<"PATCH /calendar/settings">(res);
  }

  /**
   * `POST /sync/pull` — the worker doorbell. See {@link EngineAdapter.requestPull}. UNDER A DEADLINE, like the body
   * and attachment reads and for a sharper reason: the ring is the FIRST await of every pull gesture, so a stalled
   * POST (or a stalled response body) with no abort would hold the webapp's spinner past its advertised cap and
   * starve the mobile follow-up drains that are scheduled off this promise — the whole affordance hangs on the one
   * request that was only ever an accelerant. `fetch` has no timeout of its own; the abort is the only thing that
   * reclaims the transport. The wire carries per-mailbox effective stamps (`mailboxes`) — each mailbox's OWN request
   * instant at the database's clock, which is the client's honest-settle baseline. `requestedAt` is the newest of
   * them, kept for logging; a missing field degrades to "nothing to wait for".
   */
  /**
   * THE CALENDAR'S THREE WRITE ROUTES, for the calendar's own queue on a device (`calendar-writes.ts`,
   * its `CalendarWriteTransport`). Each sends the press's key on every attempt; our server makes one
   * row of one key. A refusal throws as every write's does.
   */
  async writeCalendar(act: CalendarEventAct, key: string, signal?: AbortSignal): Promise<{ answer: CalendarWriteAnswer; seq: number | null }> {
    // The call's check of a body's names reads one member of a union at a time; the act is the wire's own type whole.
    const body = act as Extract<CalendarEventAct, { kind: "calendar_event_create" }>;
    const res = await this.call("POST /calendar/writes", { body, idempotencyKey: key, ...(signal ? { signal } : {}) });
    if (!res.ok) throw await this.rejectionOf(res);
    return { answer: await this.readAnswer<"POST /calendar/writes">(res), seq: this.noteSeq(res) };
  }

  async mailProposal(act: CalendarProposalAct, key: string, signal?: AbortSignal): Promise<{ answer: CalendarWriteAnswer; seq: number | null }> {
    const body = act as Extract<CalendarProposalAct, { kind: "calendar_event_propose" }>;
    const res = await this.call("POST /calendar/proposals", { body, idempotencyKey: key, ...(signal ? { signal } : {}) });
    if (!res.ok) throw await this.rejectionOf(res);
    const { status } = await this.readAnswer<"POST /calendar/proposals">(res);
    if (status === "in_flight") throw new MutationRejectedError("The proposal is being sent.", { retryable: true });
    if (status !== "sent" && status !== "queued") throw new MutationRejectedError("The proposal could not be confirmed.");
    return { answer: { write: null, events: [] }, seq: this.noteSeq(res) };
  }

  async retryCalendarWrite(writeId: string, key: string, signal?: AbortSignal, resendReply?: true): Promise<{ answer: CalendarWriteAnswer; seq: number | null }> {
    const res = await this.call("POST /calendar/writes/:id/retry", {
      params: { id: writeId }, idempotencyKey: key, ...(signal ? { signal } : {}),
      ...(resendReply === true ? { body: { resendReply } } : {}),
    });
    if (!res.ok) throw await this.rejectionOf(res);
    return { answer: await this.readAnswer<"POST /calendar/writes/:id/retry">(res), seq: this.noteSeq(res) };
  }

  async dismissCalendarWrite(writeId: string, key: string, signal?: AbortSignal): Promise<{ answer: CalendarWriteAnswer; seq: number | null }> {
    const res = await this.call("DELETE /calendar/writes/:id", { params: { id: writeId }, idempotencyKey: key, ...(signal ? { signal } : {}) });
    if (!res.ok) throw await this.rejectionOf(res);
    return { answer: await this.readAnswer<"DELETE /calendar/writes/:id">(res), seq: this.noteSeq(res) };
  }

  /**
   * PLACE SUGGESTIONS for the place field (`place-suggest.ts`, its `PlaceSuggestTransport`): what the
   * person typed travels in the body, never in the address. Asked once, under the caller's signal; a
   * refusal throws as every call's does.
   */
  async suggestPlaces(question: PlaceSuggestBody, signal: AbortSignal | undefined): Promise<PlaceSuggestAnswer> {
    const res = await this.call("POST /calendar/places/suggest", { body: question, ...(signal ? { signal } : {}) });
    if (!res.ok) throw await this.rejectionOf(res, "read");
    return this.readAnswer<"POST /calendar/places/suggest">(res);
  }

  /**
   * THE CALENDAR'S CONNECT DOOR (`calendar-connect.ts`, its `CalendarConnectTransport`). Sent as it
   * is asked, once: none of these is queued or kept, because what a person types to connect a
   * calendar is never a stored record. Asked of our server's own door, directly or through a relay
   * that forwards each as it was sent; a server that keeps no calendar answers 404, and
   * `calendarWays` then names no way.
   */
  async calendarWays(): Promise<CalendarWay[]> {
    try {
      const res = await this.call(this.calendarOnly ? "GET /calendar/setup" : "GET /calendar/connect", {});
      if (!res.ok) return [];
      return calendarWaysOf((await this.readUntrusted<"GET /calendar/connect">(res)).ways);
    } catch {
      // No answer is no way: the setup then draws none, and holds no list of its own.
      return [];
    }
  }

  async calendarConnections(): Promise<CalendarConnectionRecord[]> {
    const res = await this.call(this.calendarOnly ? "GET /calendar/setup" : "GET /calendar/connect", {});
    if (!res.ok) throw await this.rejectionOf(res, "read");
    const held = (await this.readUntrusted<"GET /calendar/connect">(res)).connections;
    // An answer that names no list is no word about what the account holds (a server whose door is older than this read
    // answers its ways alone): a read that failed, never "nothing is connected".
    if (!Array.isArray(held)) throw await this.rejectionOf(res, "read");
    return held as CalendarConnectionRecord[];
  }

  async connectCalendar(ask: CalendarConnectBody, key: string): Promise<{ connection: CalendarConnectionRecord; seq: number | null }> {
    // The call's check of a body's names reads one member of a union at a time; the ask is the wire's own type whole.
    const body = ask as Extract<CalendarConnectBody, { way: "caldav" }>;
    const res = await this.call("POST /calendar/connections", { body, idempotencyKey: key });
    if (!res.ok) throw await this.rejectionOf(res);
    return { connection: await this.readAnswer<"POST /calendar/connections">(res), seq: this.noteSeq(res) };
  }

  async removeCalendarConnection(connectionId: string): Promise<{ removed: boolean; seq: number | null }> {
    const res = await this.call("DELETE /calendar/connections/:id", { params: { id: connectionId } });
    if (!res.ok) throw await this.rejectionOf(res);
    return { removed: (await this.readAnswer<"DELETE /calendar/connections/:id">(res)).removed === true, seq: this.noteSeq(res) };
  }

  async checkCalendarConnection(connectionId: string, calendarId?: string): Promise<{ connection: CalendarConnectionRecord; seq: number | null }> {
    const res = await this.call("POST /calendar/connections/:id/check", {
      params: { id: connectionId },
      ...(calendarId === undefined ? {} : { query: new URLSearchParams({ calendarId }) }),
    });
    if (!res.ok) throw await this.rejectionOf(res);
    return { connection: await this.readAnswer<"POST /calendar/connections/:id/check">(res), seq: this.noteSeq(res) };
  }

  async signInCalendarAgain(connectionId: string, signIn: CalendarSignInBody): Promise<{ connection: CalendarConnectionRecord; seq: number | null }> {
    // One member of the union at a time, as above.
    const body = signIn as Extract<CalendarSignInBody, { user: string }>;
    const res = await this.call("POST /calendar/connections/:id/sign-in", { params: { id: connectionId }, body });
    if (!res.ok) throw await this.rejectionOf(res);
    return { connection: await this.readAnswer<"POST /calendar/connections/:id/sign-in">(res), seq: this.noteSeq(res) };
  }

  async setCalendar(calendarId: string, patch: CalendarPatchBody): Promise<{ calendar: CalendarRecord; seq: number | null }> {
    const res = await this.call("PATCH /calendar/calendars/:id", { params: { id: calendarId }, body: patch });
    if (!res.ok) throw await this.rejectionOf(res);
    return { calendar: await this.readAnswer<"PATCH /calendar/calendars/:id">(res), seq: this.noteSeq(res) };
  }

  async requestPull(opts?: { mailboxIds?: readonly string[] }): Promise<PullRing> {
    const body: RequestOf<"POST /sync/pull"> = opts?.mailboxIds && opts.mailboxIds.length > 0 ? { mailboxIds: [...opts.mailboxIds] } : {};
    return this.withDeadline(PULL_RING_TIMEOUT_MS, async (signal) => {
      const res = await this.call("POST /sync/pull", { body, ...(signal ? { signal } : {}) });
      if (!res.ok) throw await this.rejectionOf(res);
      const wire: Partial<AnswerOf<"POST /sync/pull">> = await this.readAnswer<"POST /sync/pull">(res);
      const mailboxes = (Array.isArray(wire.mailboxes) ? wire.mailboxes : [])
        .filter((m): m is { id: string; requestedAt: string } =>
          typeof m?.id === "string" && typeof m?.requestedAt === "string");
      const fetching = fetchingOf(wire.fetching);
      const service = serviceOf(wire.service);
      return {
        requested: typeof wire.requested === "number" ? wire.requested : mailboxes.length,
        requestedAt: typeof wire.requestedAt === "string" ? wire.requestedAt : new Date().toISOString(),
        mailboxes,
        ...(fetching === undefined ? {} : { fetching }),
        ...(service === undefined ? {} : { service }),
      };
    });
  }

  /**
   * `GET /sync/snapshot` — current state at one consistent point, instead of replaying the log from `since=0` (see
   * {@link SyncSnapshotPage}). Optional on the engine's side and deliberately not a member of `EngineAdapter`: the
   * FixturesAdapter has no server, and an adapter lacking this takes the `since=0` path; a wrapper must forward it
   * explicitly (`SnapshotCapableAdapter` in `engine.ts`). Forward-compatible parsing (§8) with one strict field:
   * `nextCursor` and `window` degrade (missing `nextCursor` means "last page", the safe reading), but `asOfSeq` does
   * NOT — it becomes the `/sync` cursor, and a missing value coerced to 0 would commit a cold-mirror cursor and
   * re-snapshot for ever, or resume deltas from the beginning over a full mirror. A response without a usable
   * `asOfSeq` is not a snapshot: it throws, and the fallback runs.
   */

  /**
   * No 410 branch: a snapshot has no client-supplied cursor to expire.
   */
  async snapshot(params: SnapshotParams = {}): Promise<SyncSnapshotPage> {
    const q = new URLSearchParams();
    if (params.cursor) q.set("cursor", params.cursor);
    if (params.limit !== undefined) q.set("limit", String(params.limit));
    // `phase=tail` asks for the labeled tail alone. A server too old to read it answers the
    // ordinary walk, which carries the same rows a few pages later and still converges.
    if (params.phase) q.set("phase", params.phase);
    // The kinds named, which the calendar's phase is served to; and the span it loads, if any.
    if (params.types && params.types.length > 0) q.set("types", params.types.join(","));
    if (params.from !== undefined) q.set("from", params.from);
    if (params.to !== undefined) q.set("to", params.to);
    const qs = q.toString();
    const wire = await this.underSyncDeadlines(async (signal, answered) => {
      const initial = this.firstPage && !params.calendarOnly && !params.cursor && !params.phase && this.mayAsk()
        ? await this.firstPage("snapshot", undefined, params.types ?? [], params.limit) : undefined;
      const route = params.calendarOnly ? "GET /calendar/sync/snapshot" : "GET /sync/snapshot";
      const res = initial ?? await this.call(route, { ...(qs ? { query: qs } : {}), ...(signal ? { signal } : {}) });
      if (params.calendarOnly && (res.status === 404 || res.headers.get("content-type")?.includes("text/html"))) throw this.calendarUnavailable();
      answered();
      if (!res.ok) throw await this.rejectionOf(res);
      if (!params.calendarOnly) this.readBodyPreloadLimit(res);
      return await this.readAnswer<"GET /sync/snapshot">(res);
    });
    const asOfSeq = Number(wire.asOfSeq);
    if (!Number.isFinite(asOfSeq) || asOfSeq < 0) {
      throw new MutationRejectedError("snapshot response carried no usable asOfSeq", {
        code: "protocol",
        retryable: false,
      });
    }
    return {
      asOfSeq,
      changes: Array.isArray(wire.changes) ? wire.changes : [],
      nextCursor: typeof wire.nextCursor === "string" && wire.nextCursor !== "" ? wire.nextCursor : null,
      window: {
        days: typeof wire.window?.days === "number" ? wire.window.days : 0,
        minRows: typeof wire.window?.minRows === "number" ? wire.window.minRows : 0,
        // ABSENT STAYS ABSENT. A server that states no ceiling is not a server with a ceiling of
        // zero, and the two floors default to 0 only because a number is all their readers can use.
        ...(typeof wire.window?.maxRows === "number" ? { maxRows: wire.window.maxRows } : {}),
      },
      // THE RUN OF THE STORE, when the server states one. The engine writes it into the delta
      // cursor it commits, and a local store past its first run refuses a cursor naming none —
      // dropping it here was a 410 on every drain for any install whose store ever ended uncleanly.
      ...(typeof wire.storeGeneration === "number" ? { storeGeneration: wire.storeGeneration } : {}),
      // The calendar's span, only where the server serves this account its calendar; whole or absent.
      ...(calendarWindowOf(wire.calendarWindow) ?? {}),
    };
  }

  // ── bodies ───────────────────────────────────────────────────────────────

  /**
   * `GET /messages/:id/body` — the endpoint that existed, spend-gated and contract-tested, with zero client callers
   * for the whole of Stage 2: the wire `MessageDTO` carries `snippet` and never `body`, which is the entire reason a
   * live account rendered one line of every newsletter. The route is `cost: "read"`, open to an unverified session (a
   * 403 costs the same invocation as the read it refuses) — which is NOT licence to prefetch: the engine calls this
   * on explicit intent only, never pile-wide. The text comes back ALREADY REDACTED for a sensitive message and passes
   * through untouched: sensitive mail is redacted once, server-side, and this method must not learn what an OTP looks
   * like. A non-2xx THROWS through the same `rejectionOf` every mutation uses, so a 402 arrives with the server's own
   * sentence; the engine turns the throw into a `failed` record and the surface says the body could not be loaded.
   */
  async fetchBody(messageId: string, opts: ReadIntent = {}): Promise<MessageBodyWire> {
    // UNDER A DEADLINE — see {@link BODY_FETCH_TIMEOUT_MS} for why this route earns one and what
    // a hang costs without it. The read itself is split out so the wrapper stays one line and
    // the parse below is unchanged; `withDeadline` covers the whole thing, `res.json()` included.
    return this.withDeadline(BODY_FETCH_TIMEOUT_MS, (signal) => this.readBody(messageId, signal, opts.urgent === true));
  }

  private async readBody(messageId: string, signal: AbortSignal | undefined, urgent: boolean): Promise<MessageBodyWire> {
    const res = await this.call("GET /messages/:id/body", { params: { id: messageId }, signal, urgent });
    if (!res.ok) throw await this.rejectionOf(res, "read");
    return narrowBody(await this.readAnswer<"GET /messages/:id/body">(res));
  }

  async draftStands(draftId: string, sendKey?: string): Promise<DraftStanding | null | undefined> {
    try {
      return await this.withDeadline(BODY_FETCH_TIMEOUT_MS, async (signal) => {
        // A second device can use a different key while the first question is on the wire.
        const attempt = sendKey ? await this.sendAttempt(draftId, sendKey, { signal }) : undefined;
        const res = await this.call("GET /drafts/:id", { params: { id: draftId }, signal, ...(sendKey ? { cache: "no-store" } : {}) });
        if (attempt === "unreadable") return undefined;
        // A 404 without the server's own code may be a door in front of it.
        if (res.status === 404) return (await this.rejectionOf(res, "read")).code === "not_found" ? null : undefined;
        if (!res.ok) return undefined;
        const row = await this.readUntrusted<"GET /drafts/:id">(res);
        if (typeof row.status !== "string") return undefined;
        return {
          ...(attempt ? { attempted: attempt === "yes" } : {}),
          status: row.status === "draft" && row.sendAt ? "sending" : row.status,
          revision: typeof row.contentRevision === "string" ? row.contentRevision : null,
          at: typeof row.updatedAt === "string" ? row.updatedAt : null,
          ...(typeof row.savedBy === "string" ? { by: row.savedBy } : {}),
          ...(typeof row.sendAt === "string" ? { sendAt: row.sendAt } : {}),
          ...(typeof row.sendFiles === "number" ? { sendFiles: row.sendFiles } : {}),
        };
      });
    } catch { return undefined; }
  }

  /**
   * PLANNED OR SENT ELSEWHERE WITH THE SAME WORDS, a new letter has gone its way: offered here once more it would go
   * twice. Planned, it stands as it was left there, its files too: what was done last holds. It is said to be planned
   * only where it stands for the time of this press and carries no file, whose name says nothing about what is in it.
   * Sent with other files or ended unclear, nobody can tell: that is said, and the letter stays.
   */
  private wentElsewhere(
    m: Extract<EngineMutation, { kind: "mail_send" }>, own: { id: string; revision?: string | null }, now: DraftStanding | null | undefined,
  ): MutationOutcome | null {
    if (!m.sendAt || m.inReplyTo || !now || now.status === "draft" || !own.revision || now.revision !== own.revision) return null;
    // On its way this minute: it may still come back as a draft, so the press waits for the end of it.
    if (now.status === "sending") {
      throw new MutationRejectedError("This message is being sent from another window or device.", { status: 409, code: "send_in_flight", retryable: true });
    }
    const files = m.attachments?.length ?? 0;
    if (now.status === "unverified" || (now.status !== "scheduled" && files !== (now.sendFiles ?? 0))) {
      throw new MutationRejectedError(
        "This message was scheduled or sent from another window or device. Look in Sent and under Scheduled first.",
        { code: "schedule_unconfirmed", retryable: false, entityId: own.id },
      );
    }
    const asPressed = files === 0 && !now.sendFiles && now.status === "scheduled"
      && now.sendAt !== undefined && Date.parse(now.sendAt) === Date.parse(m.sendAt);
    return { changes: [], seq: null, entityId: own.id, ...(asPressed ? {} : { planEnded: true as const }) };
  }

  /** `GET /drafts/:id`'s `status`, or `null` when the server did not answer it readably. */
  private async draftStatusOf(draftId: string): Promise<string | null> {
    try {
      const res = await this.call("GET /drafts/:id", { params: { id: draftId } });
      if (!res.ok) return null;
      const wire = await this.readUntrusted<"GET /drafts/:id">(res);
      return typeof wire.status === "string" ? wire.status : null;
    } catch { return null; }
  }

  /**
   * `GET /drafts/:id` — the draft's text, for a mirror row that arrived without one.
   *
   * The same route the AI-draft purchase reads back, and the same `cost: "read"`. Under the body
   * fetch's deadline, because compose is waiting on it before it will show the editor; a refusal
   * throws through `rejectionOf` so "the server said no" cannot be mistaken for "the draft is
   * empty". A body the server omits is `null` — the one answer that means "no text of record".
   */
  async draftFromCreate(key: string): Promise<CreatedDraftRow | null | undefined> {
    const res = await this.call("GET /drafts/:id", { params: { id: key }, query: "by=create-key" });
    if (res.status === 404) return (await this.rejectionOf(res, "read")).code === "draft_create_missing" ? null : undefined;
    if (!res.ok) throw await this.rejectionOf(res);
    const row = await this.readUntrusted<"GET /drafts/:id">(res);
    return typeof row?.id === "string" && typeof row.createdRevision === "string"
      ? { id: row.id, revision: row.createdRevision }
      : undefined;
  }

  async draftUndoCreateFor(draftId: string, keys: readonly string[]): Promise<{ key: string; revision: string } | null> {
    return this.withDeadline(BODY_FETCH_TIMEOUT_MS, async (signal) => {
      for (let offset = 0; offset < keys.length; offset += 8) {
        const batch = keys.slice(offset, offset + 8);
        const query = new URLSearchParams({ undoCreate: batch.join(",") });
        const res = await this.call("GET /drafts/:id", { params: { id: draftId }, query, signal });
        if (!res.ok) throw await this.rejectionOf(res, "read");
        const dto = await this.readUntrusted<"GET /drafts/:id">(res);
        if (dto.undoCreate === undefined) return null;
        const receipt = dto.undoCreate;
        if (typeof receipt?.key === "string" && typeof receipt.revision === "string" && batch.includes(receipt.key)) {
          // A save of this client's that was never answered left the row there: the walk along its own steps ends at it.
          const own = receipt.key.startsWith(saveReceipt("")) ? this.ownSteps.get(draftId) : undefined;
          if (own !== undefined) own.last = receipt.revision;
          return { key: receipt.key, revision: receipt.revision };
        }
      }
      return null;
    });
  }

  async fetchDraftBody(draftId: string): Promise<DraftBodyRead | null> {
    return this.withDeadline(BODY_FETCH_TIMEOUT_MS, async (signal) => {
      const res = await this.call("GET /drafts/:id", { params: { id: draftId }, signal });
      if (!res.ok) throw await this.rejectionOf(res, "read");
      const wire = await this.readUntrusted<"GET /drafts/:id">(res);
      if (typeof wire.body !== "string") return null;
      const rationale = wire.rationale;
      return {
        body: wire.body,
        html: typeof wire.html === "string" ? wire.html : null,
        ...(wire.replyAlternate ? { replyAlternate: wire.replyAlternate as DraftBodyRead["replyAlternate"] } : {}),
        ...(rationale === null || typeof rationale === "string" ? { rationale } : {}),
        ...(typeof wire.contentRevision === "string" ? { contentRevision: wire.contentRevision } : {}),
      };
    });
  }

  /**
   * `GET /messages/bodies?ids=…` — every body a conversation needs, in ONE request. SAME ROUTE as the mirror's keyset
   * page and the same `cost: "read"`; the `ids` parameter is what selects the mode. The server answers ONLY ids this
   * account owns and omits the rest silently, so the response is not an existence oracle — which is why the rows
   * carry their own `messageId` and the engine matches on it rather than on position. UNDER THE SAME DEADLINE AS
   * `fetchBody`, and for the same reason: this call is what a thread IS, the engine writes `loading` markers before
   * it, and a request the server accepts and never answers would leave every one of those markers as a permanent
   * spinner ({@link BODY_FETCH_TIMEOUT_MS} — the state is only recoverable because the deadline exists). One batch is
   * one round trip, so it earns the same twelve seconds one body does rather than a multiple of it.
   */

  /**
   * A non-2xx THROWS, through the same `rejectionOf` reader everything else uses; the engine turns that into a
   * `failed` record for each id in the batch. An unrecognised payload narrows to an empty list rather than throwing,
   * so the engine's per-id fallback covers a server that does not understand the parameter — the old behaviour, not
   * an empty thread.
   */
  async fetchBodies(messageIds: string[], opts: ReadIntent = {}): Promise<MessageBodyBatchWire[]> {
    const wide = messageIds.length > BODIES_IDS_MAX;
    if (wide && this.preloadLimit === BODIES_IDS_MAX) {
      // The peer changed after this batch was queued. Use the limit it announced most recently.
      const first = await this.fetchBodies(messageIds.slice(0, BODIES_IDS_MAX), opts);
      const rest = await this.fetchBodies(messageIds.slice(BODIES_IDS_MAX), opts);
      return [...first, ...rest];
    }
    const ids = messageIds.map((id) => encodeURIComponent(id)).join(",");
    return this.withDeadline(BODY_FETCH_TIMEOUT_MS, async (signal) => {
      const res = await this.call("GET /messages/bodies", {
        query: `ids=${ids}`, signal, urgent: opts.urgent === true, bodyPreload: wide,
      });
      if (!res.ok) throw await this.rejectionOf(res, "read");
      const page = await this.readUntrusted<"GET /messages/bodies">(res);
      if (!Array.isArray(page?.items)) return [];
      const out: MessageBodyBatchWire[] = [];
      for (const raw of page.items) {
        const row = raw as Partial<MessageBodyBatchWire> | null;
        // A row with no id is unusable — it cannot be matched to a message, and guessing by
        // position is exactly what the omission rule above forbids. Dropped, so the id it was
        // meant for falls to the per-message path rather than onto the wrong message.
        if (typeof row?.messageId !== "string") continue;
        // A row is an answer only if it carries a body — text, html, a withheld marker or the
        // damaged flag. An id with nothing else is a repeat, not a second answer: keeping it
        // would overwrite the first row's text with an empty one. Dropped, so the id's own
        // row stands and the id stays absent only when nothing answers it at all.
        if (typeof row.text !== "string" && typeof row.html !== "string"
          && !isWithheldMarker(row.withheld) && row.damaged !== true) continue;
        out.push({ messageId: row.messageId, ...narrowBody(row) });
      }
      return out;
    }).catch((err: unknown) => {
      // The sync that advertised the wider limit and this read can reach different peers.
      if (
        wide && err instanceof MutationRejectedError && err.status === 400 && err.code === "validation_failed"
        && err.message === `at most ${BODIES_IDS_MAX} ids may be requested at once`
      ) {
        this.preloadLimit = BODIES_IDS_MAX;
        return this.fetchBodies(messageIds, opts);
      }
      throw err;
    });
  }


  /**
   * `POST /messages/:id/unsubscribe` — one-click, performed by the SERVER (invariant: the
   * reader is never in the loop). The body is empty; the id in the path is the only input, and
   * the URL is read from the message's stored headers server-side, so a caller cannot name a
   * host. A non-2xx THROWS through `rejectionOf`, so a 409 refusal arrives carrying the server's
   * own sentence ("this sender only offers unsubscribe by email…") rather than as `HTTP 409`.
   */
  async unsubscribe(messageId: string): Promise<UnsubscribeResult> {
    const res = await this.call("POST /messages/:id/unsubscribe", { params: { id: messageId }, body: {} });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readAnswer<"POST /messages/:id/unsubscribe">(res);
    const REFUSALS: readonly UnsubscribeRefusal[] = [
      "not_actionable", "author_failed_authentication", "no_header", "mailto_only",
      "not_one_click", "already_recorded", "previous_attempt_unsettled",
    ];
    return {
      messageId: typeof wire.messageId === "string" ? wire.messageId : messageId,
      posted: wire.posted === true,
      status: typeof wire.status === "number" ? wire.status : null,
      refusal:
        typeof wire.refusal === "string" && (REFUSALS as string[]).includes(wire.refusal)
          ? (wire.refusal as UnsubscribeRefusal)
          : null,
      header:
        wire.header === "one_click" ||
        wire.header === "mailto_only" ||
        wire.header === "not_one_click"
          ? wire.header
          : "no_header",
    };
  }

  /**
   * `GET /search` — the full corpus, which is nearly all of the body text the on-device index
   * does not hold: the local index sees a 200-character snippet per message and nothing past it.
   *
   * Throws rather than resolving empty, for the same reason `fetchBody` does: a 402 arrives
   * carrying the server's own sentence about spent credits, and rendering "nothing matched"
   * over a refusal would be a lie the user cannot see through.
   */
  async searchServer(query: string, opts: ServerSearchOpts = {}, init: ServerSearchInit = {}): Promise<ServerSearchWire> {
    const q = new URLSearchParams({ q: query });
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    /**
     * `relevance` IS NOT SENT. It is the server's default and the endpoint's whole prior
     * behaviour, so leaving the parameter off means this build asks an older deploy exactly the
     * question it asked before — no 400 from a server that predates `?sort=`, and no flag day
     * between the client and the API. Every other value is explicit, and an unknown one is
     * refused by the route rather than coerced, which is what makes that silence safe.
     */
    if (opts.sort !== undefined && opts.sort !== "relevance") q.set("sort", opts.sort);
    if (opts.parts !== undefined) q.set("parts", opts.parts);
    if (opts.cursor) q.set("cursor", opts.cursor);
    /* Only when asked: without it the request is the one this build always sent, and an older server ignores it. */
    if (opts.group !== undefined) q.set("group", opts.group);
    if (opts.filters?.folder) q.set("folder", opts.filters.folder);
    if (opts.filters?.sender) q.set("sender", opts.filters.sender);
    if (opts.filters?.hasAttachments !== undefined) q.set("hasAttachments", String(opts.filters.hasAttachments));
    /* The newer five, each only when set: with none, an older server is asked what it always was. */
    if (opts.filters?.to) q.set("to", opts.filters.to);
    if (opts.filters?.party) q.set("party", opts.filters.party);
    if (opts.filters?.unread !== undefined) q.set("unread", String(opts.filters.unread));
    if (opts.filters?.dateFrom) q.set("dateFrom", opts.filters.dateFrom);
    if (opts.filters?.dateTo) q.set("dateTo", opts.filters.dateTo);
    const res = await this.call("GET /search", {
      query: q, ...(opts.lane ? { urgent: true, searchLane: `${opts.lane.id}.${opts.lane.generation}` } : { urgent: true }),
      // The walker's question ended: the fetch is abandoned, and the store, which reads the client's leave, stops.
      ...(init.signal ? { signal: init.signal } : {}),
    });
    if (!res.ok) throw await this.rejectionOf(res);
    // The text arm of the route's two answers. `totalEstimate` is in no server's answer in this
    // tree; the read stays as it was.
    const wire = (await this.readAnswer<"GET /search">(res)) as
      Partial<SearchResult> & { answeredFrom?: unknown; totalEstimate?: unknown };
    // `facets` is read as the store keys it (folder paths, sender addresses); the view labels it.
    return {
      ...(opts.parts === "senders" && Array.isArray(wire.senders) && wire.senders.every((s) =>
        s && typeof s.address === "string" && typeof s.name === "string" && Number.isSafeInteger(s.count) &&
        s.count > 0 && Number.isFinite(s.lastAt)) ? { senders: wire.senders } : {}),
      items: Array.isArray(wire.items) ? wire.items : [],
      total: typeof wire.total === "number" ? wire.total : (wire.items?.length ?? 0),
      ...(wire.grouped === "conversation" && typeof wire.conversations === "number"
        ? { grouped: "conversation" as const, conversations: wire.conversations } : {}),
      // `similar` only when the server says so, and every other reading — absent, unknown
      // string, a deploy that predates the field — is `exact`. Read `ServerSearchWire.tier`
      // for why the unknown case takes that side rather than the cautious-looking one.
      tier: wire.tier === "similar" ? "similar" : "exact",
      ...(wire.totalExact === false ? { totalExact: false } : {}),
      ...(typeof wire.totalEstimate === "number" ? { totalEstimate: wire.totalEstimate } : {}),
      ...(typeof wire.ms === "number" ? { ms: wire.ms } : {}),
      ...(typeof wire.nextCursor === "string" && wire.nextCursor !== "" ? { nextCursor: wire.nextCursor } : {}),
      ...(wire.bounded === true ? { bounded: true } : {}),
      ...(typeof wire.indexed === "object" && wire.indexed !== null
        ? { indexed: wire.indexed as { done: number; total: number } } : {}),
      ...(wire.importing === true ? { importing: true } : {}),
      ...(wire.partial === "time" || wire.partial === "busy" ? { partial: wire.partial } : {}),
      ...(facetsOf(wire.facets) ? { facets: facetsOf(wire.facets)! } : {}),
      ...(wire.answeredFrom === "mirror" ? { answeredFrom: "mirror" as const } : {}),
    };
  }

  async searchPlaces(): Promise<readonly SearchPlaceCount[] | null> {
    const res = await this.call("GET /search", { query: new URLSearchParams({ places: "1" }), urgent: true });
    if (!res.ok) return null;
    const wire = await this.readAnswer<"GET /search">(res);
    if (wire.answeredFrom === "mirror" || !("places" in wire) || !Array.isArray(wire.places)) return null;
    return wire.places.every((row) =>
      row && typeof row.folder === "string" && row.folder !== "" && Number.isSafeInteger(row.count) && row.count >= 0,
    ) ? wire.places : null;
  }

  /**
   * `GET /search?address=<addr>&direction=<dir>` — every message in the archive from, to, or from-or-to one address.
   * **THE DIRECTION IS ALWAYS SENT, EXPLICITLY (`from` when the caller names none)**, the opposite of the `sort`
   * decision one method up: a deploy that predates the address arm ignores an unknown `address` and runs a TEXT search
   * for the empty string, answering `200` with nothing, and every deploy that has the arm refuses an absent direction
   * rather than assuming one. A deploy before mail 0154 refuses `to`/`any` with `search_direction_unsupported`, which
   * the engine answers by asking `from`. The address is NOT lowercased here: the server folds both sides with
   * `lower()`, one rule in one place.
   */
  async searchAddressServer(
    address: string, opts: ServerAddressOpts = {},
  ): Promise<ServerAddressWire> {
    const q = new URLSearchParams({ address, direction: opts.direction ?? "from" });
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const res = await this.call("GET /search", { query: q, urgent: true });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = (await this.readAnswer<"GET /search">(res)) as Partial<AddressSearchResult>;
    return {
      items: Array.isArray(wire.items) ? wire.items : [],
      total: typeof wire.total === "number" ? wire.total : (wire.items?.length ?? 0),
      // Forward-compatible (§8): the engine re-reads this against its own vocabulary and falls
      // back to `from`, so an unknown word never reaches a label. Passed through as-is here.
      ...(wire.direction !== undefined ? { direction: wire.direction as ServerAddressWire["direction"] } : {}),
      ...(wire.importing === true ? { importing: true as const } : {}),
      ...(wire.totalExact === false ? { totalExact: false as const } : {}),
    };
  }

  /**
   * `GET /messages?view=&cursor=` — one keyset page of a view, oldest-ward. Mounted since Stage 2 with no caller: the
   * mirror held the whole mailbox, so nothing was ever past the end of a list; a windowed client changes that
   * (`StorePolicy`), and this is the only way back to the mail it chose not to keep. Optional on the engine's side,
   * not a member of `EngineAdapter` — a client with no server must read as "nothing beyond this list", not broken; a
   * wrapper must forward it explicitly. `cursor` is the server's opaque keyset token, never a `/sync` cursor; a
   * missing `nextCursor` means "last page" and a missing `items` is an empty page; a non-2xx throws through
   * `rejectionOf`.
   */

  /**
   * The view name is TRANSLATED, not forwarded ({@link SERVER_VIEW_OF}): the client and server share exactly one of
   * six pile words, and the mismatch does not fail loudly — five views are refused with internal vocabulary and the
   * sixth works, reading as an intermittent fault. A view the server has no list for resolves `null` — the same
   * "nothing behind this list" a serverless client reports.
   */
  async listMessages(
    view: OhmailView | "folder" | "all",
    opts: {
      cursor?: string; limit?: number; folderId?: string;
      startBelow?: { date: string | null; id: string };
      seek?: StoreMonthSeek;
      q?: string;
    } = {},
  ): Promise<ListOlderWire | null> {
    // A FOLDER page (the folders foundation): the entity id is the whole address — the server
    // resolves it, scoped to the account and gated on the account's own "Use folders" flag.
    if (view === "folder") {
      if (!opts.folderId) return null;
      const qf = new URLSearchParams({ view: "folder", folderId: opts.folderId });
      if (opts.cursor) qf.set("cursor", opts.cursor);
      else if (opts.startBelow) {
        // The mirror boundary: only meaningful on page one — a cursor supersedes it.
        if (opts.startBelow.date !== null) qf.set("beforeDate", opts.startBelow.date);
        qf.set("beforeId", opts.startBelow.id);
      }
      if (opts.limit !== undefined) qf.set("limit", String(opts.limit));
      // A folder's own words, asked of the whole folder: the answer says it kept only what they find.
      if (opts.q !== undefined && opts.q.trim() !== "") qf.set("q", opts.q);
      const resf = await this.call("GET /messages", { query: qf });
      if (!resf.ok) throw await this.rejectionOf(resf);
      const wiref = await this.readAnswer<"GET /messages">(resf);
      return {
        items: Array.isArray(wiref.items) ? wiref.items : [],
        nextCursor: typeof wiref.nextCursor === "string" && wiref.nextCursor !== "" ? wiref.nextCursor : null,
        ...(wiref.found === true ? { found: true } : {}),
      };
    }
    // THE WHOLE TIMELINE (History): every message the account owns, the same strict keyset.
    if (view === "all") {
      const qa = new URLSearchParams({ view: "all" });
      if (opts.cursor) qa.set("cursor", opts.cursor);
      else if (opts.seek) {
        const { month, offset, before } = opts.seek;
        const rank = [month ?? "", offset, before?.date ?? "", before?.id ?? "", this.readerZone() ?? ""];
        qa.set("cursor", `history:${rank.join("|")}`);
      } else if (opts.startBelow) {
        if (opts.startBelow.date !== null) qa.set("beforeDate", opts.startBelow.date);
        qa.set("beforeId", opts.startBelow.id);
      }
      if (opts.limit !== undefined) qa.set("limit", String(opts.limit));
      const resa = await this.call("GET /messages", { query: qa });
      if (!resa.ok) throw await this.rejectionOf(resa);
      const wirea = await this.readAnswer<"GET /messages">(resa);
      return {
        items: Array.isArray(wirea.items) ? wirea.items : [],
        nextCursor: typeof wirea.nextCursor === "string" && wirea.nextCursor !== "" ? wirea.nextCursor : null,
      };
    }
    const serverView = SERVER_VIEW_OF[view];
    if (serverView === null) return null;
    const q = new URLSearchParams({ view: serverView });
    if (opts.cursor) q.set("cursor", opts.cursor);
    else if (opts.startBelow) {
      // The store's edge for this mirror (`OhmailEngine.storeCoverage`), page one only.
      if (opts.startBelow.date !== null) q.set("beforeDate", opts.startBelow.date);
      q.set("beforeId", opts.startBelow.id);
    }
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const res = await this.call("GET /messages", { query: q });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readAnswer<"GET /messages">(res);
    return {
      items: Array.isArray(wire.items) ? wire.items : [],
      nextCursor: typeof wire.nextCursor === "string" && wire.nextCursor !== "" ? wire.nextCursor : null,
    };
  }

  private warnedMissingMessageId = false;

  private hasMessageId(id: unknown): boolean {
    if (typeof id === "string" && id !== "" && id !== "null" && id !== "undefined") return true;
    if (!this.warnedMissingMessageId) {
      this.warnedMissingMessageId = true;
      console.warn("ohmail: missing_message_id");
    }
    return false;
  }

  /**
   * `GET /messages/:id` — one message the store holds. `null` on a 404, which is the route's answer
   * for an id that is not this account's; any other non-2xx throws through `rejectionOf`.
   */
  async getMessage(messageId: string): Promise<EngineMessage | null> {
    if (!this.hasMessageId(messageId)) return null;
    const res = await this.call("GET /messages/:id", { params: { id: messageId } });
    if (res.status === 404) return null;
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readAnswer<"GET /messages/:id">(res);
    return wire && typeof wire.id === "string" ? (wire as EngineMessage) : null;
  }

  /**
   * `GET /messages/timeline` — History's total and its months, newest first. A non-2xx throws
   * through `rejectionOf`; a body that is not a timeline reads as "no timeline here".
   */
  async timeline(): Promise<StoreTimeline | null> {
    const zone = this.readerZone();
    const res = await this.call("GET /messages/timeline", zone ? { query: `zone=${encodeURIComponent(zone)}` } : {});
    if (!res.ok) throw await this.rejectionOf(res);
    return readTimelineWire(await this.readAnswer<"GET /messages/timeline">(res));
  }

  // ── Trash ────────────────────────────────────────────────────────────────

  /**
   * `GET /messages?view=trash&cursor=` — one keyset page of mail this account deleted in ohmail. `view=trash` is
   * passed as the literal and NOT through {@link SERVER_VIEW_OF}: that table maps the client's six pile names onto
   * the server's, and Trash is not one of them — it is the provider's own folder, and both ends already spell it the
   * same way. Putting it in that table would invite the next reader to think Trash is a seventh pile. The rows in
   * this page are TOMBSTONED on the server's side (every other list excludes `deleted_at`), so `trashedAt` and
   * `restoreTo` ride along per item. Both are read forward-compatibly (§8) — a server that predates them sends
   * neither, and the engine's type has them optional, so the view falls back to the message's own date and to the
   * inbox, which is what those two values MEAN when nothing said otherwise.
   */

  /**
   * A non-2xx THROWS through `rejectionOf`, exactly as `listMessages` does, so a 402 from the spend gate arrives
   * carrying the server's own sentence.
   */
  async listTrash(opts: { cursor?: string; limit?: number; q?: string } = {}): Promise<ListTrashWire | null> {
    const q = new URLSearchParams({ view: "trash" });
    if (opts.cursor) q.set("cursor", opts.cursor);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    // Trash's own words, asked of all of it: the answer says it kept only what they find.
    if (opts.q !== undefined && opts.q.trim() !== "") q.set("q", opts.q);
    const res = await this.call("GET /messages", { query: q });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readAnswer<"GET /messages">(res);
    return {
      items: Array.isArray(wire.items) ? wire.items : [],
      nextCursor: typeof wire.nextCursor === "string" && wire.nextCursor !== "" ? wire.nextCursor : null,
      ...(wire.found === true ? { found: true } : {}),
    };
  }

  /**
   * `POST /messages/:id/restore` — put one deleted message back where it was. The `Idempotency-Key` is the caller's,
   * when it has one. The route is `idempotent`-marked, so a replay under the same key is answered with the first
   * response — a client whose first response was lost after the commit used to meet the state check and be told 409
   * `not_in_trash` about a restore the server was already committed to. A second PRESS is a different intent with a
   * different key and still meets that check. No key ⇒ no header, and the request is what it was. `restoreTo` is the
   * SERVER's answer, which may not equal the row's rendered one — the origin folder can disappear between the page
   * and the press — so it is read off the response rather than assumed. `pending` defaults true when absent: the
   * honest reading of a missing field here is "the mail server has not done it yet", never "it is done".
   */
  async restoreFromTrash(
    messageId: string, opts: { idempotencyKey?: string; pressAgeMs?: number } = {},
  ): Promise<RestoreFromTrashWire | null> {
    const res = await this.call(
      "POST /messages/:id/restore",
      {
        params: { id: messageId },
        ...(opts.idempotencyKey === undefined ? {} : { idempotencyKey: opts.idempotencyKey }),
        ...(opts.pressAgeMs === undefined ? {} : { pressAgeMs: opts.pressAgeMs }),
      },
    );
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readAnswer<"POST /messages/:id/restore">(res);
    return {
      restoreTo: typeof wire.restoreTo === "string" && wire.restoreTo !== "" ? wire.restoreTo : "INBOX",
      pending: wire.pending !== false,
    };
  }

  // ── attachments ──────────────────────────────────────────────────────────

  /**
   * `GET /messages/:id/attachments` — the metadata read, no bytes, no IMAP connection. The route is `cost: "read"`,
   * unlike the two byte methods below (`cost: "connection"` — serving them opens a socket to the user's mail server);
   * that difference is why metadata is a separate call. Forward-compatible parsing (§8): every field guarded, so a
   * row predating a column degrades to a rendered fallback rather than `undefined` on screen; `inline` defaults
   * false-ish and is filtered in the engine.
   */

  /** Metadata and byte reads use explicit deadlines. Mutations stay unbounded because an aborted write is ambiguous. */
  /**
   * One group off the wire, narrowed here rather than trusted. A row missing its rule id or its
   * count is DROPPED rather than rendered as a group with no identity or a press that names
   * nothing — the surface reads a short list, which is honest, instead of a broken row.
   */
  private static heldGroupOf(raw: unknown): HeldReleaseGroupWire | null {
    const r = raw as Partial<HeldReleaseGroupWire>;
    const count = typeof r.count === "number" && Number.isFinite(r.count) ? Math.trunc(r.count) : -1;
    if (typeof r.ruleId !== "string" || r.ruleId === "" || count < 0) return null;
    if (r.kind !== "sender" && r.kind !== "domain") return null;
    if (typeof r.match !== "string" || typeof r.destination !== "string") return null;
    return { ruleId: r.ruleId, kind: r.kind, match: r.match, destination: r.destination, count };
  }

  /** One contact-only sender line, or `null` — dropped for {@link heldGroupOf}'s reason. */
  private static heldSenderOf(raw: unknown): HeldReleaseSenderWire | null {
    const r = raw as Partial<HeldReleaseSenderWire>;
    const count = typeof r.count === "number" && Number.isFinite(r.count) ? Math.trunc(r.count) : -1;
    if (typeof r.sender !== "string" || r.sender === "" || count < 0) return null;
    return { sender: r.sender.toLowerCase(), count };
  }

  private static heldSendersOf(raw: unknown): HeldReleaseSenderWire[] {
    return Array.isArray(raw)
      ? raw.map((g) => HttpAdapter.heldSenderOf(g)).filter((g): g is HeldReleaseSenderWire => g !== null)
      : [];
  }

  async whyStayed(ids: readonly string[]): Promise<StayedWire[]> {
    if (ids.length === 0) return [];
    const res = await this.call("GET /screener/stayed", { query: `ids=${ids.map(encodeURIComponent).join(",")}` });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"GET /screener/stayed">(res).catch(() => null);
    const known = new Set<string>(["failed-checks", "set-aside", "replied", "filed-elsewhere"]);
    // A row this client cannot read is dropped: no reason is better than a wrong one.
    return Array.isArray(wire?.stayed)
      ? (wire.stayed as Partial<StayedWire>[]).filter((r): r is StayedWire =>
        typeof r.id === "string" && typeof r.why === "string" && known.has(r.why))
      : [];
  }

  async autoFiled(): Promise<AutoFiledWire> {
    const res = await this.call("GET /screener/auto-filed", {});
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"GET /screener/auto-filed">(res).catch(() => null);
    const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
    // A row this client cannot read is dropped: Put back names ids, and a guess names the wrong one.
    const items = Array.isArray(wire?.items)
      ? (wire.items as Array<Record<string, unknown>>).flatMap((r): AutoFiledItemWire[] => {
        const messageId = str(r.messageId);
        const to = str(r.to);
        const filedAt = str(r.filedAt);
        if (messageId === null || to === null || filedAt === null) return [];
        const claim = r.why === "impersonation";
        return [{
          messageId, to, filedAt, from: str(r.from), subject: str(r.subject),
          why: claim ? "impersonation" : null, brand: claim ? str(r.brand) : null,
        }];
      })
      : [];
    return { items, more: wire?.more === true };
  }

  async undoAutoFiled(ids: readonly string[]): Promise<AutoFiledUndoWire> {
    const res = await this.call("POST /screener/auto-filed/undo", { body: { messageIds: [...ids] } });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"POST /screener/auto-filed/undo">(res).catch(() => null);
    const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    return { putBack: idsOf(wire?.putBack), requested: idsOf(wire?.requested) };
  }

  async heldReleases(): Promise<HeldReleaseWire> {
    const res = await this.call("GET /screener/held-releases", {});
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"GET /screener/held-releases">(res);
    const groups = Array.isArray(wire.groups)
      ? wire.groups.map((g) => HttpAdapter.heldGroupOf(g)).filter((g): g is HeldReleaseGroupWire => g !== null)
      : [];
    // A server that does not state the total or the ceiling gets no invented one: zero groups say
    // "nothing to release", and a zero ceiling is read by the caller as "this door cannot press".
    // An older server sends no fingerprint and no dismissal — "" and false, which read as "this
    // offer cannot be dismissed here" and "not dismissed", never as an invented identity.
    return {
      groups,
      senders: HttpAdapter.heldSendersOf(wire.senders),
      total: typeof wire.total === "number" && Number.isFinite(wire.total) ? Math.trunc(wire.total) : 0,
      max: typeof wire.max === "number" && Number.isFinite(wire.max) ? Math.trunc(wire.max) : 0,
      fingerprint: typeof wire.fingerprint === "string" ? wire.fingerprint : "",
      dismissed: wire.dismissed === true,
    };
  }

  /**
   * ONE UNDECIDED-SENDER GROUP OFF THE WIRE, or `null` — the same refusal shape as
   * {@link heldGroupOf}: a row that cannot be read is dropped rather than rendered as a group
   * with an empty address, because the address is what the press names.
   */
  private static unscreenedGroupOf(raw: unknown): UnscreenedGroupWire | null {
    const r = raw as Partial<UnscreenedGroupWire>;
    const count = typeof r.count === "number" && Number.isFinite(r.count) ? Math.trunc(r.count) : -1;
    if (typeof r.address !== "string" || r.address === "" || count < 0) return null;
    return {
      address: r.address, count,
      newestAt: typeof r.newestAt === "string" ? r.newestAt : "",
    };
  }

  async unscreened(pile?: UnscreenedPileWire, after?: string): Promise<UnscreenedWire> {
    const q = new URLSearchParams();
    if (pile !== undefined) q.set("pile", pile);
    if (after !== undefined) q.set("after", after);
    const query = q.toString();
    const res = await this.call("GET /screener/unscreened", query === "" ? {} : { query });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"GET /screener/unscreened">(res);
    const groups = Array.isArray(wire.groups)
      ? wire.groups.map((g) => HttpAdapter.unscreenedGroupOf(g)).filter((g): g is UnscreenedGroupWire => g !== null)
      : [];
    // A server that states neither total nor ceiling gets no invented one: zero groups say
    // "nothing to screen", and a zero ceiling reads as "this door cannot press".
    return {
      groups,
      total: typeof wire.total === "number" && Number.isFinite(wire.total) ? Math.trunc(wire.total) : 0,
      complete: wire.complete !== false,
      max: typeof wire.max === "number" && Number.isFinite(wire.max) ? Math.trunc(wire.max) : 0,
      ...(wire.pile === "news" || wire.pile === "receipts" ? { pile: wire.pile } : {}),
      ...(typeof wire.next === "string" && wire.next !== "" ? { next: wire.next } : {}),
    };
  }

  /** One queue row off the wire, or `null` when it names no message to decide or no author. */
  private static waitingItemOf(raw: unknown): ScreenerWaitingItemWire | null {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    const sender = (typeof r.sender === "object" && r.sender !== null ? r.sender : {}) as Record<string, unknown>;
    const messageId = typeof r.messageId === "string" ? r.messageId : "";
    const address = typeof sender.address === "string" ? sender.address : "";
    if (messageId === "" || address === "") return null;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return {
      messageId, address,
      ...(r.share ? { share: r.share as ScreenerWaitingItemWire["share"] } : {}),
      name: typeof sender.name === "string" && sender.name !== "" ? sender.name : null,
      receivedAt: text(r.receivedAt), subject: text(r.subject), snippet: text(r.snippet),
      mailboxId: typeof r.mailboxId === "string" && r.mailboxId !== "" ? r.mailboxId : null,
      // A claim, or a letter held for want of confirmation (`held`, mail 0176): the server marks both.
      ...(typeof r.checked === "object" && r.checked !== null
        && ((r.checked as { reason?: unknown }).reason === "impersonation" || (r.checked as { held?: unknown }).held === true)
        ? { marked: true as const } : {}),
      ...(typeof r.checked === "object" && r.checked !== null && (r.checked as { reason?: unknown }).reason === "impersonation"
        && (r.checked as { claimsOnly?: unknown }).claimsOnly === true ? { claimsOnly: true as const } : {}),
      ...(typeof r.threadId === "string" && r.threadId !== "" ? { threadId: r.threadId } : {}),
    };
  }

  async screenerWaiting(page: { cursor?: string; limit?: number } = {}): Promise<ScreenerWaitingWire> {
    const q = new URLSearchParams();
    if (page.limit !== undefined) q.set("limit", String(page.limit));
    if (page.cursor) q.set("cursor", page.cursor);
    // This engine presents a removed mailbox's mail itself (`consentPartition`), so the page may leave it out.
    q.set("live", "1");
    const res = await this.call("GET /screener", { query: q });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire: Untrusted<AnswerOf<"GET /screener">> | null = await this.readUntrusted<"GET /screener">(res);
    // A body that is not a queue page is no answer. Read as an empty page it would say nobody is
    // waiting, and the partition would present held mail in the Ohbox on the strength of it.
    if (wire === null || typeof wire !== "object" || !Array.isArray(wire.items)) {
      throw new Error("GET /screener answered something that is not a queue page");
    }
    const items = wire.items.map((i) => HttpAdapter.waitingItemOf(i))
      .filter((i): i is ScreenerWaitingItemWire => i !== null);
    // A refused decision is back on the page, so only `pending`/`sent` ones are left off it.
    const inFlight = (Array.isArray(wire.pendingDecisions) ? wire.pendingDecisions : []).flatMap((raw): ScreenerWaitingWire["inFlight"] => {
      const d = raw as { subject?: unknown; scope?: unknown; state?: unknown; sent?: unknown };
      const refused = d.state === "refused";
      if (refused || typeof d.subject !== "string" || d.subject === "") return [];
      return d.scope === "sender" || d.scope === "domain" ? [{ scope: d.scope, match: d.subject.toLowerCase() }] : [];
    });
    return {
      items,
      nextCursor: typeof wire.nextCursor === "string" && wire.nextCursor !== "" ? wire.nextCursor : null,
      total: typeof wire.total === "number" && Number.isFinite(wire.total) && wire.total >= 0
        ? Math.trunc(wire.total) : null,
      inFlight,
      ...(Array.isArray(wire.pendingDecisions) ? { pendingDecisions: wire.pendingDecisions } : {}),
      ...(wire.copyBehind === true ? { copyBehind: true as const } : {}),
      // A list this build cannot read is no answer about any mailbox: read as absent, today's page.
      ...(Array.isArray(wire.gone) && wire.gone.every((id) => typeof id === "string" && id !== "")
        ? { gone: [...new Set(wire.gone as string[])].sort() } : {}),
    };
  }

  async screenUnscreened(addresses?: readonly string[], pile?: UnscreenedPileWire, after?: string): Promise<UnscreenedResultWire> {
    const res = await this.call("POST /screener/unscreened", {
      // Omitted rather than `null`, for `releaseHeld`'s reason: absent means EVERY group shown.
      body: {
        ...(addresses === undefined ? {} : { addresses: [...addresses] }),
        ...(pile === undefined ? {} : { pile }),
        ...(after === undefined ? {} : { after }),
      },
    });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"POST /screener/unscreened">(res);
    const screened = Array.isArray(wire.screened)
      ? wire.screened.map((g) => HttpAdapter.unscreenedGroupOf(g)).filter((g): g is UnscreenedGroupWire => g !== null)
      : [];
    return {
      screened,
      total: typeof wire.total === "number" && Number.isFinite(wire.total) ? Math.trunc(wire.total) : 0,
      ...(typeof wire.next === "string" && wire.next !== "" ? { next: wire.next } : {}),
    };
  }

  async dismissHeldRelease(fingerprint: string): Promise<void> {
    const res = await this.call("POST /screener/held-releases/dismiss", {
      body: { fingerprint },
    });
    if (!res.ok) throw await this.rejectionOf(res);
  }

  async releaseHeld(ruleIds?: readonly string[], senders?: readonly string[]): Promise<HeldReleaseResultWire> {
    const res = await this.call("POST /screener/held-releases", {
      // Omitted rather than `null`: absent `ruleIds` means EVERY group, absent `senders` NONE, and
      // a `null` on the wire would be a third state the server has to invent a meaning for.
      body: {
        ...(ruleIds === undefined ? {} : { ruleIds: [...ruleIds] }),
        ...(senders === undefined ? {} : { senders: [...senders] }),
      },
    });
    if (!res.ok) throw await this.rejectionOf(res);
    const wire = await this.readUntrusted<"POST /screener/held-releases">(res);
    const released = Array.isArray(wire.released)
      ? wire.released.map((g) => HttpAdapter.heldGroupOf(g)).filter((g): g is HeldReleaseGroupWire => g !== null)
      : [];
    return {
      released,
      releasedSenders: HttpAdapter.heldSendersOf(wire.releasedSenders),
      total: typeof wire.total === "number" && Number.isFinite(wire.total) ? Math.trunc(wire.total) : 0,
    };
  }

  async listAttachments(messageId: string): Promise<AttachmentWire[]> {
    return this.withDeadline(ATTACHMENT_LIST_TIMEOUT_MS, async (signal) => {
      const res = await this.call("GET /messages/:id/attachments", { params: { id: messageId }, signal, urgent: true });
      if (!res.ok) throw await this.rejectionOf(res, "read");
      const wire = await this.read(this.readUntrusted<"GET /messages/:id/attachments">(res), true);
      if (!Array.isArray(wire.items)) return [];
      return wire.items.map((raw): AttachmentWire => {
        const r = raw as Partial<AttachmentWire>;
        return {
          id: String(r.id ?? ""),
          filename: typeof r.filename === "string" ? r.filename : null,
          contentType: typeof r.contentType === "string" ? r.contentType : "application/octet-stream",
          sizeBytes: typeof r.sizeBytes === "number" && Number.isFinite(r.sizeBytes) ? r.sizeBytes : 0,
          inline: r.inline === true,
          contentId: typeof r.contentId === "string" && r.contentId !== "" ? r.contentId : null,
          messageId: typeof r.messageId === "string" ? r.messageId : messageId,
        };
      }).filter((a) => a.id !== "");
    });
  }

  /**
   * `GET /attachments/:id` — the bytes, live from the user's IMAP mailbox. ## The response is TWO different content
   * types and the branch order matters This route is `raw`: on success it answers `application/octet-stream` with the
   * file, but on failure it answers the ordinary JSON error envelope. So `res.ok` has to be checked BEFORE `blob()` —
   * reading the body as a Blob first would turn a 413's explanatory JSON into a "file" the surface would happily hand
   * the user as a download named after their PDF. `rejectionOf` carries the server's `code` through, which is what
   * lets the engine tell the size ceiling (`payload_too_large` → the `too_large` state, a sentence about the limit)
   * apart from a mail server that is simply down (`upstream_unavailable` → `failed`, a retry is reasonable). The
   * header deadline outlasts the IMAP admission window because a client abort cannot release a server slot.
   * Once headers arrive, a large attachment can finish streaming at the speed of the connection. `signal` ends the
   * whole of it. The file is left in no cache of the browser's: the engine holds it for as long as it is wanted.
   */
  async fetchAttachment(attachmentId: string, signal?: AbortSignal, arrived?: (came: number, stated?: number) => boolean): Promise<Blob> {
    const res = await this.fileCall(ATTACHMENT_HEADERS_TIMEOUT_MS, signal, async (until) => {
      const got = await this.call("GET /attachments/:id", {
        params: { id: attachmentId }, urgent: true, once: true, cache: "no-store", ...(until ? { signal: until } : {}),
      });
      if (!got.ok) throw await this.rejectionOf(got, "read");
      return got;
    });
    return this.read(this.idleBodyBlob(this.wholeFile(res), signal, arrived));
  }

  /** ONLY A 200 IS THE FILE ASKED FOR: a part of it (206), or what something on the way made of it, did not come. */
  private wholeFile(res: Response): Response {
    if (res.status === 200) return res;
    void res.body?.cancel?.().catch(() => {});
    throw new MutationRejectedError(`the answer is not the whole file (${res.status})`,
      { status: res.status, code: "network", retryable: true, retryAfterMs: retryAfterMsOf(res) });
  }

  /**
   * An attachment's body under an idle deadline: the deadline of the answer ends with its headers, and a connection that
   * died after them hung the read for good. The bound is on silence, not on the whole: a file that keeps coming takes the
   * time it needs. The runtime still makes the Blob, so a large file is not held twice.
   */
  private async idleBodyBlob(res: Response, signal?: AbortSignal, arrived: (came: number, stated?: number) => boolean = () => true): Promise<Blob> {
    const body = res.body;
    const tooMuch = () => new MutationRejectedError("the attachment is larger than this read may take", { code: "over_allowance", retryable: false });
    const stated = Number(res.headers.get("content-length") ?? 0);
    if (!arrived(0, stated)) {
      void body?.cancel?.().catch(() => {});
      throw tooMuch();
    }
    let came = 0;
    // React Native has no stream to watch: read as ever.
    if (!body || typeof body.pipeThrough !== "function" || typeof TransformStream !== "function") return responseBlob(res);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let end!: (err: unknown) => void;
    const ended = new Promise<never>((_, reject) => { end = reject; });
    let into: TransformStreamDefaultController<Uint8Array> | undefined;
    const stop = (err: unknown): void => { end(err); into?.error(err); };
    const left = (): void => stop(new DOMException("nobody waits for this file", "AbortError"));
    const wait = (stream: TransformStreamDefaultController<Uint8Array>) => {
      into = stream;
      clearTimeout(timer);
      timer = setTimeout(() => stop(new MutationRejectedError(
        `the attachment body stopped coming for ${ATTACHMENT_IDLE_MS} ms`, { code: "timeout", retryable: true },
      )), ATTACHMENT_IDLE_MS);
    };
    const watched = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      start: wait,
      transform: (piece, stream) => {
        wait(stream);
        came += piece.byteLength;
        if (arrived(came, stated)) stream.enqueue(piece);
        else stop(tooMuch());
      },
    }));
    const type = res.headers.get("content-type");
    signal?.addEventListener("abort", left);
    if (signal?.aborted) left();
    try {
      return await Promise.race([responseBlob(new Response(watched, type === null ? {} : { headers: { "content-type": type } })), ended]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", left);
    }
  }

  fetchForwardSource(messageId: string, maxBytes: number): Promise<Blob> {
    return this.withDeadline(30_000, async (signal) => {
      const query = new URLSearchParams({ format: "eml", maxBytes: String(maxBytes) });
      const res = await this.request("GET", `/messages/${encodeURIComponent(messageId)}/live-body?${query}`, {
        urgent: true, ...(signal ? { signal } : {}),
      });
      if (!res.ok) throw await this.rejectionOf(res, "read");
      const type = res.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (type !== "application/octet-stream") throw new Error("Message source unavailable");
      return responseBlob(res);
    });
  }

  async fetchScheduledFiles(draftId: string): Promise<ComposeAttachment[]> {
    const files: ComposeAttachment[] = [];
    const sizes: number[] = [];
    let after: string | null = null;
    do {
      const query: { query?: URLSearchParams } = after === null ? {} : { query: new URLSearchParams({ after }) };
      const page: ScheduledFilesPage = await this.withDeadline(SCHEDULED_FILES_PAGE_TIMEOUT_MS, async (signal) => {
        const res = await this.call("GET /drafts/:id/schedule/files", {
          params: { id: draftId }, ...query, urgent: true, ...(signal ? { signal } : {}),
        });
        if (!res.ok) throw await this.rejectionOf(res, "read");
        return this.readAnswer<"GET /drafts/:id/schedule/files">(res);
      });
      if (files.length === 0) for (const { filename, contentType, sizeBytes } of page.files) {
        files.push({ filename, contentType, contentBase64: "" });
        sizes.push(sizeBytes);
      }
      // Each piece is whole bytes and only a file's last one is padded, so the pieces join as they stand.
      for (const { file, contentBase64 } of page.parts) files[file]!.contentBase64 += contentBase64;
      if (page.next !== null && page.parts.length === 0) break;
      after = page.next;
    } while (after !== null);
    const whole = files.every(({ contentBase64: b64 }, i) =>
      (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0) === sizes[i]);
    if (after !== null || !whole) throw new Error("the scheduled files did not come back whole");
    return files;
  }

  /**
   * `POST /messages/:id/attachments/download-all` — the whole set as one zip.
   *
   * A POST with no body: the message id is in the path and the route reads nothing else. It still
   * goes through `request()`, which attaches the `X-CSRF-Token` every unsafe method needs (§1.3).
   *
   * Same two-content-type branch as `fetchAttachment` — zip on 200, JSON envelope on error — so
   * `res.ok` is checked first for the same reason.
   */
  async fetchAllAttachments(messageId: string): Promise<Blob> {
    const res = await this.call("POST /messages/:id/attachments/download-all", { params: { id: messageId } });
    if (!res.ok) throw await this.rejectionOf(res);
    return await responseBlob(this.wholeFile(res));
  }

  // ── mutations ────────────────────────────────────────────────────────────

  /**
   * The rules a decide's 200 says it wrote, as echo changes at the answer's seq: the created rule,
   * only when it is the one `createdRuleId` names, and each retargeted twin. Anything that is not
   * a readable rule is left to the drain.
   */
  private static decidedRules(body: unknown, seq: number): SyncChange[] {
    const b = body as { createdRuleId?: unknown; createdRule?: unknown; retargetedRules?: unknown } | null;
    const id = typeof b?.createdRuleId === "string" && b.createdRuleId !== "" ? b.createdRuleId : null;
    const echo = (r: RuleDTO, op: "create" | "update"): SyncChange =>
      ({ type: "rule", op, id: r.id, seq, updatedAt: r.updatedAt, entity: r });
    const out: SyncChange[] = [];
    if (id !== null && isRuleRow(b?.createdRule) && b.createdRule.id === id) out.push(echo(b.createdRule, "create"));
    for (const r of Array.isArray(b?.retargetedRules) ? b.retargetedRules : []) {
      if (isRuleRow(r) && r.id !== id) out.push(echo(r, "update"));
    }
    return out;
  }

  /** A message-DTO echo becomes one authoritative change at the echoed seq (§3.4). */
  private messageEcho(dto: EngineMessage, seq: number, op: "update" | "move", move?: { from: null; to: EngineMessage["folder"] }): SyncChange {
    return {
      type: "message",
      op,
      id: dto.id,
      seq,
      updatedAt: dto.updatedAt,
      entity: dto,
      ...(move ? { move } : {}),
    };
  }

  /**
   * THE 202 DOOR, READ IN ONE PLACE. Every mutation route answers 202 for one reason: the write
   * did not happen here, a record was written for the install that organizes the mailbox, and the
   * press is waiting on it. `pending: true` is the discriminator the service puts on the body.
   *
   * Read DEFENSIVELY and answer `null` for anything else: a body this code cannot parse is not a
   * queued answer, and guessing one would withhold a write that did happen. The holder's name
   * travels directly or, for the rules family, as the first named install in `travel` — that door
   * has no `organizer_requests` id, so `requestId` is null there rather than invented.
   */
  /** A JSON body when there is one — a 204 and an unparseable body both read as `null`. */
  private async jsonOrNull(res: Response): Promise<unknown> {
    return await res.json().catch(() => null);
  }

  private queuedAnswer(res: Response, body: unknown): MutationQueued | null {
    if (res.status !== 202) return null;
    const b = body as { pending?: unknown; requestId?: unknown; holder?: { name?: unknown } | null; travel?: unknown } | null;
    if (!b || b.pending !== true) return null;
    const named = (h: unknown): string | null => {
      const n = (h as { name?: unknown } | null)?.name;
      return typeof n === "string" && n.trim() !== "" ? n : null;
    };
    // A rule edit's `travel` is an OBJECT (`RuleTravel`, one leg per held mailbox under
    // `pending`), not a list — read both, or a rule's holder is never named.
    const t = b.travel as { pending?: unknown } | null | undefined;
    const legs: unknown[] = Array.isArray(b.travel) ? b.travel : Array.isArray(t?.pending) ? t!.pending as unknown[] : [];
    const holder = b.holder
      ? named(b.holder)
      : (legs.map((leg) => named((leg as { holder?: unknown } | null)?.holder)).find((n) => n !== null) ?? null);
    // The request ids: the top-level one a move or decision names, else one per rule leg.
    const ids = [b.requestId, ...legs.map((leg) => (leg as { requestId?: unknown } | null)?.requestId)]
      .filter((v): v is string => typeof v === "string" && v !== "");
    return {
      settlement: "queued",
      queuedWith: { name: holder },
      requestId: ids[0] ?? null,
      requestIds: [...new Set(ids)],
      changes: [],
      seq: null,
    };
  }

  async mutate(
    m: EngineMutation,
    opts: {
      idempotencyKey: string; createAttempted?: boolean; exactDraftRevision?: boolean;
      schedulePress?: { id: string; replay: boolean; asked: boolean };
      createdRow?: CreatedDraftRow; onDraftRow?: (row: CreatedDraftRow) => Promise<void>;
      onScheduleAsk?: () => Promise<void>;
      pressAgeMs?: number; signal?: AbortSignal;
    },
  ): Promise<MutationAnswer & { copyEcho?: number }> {
    /* The state verbs' press age, beside their key; `undefined` sends no header (every other kind). */
    const age = opts.pressAgeMs === undefined ? {} : { pressAgeMs: opts.pressAgeMs };
    /* The attempt's own signal, on every request it makes: the engine aborts it when it ends the
       attempt, and nothing more of it leaves. A send is given none. */
    const sig = opts.signal === undefined ? {} : { signal: opts.signal };
    const copyReceipt = (res: Response): { copyEcho?: number } => {
      const copyEcho = this.copySequence(res);
      return copyEcho === undefined ? {} : { copyEcho };
    };
    switch (m.kind) {
      case "move": {
        const res = await this.call("POST /messages/:id/move", {
          params: { id: m.messageId },
          body: {
            folder: m.folder, ...(m.from !== undefined ? { from: m.from } : {}),
            ...(m.pressRule === true ? { pressRule: true } : {}),
          },
          copyEchoLater: this.copyEchoLater, idempotencyKey: opts.idempotencyKey, ...sig, ...age,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const body = await this.readAnswer<"POST /messages/:id/move">(res).catch(() => null);
        // 200 IS A MOVE MADE; 202 IS A MOVE ASKED FOR (`routes/messages.ts`). The 202's body is
        // the message UNMOVED beside the request — reading it as the echo of a move would paint
        // the row where nothing has put it.
        const queued = this.queuedAnswer(res, body);
        if (queued) return queued;
        const dto = body as EngineMessage;
        return {
          changes: seq !== null ? [this.messageEcho(dto, seq, "move", { from: null, to: m.folder as EngineMessage["folder"] })] : [],
          seq, ...copyReceipt(res),
        };
      }

      case "message_delete": {
        const res = await this.call("DELETE /messages/:id", {
          params: { id: m.messageId },
          idempotencyKey: opts.idempotencyKey, ...sig, ...age,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const body = await this.readAnswer<"DELETE /messages/:id">(res).catch(() => null);
        // 202 = the delete became a request for the organizer; nothing is in the bin yet.
        const queued = this.queuedAnswer(res, body);
        if (queued) return queued;
        const dto = body as EngineMessage;
        // The echo is the tombstone, at the echoed seq — op:"delete" carries no entity (§3.4),
        // and the apply core turns it into `entity: null` for every selector.
        return {
          changes: seq !== null
            ? [{ type: "message", op: "delete", id: dto.id, seq, updatedAt: dto.updatedAt }]
            : [],
          seq,
          ...(body && "alreadyGone" in body && body.alreadyGone ? { alreadyGone: true as const } : {}),
        };
      }

      case "triage_set": {
        const res = await this.call("POST /messages/:id/triage", {
          params: { id: m.messageId },
          body: {
            state: m.state, ...(m.bubbleUpAt ? { bubbleUpAt: m.bubbleUpAt } : {}),
            ...(m.restoreOpenReadAt ? { restoreOpenReadAt: m.restoreOpenReadAt } : {}),
            ...(m.whileIn !== undefined ? { whileIn: m.whileIn } : {}),
          },
          idempotencyKey: opts.idempotencyKey, ...sig, ...age,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        // The triage endpoint returns the MessageStateDTO without an X-Sync-Seq
        // echo — the engine reconciles via the next /sync drain.
        return { changes: [], seq: this.noteSeq(res) };
      }

      case "screener_decide": {
        const res = await this.call("POST /screener/:id", {
          params: { id: m.senderId },
          body: {
            decision: m.decision,
            ...(m.alwaysFrom ? { alwaysFrom: m.alwaysFrom } : {}),
            ...(m.shownSuggestionId ? { shownSuggestionId: m.shownSuggestionId } : {}),
            // THE DESTINATION, TRANSLATED TO THE SERVER'S VOCABULARY: `dest` is a VIEW on this side (`reads`) and a
            // FOLDER on the wire (`ohmail/Reads`), because every other endpoint that names a place already takes a
            // folder: `POST /messages/:id/move` takes `{folder}` and `POST /rules` takes `{destination}`. A second
            // spelling reachable only here is a translation somebody has to remember; this is the one line that does
            // it. OMITTED when absent rather than sent as `null`: the server reads an absent `dest` as the two-folder
            // default it has always had, which is what keeps a client that predates this field working unchanged.
            ...(m.dest ? { dest: FOLDER_OF_VIEW[m.dest] } : {}),
            ...(m.confirmedIds !== undefined
              ? {
                  scope: m.scope === "domain" ? "confirmed_domain" : "confirmed_sender",
                  confirmedIds: m.confirmedIds,
                } as const
              : m.scope ? { scope: m.scope } : {}),
            ...(m.unsubscribeIds === undefined ? {} : { unsubscribeIds: m.unsubscribeIds }),
            // The past-mail answer, omitted when unstated on the line above's reasoning: an older
            // client that cannot ask keeps the server's default rather than silently declining.
            ...(m.applyRetro === undefined ? {} : { applyRetro: m.applyRetro }),
          },
          copyEchoLater: this.copyEchoLater, idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        // Response is { messageId, appliedFolder, createdRuleId, createdRule, retargetedRules } — the rules are
        // echoed below; the moved held mail arrives via /sync. EXCEPT ON A MAILBOX THIS ACCOUNT DOES NOT ORGANIZE: There the server answers
        // `202 { pending: true, requestId, holder }`: the decision is recorded for the install that DOES organize the
        // mailbox, and nothing has been filed. That answer has to reach the caller, because nothing else will ever
        // mention it — a queued decision writes no `change_log` row, so the drain below carries nothing, the
        // optimistic overlay is dropped on confirm, and the sender comes back looking undecided. READ DEFENSIVELY,
        // and a body this code cannot parse is simply not a queued decision: the shapes that reach here are a 200
        // with a decision result, a 200 from an older server, and this.

        // Guessing `pending` from anything less than the flag itself would withhold a filing that did happen.
        const decided = await this.readAnswer<"POST /screener/:id">(res).catch(() => null);
        const seq = this.noteSeq(res);
        // Through the same door as Move and Delete now: this case read the 202 correctly before
        // they did, and reading it in one place is what stops the next case forgetting.
        const queued = this.queuedAnswer(res, decided);
        if (queued) return queued;
        // THE RULES IT WROTE, as `rule_create` echoes its rule: a door whose drain lags the server
        // (the desktop's Cloud mirror mid-pull) holds the decision from the confirm on. The held
        // mail's moves are not here, so the engine still drains. No seq, no echo.
        const echo = seq === null ? [] : HttpAdapter.decidedRules(decided, seq);
        const createdRuleId = (decided as { createdRuleId?: unknown } | null)?.createdRuleId;
        const wrote = {
          ...copyReceipt(res),
          ...(echo.length > 0 ? { partialEcho: true as const } : {}),
          ...(typeof createdRuleId === "string" && createdRuleId !== "" ? { entityId: createdRuleId } : {}),
          ...unsubscribesLeft(decided),
        };
        // A 200 CAN NOW CARRY A QUEUED HALF (0.20, account-wide decisions): the server filed the
        // mailboxes it organizes and queued the rest for their holders — `mailboxes.requested`
        // names them. Surfaced as `pendingWith` on the CONFIRMED outcome, because after the echo
        // retires the overlay those mailboxes' rows are still held, and nothing else can say why
        // (`screener-state.ts#markQueued` is the reader). Absent or malformed reads as the
        // fully-filed decision an older server answers.
        const requested = (decided as { mailboxes?: { requested?: unknown } } | null)?.mailboxes?.requested;
        if (Array.isArray(requested) && requested.length > 0) {
          const named = requested
            .map((r) => (r as { holder?: { name?: unknown } | null } | null)?.holder?.name)
            .find((n) => typeof n === "string" && n.trim() !== "");
          return { changes: echo, seq, pendingWith: { name: typeof named === "string" ? named : null }, ...wrote };
        }
        /* A TAKEOVER NOT LANDED YET: the rule is written and the held mail moves once this install
           organizes. To the queue that is the same fact as a queued half — decided, not carried
           out — so the sender stays out of it instead of coming back on the confirm. */
        const awaiting = (decided as { mailboxes?: { awaiting?: unknown } } | null)?.mailboxes?.awaiting;
        if (Array.isArray(awaiting) && awaiting.length > 0) {
          return { changes: echo, seq, pendingWith: { name: null }, ...wrote };
        }
        return { changes: echo, seq, ...wrote };
      }

      case "feed_mark_seen": {
        // No batch endpoint — one PATCH per message (idempotent by definition,
        // §1.6); each echoes the updated DTO + X-Sync-Seq.
        //
        // `via: "glance"` on every one, because this verb IS the involuntary read (the per-card
        // dwell, the leave-commit): the server marks read WITHOUT spending a resurface pin, so
        // a sweep that covers a pinned row reads it and leaves the pin standing — the same
        // thing the overlay paints (`mutations.ts#feed_mark_seen`).
        const changes: SyncChange[] = [];
        let seq: number | null = null;
        let copyEcho: number | undefined;
        // PER ID: an id refused stale behind a newer read decision is skipped and the rest go on;
        // only a glance whose every id was stale is refused (the engine settles it silent).
        let stale: MutationRejectedError | null = null;
        let applied = 0;
        for (const id of m.messageIds ?? []) {
          if (!this.hasMessageId(id)) continue;
          const res = await this.call("PATCH /messages/:id", {
            params: { id }, body: { unread: false, via: "glance" }, copyEchoLater: this.copyEchoLater, ...age, ...sig,
          });
          if (!res.ok) {
            const rejection = await this.rejectionOf(res);
            if (rejection.code === "stale_press") { stale = rejection; continue; }
            if (isMissingOutboxTarget(rejection, m.kind)) {
              logObsoleteOutboxChanges(1);
              continue;
            }
            throw rejection;
          }
          applied += 1;
          const receipt = this.copySequence(res);
          if (receipt !== undefined) copyEcho = Math.max(receipt, copyEcho ?? 0);
          const s = this.noteSeq(res);
          // A read-state patch names no folder, so it is never the queued arm.
          const dto = (await this.readAnswer<"PATCH /messages/:id">(res)) as MessageDTO;
          if (s !== null) {
            changes.push(this.messageEcho(dto, s, "update"));
            seq = s;
          }
        }
        if (applied === 0 && stale !== null) throw stale;
        return { changes, seq, ...(copyEcho === undefined ? {} : { copyEcho }) };
      }

      case "mark_seen": {
        // ONE capped batch request — `PATCH /messages { ids, unread }`. The per-message loop `feed_mark_seen` runs
        // above is what this replaces: N requests meant N transactions and N chances to leave a selection
        // half-flipped, and it could not carry one Idempotency-Key for one user intent. No echo is turned into
        // changes. The route emits one `change_log` row per message at DISTINCT seqs, and `X-Sync-Seq` can only carry
        // the last of them, so fabricating N changes at one seq would write the mirror's cursor past deltas it never
        // applied. The engine's `dispatch` sees `changes: []` and pulls the authoritative drain instead — the same
        // contract `triage_set` and `screener_decide` already use, and the overlay holds the user's view steady until
        // it lands.

        // `via` travels when the surface set it: a glance-labelled read must reach the server AS a glance, so it
        // marks read without spending a resurface pin (`MessageService.markSeen`). Deliberate reads (no `via`) keep
        // answering pins exactly as before.
        const res = await this.call("PATCH /messages", {
          body: {
            ids: m.messageIds, unread: m.unread, ...(m.via ? { via: m.via } : {}), ...(m.openRead ? { openRead: true } : {}),
            // An Undo's restore travels whenever present, `{}` included: it also says "spend no pin".
            ...(m.restoreOpenReadAt !== undefined ? { restoreOpenReadAt: m.restoreOpenReadAt } : {}),
          },
          copyEchoLater: this.copyEchoLater, idempotencyKey: opts.idempotencyKey, ...sig, ...age,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        return { changes: [], seq: this.noteSeq(res), ...copyReceipt(res) };
      }

      case "mail_send":
        return this.mailSend(m, opts.idempotencyKey, opts.createAttempted === true, opts.createdRow, opts.onDraftRow, opts.onScheduleAsk, opts.schedulePress, opts.exactDraftRevision);

      /**
       * THIS CASE IS WHERE TAGS REACH THE WIRE. It threw `UnsupportedMutationError` until it existed, which made a
       * fully-built tag UI do nothing on every real account: the picker, the `t` shortcut and the bulk verb all
       * called `mutate`, the optimistic effect painted the tag on the row, and the adapter then rejected it — so the
       * overlay rolled back and the tag vanished, with no error a user could see. Fixtures served it in place and
       * stayed green throughout. THE BODY IS A DELTA, NOT `m.labels`. The mutation carries a full next-labels array
       * (filled by `Engine.enrich`) for the OPTIMISTIC effect, and sending that array to the server would be a
       * read-modify-write: two concurrent toggles of DIFFERENT tags on one message each compute their array from the
       * same starting state, and whichever request lands second silently erases the other's tag.
       */

      /**
       * So the local effect uses the array and the wire uses `{ tagId, assigned }` — one row, idempotent in both
       * directions (`INSERT … ON CONFLICT DO NOTHING` / `DELETE`), and immune to that race. No echo is turned into
       * changes, matching `triage_set` and `mark_seen`: the route emits a `message` update, `dispatch` sees `changes:
       * []` and pulls the authoritative drain, and the overlay holds the user's view steady until it lands.
       */
      case "tag_assign": {
        const res = await this.call("POST /messages/:id/tags", {
          params: { id: m.messageId },
          body: m.createName === undefined
            ? { tagId: m.tagId, assigned: m.assigned }
            // TAG-OR-CREATE: the name the user typed, plus the id to mint it under, so the
            // optimistic paint and the stored row agree. An existing name wins over the id.
            : { tagId: m.tagId, name: m.createName, assigned: m.assigned },
          idempotencyKey: opts.idempotencyKey, ...sig, ...age,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        return { changes: [], seq: this.noteSeq(res) };
      }

      /**
       * THE TAG CRUD REACHES THE WIRE. `POST /tags`, `PATCH /tags/:id` and `DELETE /tags/:id` have been mounted and
       * contract-tested since the tags backend landed, with no caller — the same "built, tested, unreachable" shape
       * the rules CRUD below was in, and the one `tag_assign`'s own comment in `types.ts` records for `tag_assign`
       * itself. THE ID IS NOT SENT, AND THAT IS THE `rule_create` PRECEDENT, NOT AN OVERSIGHT: `POST /tags` takes `{
       * name, hue? }` and the database mints the id (`TagsService.create` inserts without one). So the optimistic
       * row's `tagId` is a CLIENT-LOCAL name for a row that does not exist yet, exactly as `rule_create`'s
       * `ctx.uuid()` is: the overlay is deleted the moment the mutation confirms, and the server's own row arrives in
       * the `create` change returned here. The two ids never have to agree because they never coexist.
       */

      /**
       * Sending the client's id would be worse than useless — the server ignores it, and a reader of this code would
       * believe the row was created under it.
       */
      case "tag_create": {
        const res = await this.call("POST /tags", {
          body: m.hue === undefined ? { name: m.name } : { name: m.name, hue: m.hue },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"POST /tags">(res);
        return {
          changes: seq === null ? [] : [{ type: "tag", op: "create", id: dto.id, seq, updatedAt: dto.updatedAt ?? dto.createdAt ?? "", entity: dto }],
          seq,
        };
      }

      case "tag_rename": {
        const res = await this.call("PATCH /tags/:id", {
          params: { id: m.tagId },
          body: { name: m.name },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"PATCH /tags/:id">(res);
        return {
          changes: seq === null ? [] : [{ type: "tag", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? dto.createdAt ?? "", entity: dto }],
          seq,
        };
      }

      /**
       * RECOLOUR — the {@link tag_rename} PATCH with `hue` in place of `name`. The two are
       * separate verbs, not one wide one, so each request carries exactly the field that
       * changed; `TagsService.update` merges whatever is sent over what it holds.
       */
      case "tag_recolor": {
        const res = await this.call("PATCH /tags/:id", {
          params: { id: m.tagId },
          body: { hue: m.hue },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"PATCH /tags/:id">(res);
        return {
          changes: seq === null ? [] : [{ type: "tag", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? dto.createdAt ?? "", entity: dto }],
          seq,
        };
      }

      /**
       * 204 WITH NO BODY, and a missing tag is success — the same reading `rule_delete` uses below.
       * The tag is gone either way, which is what the caller asked for; treating "already
       * gone" as a failure would roll back an optimistic delete that was correct.
       *
       * No `changes` are returned even though the server appends one `message` change per
       * message that carried the tag: a 204 carries no payload to read them from. They arrive
       * on the next drain, and the optimistic effect has already cleared the chips.
       */
      case "tag_delete": {
        const res = await this.call("DELETE /tags/:id", {
          params: { id: m.tagId },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (await this.absentTarget(res, m.kind)) return { changes: [], seq: null };
        if (!res.ok) throw await this.rejectionOf(res);
        return { changes: [], seq: this.noteSeq(res) };
      }

      /**
       * ═══ THE FOLDER VERBS REACH THE WIRE (FOLDERS-SPEC.md stage 2) ═══════════════════════
       *
       * Every verb answers the subject's fresh DTO wearing its PENDING MARKER (`FolderDTO.op`)
       * — the API records the command; the worker executes it seconds later and the settled
       * entity arrives on the drain. The echo is returned as a change so the server's own
       * pending row replaces the optimistic one (create swaps the client-local id for the
       * server's, exactly `tag_create`'s two-ids-never-coexist rule).
       */
      case "folder_create": {
        const res = await this.call("POST /folders", {
          body: { mailboxId: m.mailboxId, name: m.name },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"POST /folders">(res);
        return {
          changes: seq === null ? [] : [{ type: "folder", op: "create", id: dto.id, seq, updatedAt: dto.updatedAt ?? "", entity: dto }],
          seq,
        };
      }

      case "folder_rename": {
        const res = await this.call("PATCH /folders/:id", {
          params: { id: m.folderId },
          body: { name: m.name },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"PATCH /folders/:id">(res);
        return {
          changes: seq === null ? [] : [{ type: "folder", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "", entity: dto }],
          seq,
        };
      }

      /**
       * DELETE answers 200 WITH the DTO — the entity persists, wearing `op: { kind: "delete" }`,
       * until the worker's sweep finishes and the tombstones drain. A missing folder is success, the
       * `tag_delete` reading: the folder is gone, which is what the caller asked for.
       */
      case "folder_delete": {
        const res = await this.call("DELETE /folders/:id", {
          params: { id: m.folderId },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (await this.absentTarget(res, m.kind)) return { changes: [], seq: null };
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"DELETE /folders/:id">(res);
        return {
          changes: seq === null ? [] : [{ type: "folder", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "", entity: dto }],
          seq,
        };
      }

      /**
       * DISMISS a failed command. The answer is either the folder shed of its marker (rename/
       * delete refusals) or `{ dismissed: true }` — a failed CREATE took its row with it, and
       * the authoritative `folder` delete arrives on the drain the empty `changes` triggers.
       */
      case "folder_op_dismiss": {
        const res = await this.call("DELETE /folders/:id/op", {
          params: { id: m.folderId },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (res.status === 404) return { changes: [], seq: null };
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const body = await this.readAnswer<"DELETE /folders/:id/op">(res);
        if (!("id" in body)) return { changes: [], seq };
        return {
          changes: seq === null ? [] : [{ type: "folder", op: "update", id: body.id, seq, updatedAt: body.updatedAt ?? "", entity: body }],
          seq,
        };
      }

      /**
       * The rules CRUD reaches the wire — `DELETE /rules/:id` and `PATCH /rules/:id`, mounted and
       * contract-tested since the rules backend landed, with no caller until this case. A 204
       * carries no body, so `changes: []` is not a chosen no-echo — there is literally no DTO;
       * `dispatch` turns it into an immediate `syncOnce()`, and the optimistic tombstone holds the
       * row off screen until the authoritative delete lands. `PATCH` does return the updated
       * `RuleDTO` and is echoed: one row at one seq, so the `mark_seen` objection does not arise.
       */

      /**
       * A second tab or a queued retry can find a rule already removed. Keep the optimistic
       * tombstone only when the service confirms that specific outcome.
       */
      case "rule_delete": {
        const res = await this.call("DELETE /rules/:id", {
          params: { id: ruleAddress(m) },
          ...(m.key === undefined && m.release === undefined ? {} : {
            body: { ...(m.key === undefined ? {} : { key: m.key }), ...(m.release ? { release: m.release } : {}) },
          }),
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (m.release === undefined && await this.absentTarget(res, m.kind)) return { changes: [], seq: null };
        if (!res.ok) throw await this.rejectionOf(res);
        // 204 IS A RULE GONE; 202 IS A DELETE ASKED FOR — the route's own words, and on an
        // account whose every live mailbox another install organizes the row is deliberately
        // still there. Reading the 202 as a 204 is telling somebody a rule is gone while the
        // offline organizer still runs it (`routes/rules.ts`, the `asked()` note).
        const queued = this.queuedAnswer(res, await this.jsonOrNull(res));
        if (queued) return queued;
        return { changes: [], seq: this.noteSeq(res) };
      }

      case "rule_update": {
        const res = await this.call("PATCH /rules/:id", {
          params: { id: ruleAddress(m) },
          body: {
            ...(m.key === undefined ? {} : { key: m.key }),
            destination: m.destination,
            ...(m.release ? { release: m.release } : {}),
            ...(m.enabled === undefined ? {} : { enabled: m.enabled }),
            // Omitted unless an address rule is lifted over its domain's (`address-rank.ts`).
            ...(m.priority === undefined ? {} : { priority: m.priority }),
            // OMITTED when the caller said nothing, and that is the whole contract: the server
            // re-arms a retarget's retro by default, and reads an explicit `true` as "apply this
            // rule to my old mail" even when the destination did not move. Sending the default
            // anyway would make every habit-click PATCH a whole-backlog walk.
            ...(m.applyRetro === undefined ? {} : { applyRetro: m.applyRetro }),
            // A Rules-page Change's re-filing, always beside `applyRetro: false`.
            ...(m.refile === true ? { refile: true } : {}),
            // An undo keeps the rule's provenance; a press omits it and makes the rule the person's.
            ...(m.keepProvenance === true ? { keepProvenance: true } : {}),
            ...(m.keepProvenance === true && m.restoreProvenance !== undefined ? { restoreProvenance: m.restoreProvenance } : {}),
          },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const body = await this.readAnswer<"PATCH /rules/:id">(res).catch(() => null);
        // 202 = the edit wrote nothing here; the body carries the UNCHANGED rule.
        const queued = this.queuedAnswer(res, body);
        if (queued) return queued;
        const dto = body as RuleDTO;
        const waiting = m.release && body && "travel" in body ? body.travel.pending[0] : undefined;
        return {
          changes: seq === null ? [] : [{ type: "rule", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt, entity: dto }],
          seq,
          ...(m.release?.messageIds.length ? { partialEcho: true } : {}),
          ...(waiting ? { pendingWith: { name: waiting.holder.name } } : {}),
        };
      }

      /**
       * `POST /rules` — mounted since §5.6 and called by nothing: only the Screener's own endpoint ever created a
       * rule. This case makes "rule this sender" reachable from the Ohbox, Reads and Receipts, where `POST
       * /screener/:id` answers 404 because the mail has left the gate. The body is three fields, and `priority` is
       * deliberately not one: unstated, it starts a new row at 0 and leaves an existing one's alone (`enabled`
       * defaults to true), and a client asserting a ranking would choose precedence from a sheet with no such control.
       * The echo is safe: 201 returns the created `RuleDTO` with `X-Sync-Seq` — one entity at one seq, so it cannot
       * move the cursor past deltas the mirror never applied (the objection that stops `mark_seen`); a missing header
       * degrades to `changes: []` and `dispatch` pulls the drain.
       */

      /**
       * One rule per key: a create over a key the account already has a rule for answers THAT rule at 200, with a
       * seq only when the server changed it, and the echo below upserts it by id. The `Idempotency-Key` decides the
       * replay: a retry after a lost response gets its first press's status and body back, and the same key with a
       * different body is a 409. The service claims the key inside its own transaction, which is what keeps the
       * concurrent case to one answer.
       */
      case "rule_create": {
        const res = await this.call("POST /rules", {
          body: {
            kind: m.ruleKind, match: m.match, destination: m.destination,
            ...(m.release ? { release: m.release } : {}),
            ...(m.screenerMessageId ? { screenerMessageId: m.screenerMessageId } : {}),
            ...(m.shownSuggestionId ? { shownSuggestionId: m.shownSuggestionId } : {}),
            // Omitted unless an address rule is lifted over its domain's (`address-rank.ts`).
            ...(m.priority === undefined ? {} : { priority: m.priority }),
            // The second term, and OMITTED rather than sent as `null` when there is none — unlike
            // `applyRetro` one line down, and for the opposite reason. `applyRetro`'s default is a
            // DECISION this client owns, so it states it explicitly; `subjectContains` has no
            // default to own (absent means "an ordinary one-term rule"), and sending `null` on every
            // rule the sender sheet writes would put a field in the request body of a caller that
            // has nothing to say about it — and in the `Idempotency-Key` request hash of every one
            // of them, changing the hash of requests whose meaning did not change.
            ...(m.subjectContains ? { subjectContains: m.subjectContains } : {}),
            // The third term (mail 0052): omitted when absent, on the line above's reasoning —
            // no default to own, and no `null` in the idempotency hash of callers with nothing
            // to say about it.
            ...(m.bodyContains ? { bodyContains: m.bodyContains } : {}),
            // Sent on every call, never omitted. The server treats an absent field as `true`;
            // the surface decides what actually ships, from one constant it can flip in one
            // line (`sender-screening.ts#RETRO_DEFAULT_ON`). `?? true` keeps a caller that has
            // not been updated on the server's own default rather than silently declining.
            applyRetro: m.applyRetro ?? true,
          },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const body = await this.readAnswer<"POST /rules">(res).catch(() => null);
        // 201 IS A RULE THAT EXISTS; 202 IS A RULE ASKED FOR — no `rules` row was written here.
        const queued = this.queuedAnswer(res, body);
        if (queued) return queued;
        const dto = body as RuleDTO;
        const waiting = m.release && body && "travel" in body ? body.travel.pending[0] : undefined;
        return {
          changes: seq === null ? [] : [{ type: "rule", op: "create", id: dto.id, seq, updatedAt: dto.updatedAt, entity: dto }],
          seq,
          ...(m.release?.messageIds.length ? { partialEcho: true } : {}),
          ...(waiting ? { pendingWith: { name: waiting.holder.name } } : {}),
          // The server's row id: a surface waiting on this rule's backlog pass names it by this.
          ...(typeof dto?.id === "string" ? { entityId: dto.id } : {}),
          // 201 mints a row the server had never seen; 200 is an existing one (changed or not).
          // Only the 201 is proof a NEW rule was made — the one evidence that separates the two,
          // and the only thing that licenses deleting one. Carried as `false` on the 200, never dropped.
          ruleCreated: res.status === 201,
        };
      }

      /**
       * Autosave — `POST /drafts` on a create, `PUT /drafts/:id` on an update; both mounted since the drafts backend
       * landed, one with a single caller and one with none. The create returns its id, and that is the point:
       * `entityId` lets the surface adopt it, so the next autosave PUTs the same row and the send sends it — without
       * it, every two seconds of typing is a new `drafts` row. The echo also goes into `changes`, so the mirror holds
       * the real row under the real id while the client-local overlay drops. For ordinary drafts one of `body`/`html` —
       * identical to the send path: `DraftsService` derives the plain half from the sanitized markup and refuses a
       * request asserting what plaintext readers see.
       */

      /**
       * No `Idempotency-Key` replay is relied on: the key is forwarded, and a retried autosave is harmless either way
       * — a PUT is set-to-a-value, a duplicated POST leaves one empty-ish draft. Nothing here sends.
       */
      case "draft_save": {
        const fields = {
          subject: m.subject,
          ...bodyOnWire(m),
          ...(m.replyAlternate !== undefined ? { replyAlternate: m.replyAlternate } : {}),
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          ...(m.attachmentNames !== undefined ? { attachmentNames: m.attachmentNames } : {}),
        };
        if (m.draftId === null
          && (opts.createAttempted === true || this.createAttempted.has(opts.idempotencyKey))) {
          // A create under this key already went out and its answer was unreadable — see
          // `createAttempted`. `POST /drafts` ignores the key, so trying again writes a SECOND
          // draft rather than returning the first, and an autosave loop turns that into one new
          // draft per attempt.
          throw new MutationRejectedError(
            "ohmail could not tell whether this draft was created, and will not create a second "
              + "one. Reload to see what the server has.",
            { code: "draft_unverified", status: null, retryable: false },
          );
        }
        if (m.draftId === null) {
          const res = await this.call("POST /drafts", {
            body: {
              // The act may name no mailbox; the wire's create needs one, and the server refuses a create without.
              mailboxId: m.mailboxId as string,
              threadId: m.threadId ?? null,
              inReplyToMessageId: m.inReplyToMessageId ?? null,
              ...(m.forwardOfMessageId ? { forwardOfMessageId: m.forwardOfMessageId } : {}),
              ...(m.forwardOfMessageId && m.forwardParts !== undefined ? { forwardParts: m.forwardParts } : {}),
              ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
              // Only the create names the discarded draft whose files it takes; a patch may not.
              ...(m.filesOf !== undefined ? { filesOf: m.filesOf } : {}),
              ...fields,
            },
            idempotencyKey: opts.idempotencyKey, ...sig,
          });
          if (!res.ok) throw await this.rejectionOf(res);
          const seq = this.noteSeq(res);
          const dto = await readJsonOrAmbiguous<Partial<AnswerOf<"POST /drafts">>>(res, "draft save");
          if (!dto.id) {
            /**
             * Parsed, but without the id it promised: the row may exist and this client cannot
             * name it. The old sentence promised ohmail would "ask again under the same key" —
             * it does not, because this route ignores the key, so asking again wrote a second
             * draft. The key is remembered instead, and the branch above refuses the repeat.
             */
            this.createAttempted.add(opts.idempotencyKey);
            throw new MutationRejectedError(
              "We could not read the server's answer to this draft save, so ohmail cannot tell "
                + "whether it was created. It will not create a second one.",
              {
                code: "unreadable_response", status: res.status, retryable: true,
                retryAfterMs: retryAfterMsOf(res),
                // PERSISTED WITH THE INTENT: this set dies with the adapter, the outbox row does not.
                createAttempted: true,
              },
            );
          }
          // THE VERSION THIS CLIENT WAS TOLD, kept — see `revisionForDraft`. The row was just
          // written from this screen, so it is a version this client vouched for by writing it.
          await requireDraftQuoteEcho(m.html, dto.html, dto.id);
          requireDraftSourceEcho(m.forwardSources, dto.forwardSources, dto.id);
          this.noteDraftRevision(dto.id, dto.contentRevision);
          return {
            changes: seq === null ? [] : [{
              type: "draft", op: "create", id: dto.id, seq,
              updatedAt: dto.updatedAt ?? dto.createdAt ?? "",
              entity: dto as unknown as Record<string, unknown>,
            }],
            seq,
            entityId: dto.id,
            ...(typeof dto.contentRevision === "string" && dto.contentRevision !== "" ? { revision: dto.contentRevision } : {}),
          };
        }
        // The version the editor's words are based on, past this client's own later saves.
        const stated = opts.exactDraftRevision ? m.ifContentRevision : this.ownVersion(m.draftId, m.ifContentRevision);
        const res = await this.call("PUT /drafts/:id", {
          params: { id: m.draftId },
          // `mailboxId` rides the update too: the sending identity follows the From pick for
          // as long as the row is a draft (the server refuses the move past `draft`), so a
          // draft closed here and reopened on another device carries the pick with it.
          body: {
            ...fields, ...(m.mailboxId ? { mailboxId: m.mailboxId } : {}),
            // Absent leaves the row's own (the server's patch rule); `null` clears it.
            ...(m.forwardOfMessageId !== undefined ? { forwardOfMessageId: m.forwardOfMessageId } : {}),
            ...(m.forwardParts !== undefined ? { forwardParts: m.forwardParts } : {}),
            ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
            ...(stated ? { ifContentRevision: stated } : {}),
          },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto: Partial<AnswerOf<"PUT /drafts/:id">> = await this.readAnswer<"PUT /drafts/:id">(res);
        // THE AUTOSAVE'S OWN OBSERVATION. This answer names the version the row is now at, and a
        // send whose own PUT fails carries it rather than nothing — the whole of the fallback.
        await requireDraftQuoteEcho(m.html, dto.html, m.draftId);
        requireDraftSourceEcho(m.forwardSources, dto.forwardSources, m.draftId);
        this.noteDraftRevision(m.draftId, dto.contentRevision);
        this.noteOwnStep(m.draftId, stated, dto.contentRevision);
        return {
          changes: seq === null || !dto.id ? [] : [{
            type: "draft", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "",
            entity: dto as unknown as Record<string, unknown>,
          }],
          seq,
          entityId: dto.id ?? m.draftId,
          ...(typeof dto.contentRevision === "string" && dto.contentRevision !== "" ? { revision: dto.contentRevision } : {}),
        };
      }

      /**
       * A delayed Discard must use the conditional route on every attempt. Older servers can
       * ignore a query on the original DELETE and remove a newer draft. The conditional route
       * answers 204 if the draft is already gone, so a missing route is a terminal refusal.
       */
      case "draft_discard": {
        const query = new URLSearchParams();
        if (m.ifContentRevision !== undefined) query.set("ifContentRevision", m.ifContentRevision);
        if (m.ifUpdatedAt !== undefined) query.set("ifUpdatedAt", m.ifUpdatedAt);
        if (m.undoFileIds !== undefined) {
          /**
           * Undo's files are guarded by a digest of what the press saw. The server stands the
           * digest beside the revision and refuses it without one, and a discard that cannot
           * state the guard would end the files at once — so a missing revision or a runtime
           * without a digest is a refusal, never a quieter delete.
           */
          const digest = m.ifContentRevision === undefined ? null
            : await sha256Hex(new TextEncoder().encode(JSON.stringify([...new Set(m.undoFileIds)].sort())));
          if (digest === null) {
            throw new MutationRejectedError(
              "ohmail cannot state which files this discard would end, and will not discard the letter without them.",
              { code: "undo_guard_unstated", status: null, retryable: false },
            );
          }
          query.set("undoFiles", digest);
        }
        const conditional = query.size > 0;
        const request = { params: { id: m.draftId }, idempotencyKey: opts.idempotencyKey, ...sig };
        const res = conditional
          ? await this.call("DELETE /drafts/:id/conditional", { ...request, query })
          : await this.call("DELETE /drafts/:id", request);
        if (conditional && (res.status === 404 || res.status === 405 || res.status === 501)) {
          throw new MutationRejectedError("This server cannot safely discard this draft yet", {
            status: res.status, code: "discard_unsupported", retryable: false,
          });
        }
        if (await this.absentTarget(res, m.kind)) return { changes: [], seq: null };
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        /**
         * THE TOMBSTONE IS ECHOED, and `rule_delete` next door deliberately does not do this — so the difference is
         * worth the paragraph. An empty `changes` sends the engine to the authoritative drain, which is correct
         * whenever the drain can express what happened. A BOOTSTRAP cannot: `GET /sync/snapshot` emits every live row
         * as `op: "create"` and has no way to say "and this one is gone", and it fixes the delta cursor at the
         * CURRENT high water — so a delete that happened before the snapshot is skipped by the delta that follows it.
         * Any drain that bootstraps therefore loses the tombstone, the optimistic overlay is dropped when this
         * resolves, and the draft the reader just discarded comes back on screen and stays. Echoing it makes the
         * removal a read-your-writes fact that does not depend on which path the next drain takes.
         */

        /**
         * Measured, not reasoned: the mirror really did keep the row (`mail-send.test.ts`, "draft_discard removes the
         * row"), and the delete really was in `change_log` the whole time.
         */
        return {
          changes: seq === null ? [] : [{
            type: "draft", op: "delete", id: m.draftId, seq, updatedAt: "", entity: null,
          }],
          seq,
        };
      }

      /**
       * CANCEL A SEND-LATER APPOINTMENT — `DELETE /drafts/:id/schedule` (mail 0077).
       *
       * The interesting answer is the 409: the scheduled-send pass claimed the row first and
       * the mail is leaving. That is surfaced as a non-retryable rejection — the overlay rolls
       * back, so the row never falsely reads "cancelled", and the caller's toast says what
       * actually happened. A repeat cancel is the server's idempotent 200 (the asked-for
       * state), and the echo goes to the drain like the draft verbs above it.
       */
      /**
       * ANSWER FOR AN UNCONFIRMED SEND — `POST /drafts/:id/resolve`. The echo is turned into a `draft` update rather
       * than left to the drain, on {@link draft_schedule_cancel}'s terms: the row's whole visible identity changes
       * (it either leaves the Drafts list as `sent` or becomes an ordinary draft), and a reader who has just pressed
       * "It didn't arrive" must find Discard working immediately rather than on whatever the next drain happens to
       * be. A REPEAT IS NOT AN ERROR HERE and the request is not marked idempotent, because the server's transition
       * is a compare-and-swap on `unverified`: the second call finds nothing to move and answers 200 with the row as
       * it stands. So a double-tap converges without a stored response, exactly as the schedule verbs do.
       */
      case "draft_resolve": {
        const res = await this.call("POST /drafts/:id/resolve", {
          params: { id: m.draftId },
          body: { outcome: m.outcome, ...(m.ifUpdatedAt === undefined ? {} : { ifUpdatedAt: m.ifUpdatedAt }) },
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"POST /drafts/:id/resolve">(res);
        return {
          changes: seq === null || !dto.id ? [] : [{
            type: "draft", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "",
            entity: dto as unknown as Record<string, unknown>,
          }],
          seq,
        };
      }

      case "draft_schedule_cancel": {
        const res = await this.call("DELETE /drafts/:id/schedule", {
          params: { id: m.draftId },
          ...(m.ifScheduleRevision === undefined ? {} : { ifMatch: m.ifScheduleRevision }),
          idempotencyKey: opts.idempotencyKey, ...sig,
        });
        if (!res.ok) throw await this.rejectionOf(res);
        const seq = this.noteSeq(res);
        const dto = await this.readAnswer<"DELETE /drafts/:id/schedule">(res);
        return {
          changes: seq === null || !dto.id ? [] : [{
            type: "draft", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "",
            entity: dto as unknown as Record<string, unknown>,
          }],
          seq,
        };
      }

      // Draft-accept is a pure client-side editor action — it moves an AI draft into the
      // editor and touches no server state. No wire mapping, by design.
      case "draft_accept":
        throw new UnsupportedMutationError(m.kind);
    }
  }

  /**
   * Sending is two requests: `POST /drafts` then `POST /drafts/:id/send`. There is no compose-and-send endpoint, and
   * composing from the two that exist is safe because ALL the danger lives in the second — the send route is
   * deliberately not `idempotent`-marked (`SendService` owns the reservation and reads `Idempotency-Key` directly),
   * so the forwarded key is what makes a retry replay instead of re-deliver. The body is exactly what the user typed:
   * no quoted original — quoting would put the PARENT's body into outgoing mail, and a sensitive message's
   * client-side quote block is exactly the seam an OTP leaves through; the editor still SHOWS the conversation, which
   * is the author's context, not the payload.
   */

  /**
   * `inReplyToMessageId` is the only fork between a reply and a compose (`null` is what makes a compose a new
   * conversation — the server mints threading headers only inside `if (d.inReplyToMessageId)`). `rejectionOf` is not
   * used here and must not be: this route answers `{status, message}` at both 200 and 409, and the generic reader
   * would treat the 200 `unverified` answer as a success. A 200 from this endpoint is INSPECTED, never trusted.
   */
  private async mailSend(
    m: Extract<EngineMutation, { kind: "mail_send" }>,
    idempotencyKey: string,
    createAttemptedBefore = false,
    createdRow?: CreatedDraftRow,
    onDraftRow?: (row: CreatedDraftRow) => Promise<void>,
    onScheduleAsk?: () => Promise<void>,
    schedulePress?: { id: string; replay: boolean; asked: boolean },
    exactDraftRevision = false,
  ): Promise<MutationOutcome> {
    // Ask before another save, a changed file policy or a second upload.
    const scheduledRow = createdRow?.id ?? this.draftForKey.get(idempotencyKey) ?? m.draftId;
    let legacySchedule = schedulePress === undefined;
    if (m.sendAt && schedulePress?.replay && scheduledRow) {
      const at = m.sendAt;
      const recorded = await this.withDeadline(BODY_FETCH_TIMEOUT_MS, async (signal) => {
        const res = await this.call("GET /drafts/:id/send-attempt", {
          params: { id: scheduledRow }, idempotencyKey: schedulePress.id, query: new URLSearchParams({ scheduleAt: at }), signal,
        });
        if (res.status === 404) return undefined;
        if (!res.ok) throw await this.rejectionOf(res, "read");
        const answer = await this.readUntrusted<"GET /drafts/:id/send-attempt">(res).catch(() => null);
        if (answer && typeof answer === "object") {
          if (!("scheduled" in answer) && typeof answer.found === "boolean") return undefined;
          if ("scheduled" in answer && answer.found === false && typeof answer.scheduled === "boolean") return answer.scheduled;
        }
        throw new MutationRejectedError("Could not check the appointment.", { code: "network", retryable: true });
      });
      if (recorded) {
        /* The receipt says this press was taken once. Whether its appointment still stands is the draft's to say:
           cancelled, moved or deleted elsewhere since, nobody is told that it is planned. */
        const now = await this.draftStands(scheduledRow);
        if (now === undefined) {
          throw new MutationRejectedError("Could not check the appointment.", { code: "network", retryable: true });
        }
        const elsewhere = now === null || now.status === "draft" || now.status === "sent"
          || (now.status === "scheduled" && now.sendAt !== undefined && Date.parse(now.sendAt) !== Date.parse(at));
        this.forgetSendKey(idempotencyKey);
        return { changes: [], seq: null, entityId: scheduledRow, ...(elsewhere ? { planEnded: true as const } : {}) };
      }
      legacySchedule = recorded === undefined;
      /* A REQUEST THAT MAY HAVE LEFT is not answered by a server that cannot tell: the row is read
         once — the appointment stands as this press asked, or it does not (another time, or no
         appointment), or it could not be read — and only what stands settles this press. */
      if (legacySchedule && schedulePress.asked) {
        const standing = await this.appointmentAsPressed(scheduledRow, m);
        if (standing === "stands") {
          this.forgetSendKey(idempotencyKey);
          return { changes: [], seq: null, entityId: scheduledRow };
        }
        if (standing === "unreadable") {
          throw new MutationRejectedError("Could not check the appointment.", { code: "network", retryable: true });
        }
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "We couldn't confirm that this was scheduled. Look under Scheduled, and set the time again if it isn't there.",
          { code: "schedule_unconfirmed", retryable: false, entityId: scheduledRow },
        );
      }
      /* A LETTER WHOSE DRAFT WAS SAVED BEFORE THE LINE WENT is scheduled only over that very save. Changed,
         planned or planned and cancelled elsewhere since, the newer act stands; deleted, there is none. */
      if (createdRow) {
        const now = await this.draftStands(createdRow.id);
        if (now === undefined) {
          throw new MutationRejectedError("Could not read the draft before scheduling it.", { code: "network", retryable: true });
        }
        const moved = (was: string | null | undefined, is: string | null) => Boolean(was && is && was !== is);
        const went = this.wentElsewhere(m, createdRow, now);
        if (went) {
          this.forgetSendKey(idempotencyKey);
          return went;
        }
        if (now === null || now.status !== "draft" || moved(createdRow.revision, now.revision) || moved(createdRow.at, now.at)) {
          this.forgetSendKey(idempotencyKey);
          throw now === null
            ? new MutationRejectedError("draft not found", { status: 404, code: "not_found", retryable: false, entityId: createdRow.id })
            : new MutationRejectedError("The draft was changed elsewhere before it could be scheduled.", {
              status: 409, code: now.status === "sent" ? "draft_sent" : "draft_changed", retryable: false, entityId: createdRow.id,
            });
        }
      }
    }
    /**
     * THE MESSAGE MAY ALREADY BE A ROW: A compose autosaves through `draft_save`, so by the time Send is pressed the
     * account usually already holds this message. `m.draftId` names it, and then this method PUTs the final text and
     * sends THAT row — one draft from the first keystroke to delivery, instead of an abandoned twin left behind by
     * every send. The PUT is not optional and the reason is the debounce: autosave settles two seconds after the last
     * keystroke, so the last thing typed may not have reached the row. Sending without writing the mutation's own
     * fields first would deliver a message that is not the one on screen — the kind of defect nobody finds twice,
     * because they stop trusting the product. A FAILED PUT DOES NOT STOP A FIRST SEND; on a resume
     * whose words changed, a save that never answered does (see below).
     */

    /**
     * The row is already there and its stored text is at most a couple of seconds stale; refusing to send somebody's
     * message because a settings- shaped write blipped would be the worse failure, and the send route reads the row
     * it finds. The staleness is bounded by the debounce and by the fact that the composer wrote on every pause; a
     * network that cannot take a PUT is unlikely to take the send either, and that failure IS reported.
     */
    /* A FORWARD THAT NAMES ITS PARTS GOES ONLY TO A SERVER THAT SAYS IT HONOURS THEM — asked on every
       attempt, outbox replays included, before anything is written. No answer stays queued. */
    if (this.forwardPartsCheck && m.forwardOf && m.forwardParts !== undefined) {
      const said = await this.askForwardParts();
      if (said === null) {
        throw new MutationRejectedError("ohmail could not ask your server whether it sends only the files you kept", {
          code: "network", retryable: true,
        });
      }
      if (said === false) {
        // An earlier attempt under this key wrote its row and may have reached the send: only the
        // server's same-key answer may say "not sent".
        const earlier = createdRow?.id ?? this.draftForKey.get(idempotencyKey) ?? null;
        if (earlier !== null) {
          throw new MutationRejectedError(
            "We couldn't confirm this send. It's held under the same send — check your Sent folder to see whether it arrived.",
            { code: "send_unverified", retryable: false, entityId: earlier },
          );
        }
        throw new MutationRejectedError(
          "Your server sends every file of a forward and can't leave out the ones you removed.",
          { code: "forward_parts_unsupported", retryable: false },
        );
      }
    }
    /* A PRESS THAT NAMES THE DRAFT'S FILES ON THE SERVER GOES ONLY TO A SERVER THAT KEEPS THEM —
       asked on every attempt, outbox replays included, before anything is written. No answer stays
       queued; a server that no longer keeps them is told, and the press ends. */
    if (m.draftFiles !== undefined) {
      // The files belong to one draft. A press that names another row, or none, writes nothing.
      const rows = new Set([m.draftId, createdRow?.id, this.draftForKey.get(idempotencyKey)].filter((id) => id !== undefined));
      if (rows.size !== 1) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError("This message was not sent: its files belong to another draft. Open it from Drafts and send it again.", {
          code: "draft_files_unbound", retryable: false,
        });
      }
      const keeps = await this.draftFiles.kept();
      if (keeps === null) {
        throw new MutationRejectedError("ohmail could not ask your server whether it still keeps this message's files", {
          code: "network", retryable: true,
        });
      }
      // A repeat of a press that may have gone is answered from its reservation, whatever the server keeps by now.
      const went = keeps === false ? await this.sendAttempt([...rows][0]!, idempotencyKey) : "no";
      if (went === "unreadable") {
        throw new MutationRejectedError("ohmail could not ask your server whether this message was sent", { code: "network", retryable: true });
      }
      if (keeps === false && went === "no") {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "Your server no longer keeps the files of drafts, so this message was not sent. Attach them again.",
          { code: "draft_files_unavailable", retryable: false },
        );
      }
    }
    /* SEND LATER WITH FILES GOES ONLY TO A DOOR THAT SAYS IT KEEPS THEM, inside the horizon it names —
       asked on every attempt, outbox replays included, before anything is written. A server that
       predates its horizon mounts the files route and keeps the bytes unsealed, so a door that did
       not announce is never sent them (mail 0180). No answer waits in the queue. */
    const filesLater = Boolean(m.sendAt) && m.again !== true && !m.forwardOf
      && ((m.attachments?.length ?? 0) > 0 || (m.draftFiles?.length ?? 0) > 0);
    if (filesLater && this.scheduleFilesCheck) {
      const said = await this.askScheduleFiles();
      if (said === null) {
        throw new MutationRejectedError("ohmail could not ask your server whether it keeps files for a later send", {
          code: "network", retryable: true,
        });
      }
      if (!said.kept) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(SCHEDULE_FILES_NOT_KEPT_SENTENCE, { code: "schedule_files_unsupported", retryable: false });
      }
      if (said.days !== null && Date.parse(m.sendAt!) - Date.now() > said.days * DAY_MS) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(scheduleFilesTooFarSentence(said.days), {
          code: "schedule_files_too_far", retryable: false, details: { days: said.days },
        });
      }
    }
    /* An earlier attempt under this key, read before this attempt seeds anything. */
    const replayed = createAttemptedBefore || createdRow !== undefined || this.draftForKey.has(idempotencyKey);
    /* THE ROW THIS KEY ALREADY MADE, handed back after a reload: this adapter's memory of it is
       seeded as the adapter that made it would hold it — the row, the revision it was written at,
       and which words it holds. */
    if (createdRow && !this.draftForKey.has(idempotencyKey)) {
      this.draftForKey.set(idempotencyKey, createdRow.id);
      if (createdRow.revision) {
        this.revisionForKey.set(idempotencyKey, createdRow.revision);
        this.noteDraftRevision(createdRow.id, createdRow.revision);
      }
      if (createdRow.fingerprint) this.fingerprintForKey.set(idempotencyKey, createdRow.fingerprint);
    }
    /* A REPLAY OF SEND LATER WITH FILES READS THE ROW FIRST: the earlier attempt may have scheduled
       it, a scheduled row refuses the save, and staged uploads cannot be put to the same place again.
       Only the press the key's row was written with is confirmed so; other or unknown words are not. */
    if (filesLater && legacySchedule && replayed && this.scheduleFilesCheck) {
      const row = this.draftForKey.get(idempotencyKey) ?? m.draftId;
      if (row && this.fingerprintForKey.get(idempotencyKey) === sendFingerprint(m) && await this.scheduledAsPressed(row, m)) {
        this.forgetSendKey(idempotencyKey);
        return { changes: [], seq: null, entityId: row };
      }
    }
    /**
     * A RESUMED KEY WHOSE WORDS CHANGED WRITES THEM FIRST. Equal words replay the row as it stands;
     * different or unknown ones are PUT, and the answer decides what this press may say: a row still
     * `draft` took them, a row a reservation holds (409, or an older server's echo naming another
     * status) keeps the earlier words, which went or are going under this key.
     */
    /* SEND AGAIN names its held row and changes nothing on it: no save, no create, no staging. */
    const again = m.again === true;
    if (again && (!m.draftId || m.sendAt || m.forwardOf || m.forwardParts !== undefined)) {
      this.forgetSendKey(idempotencyKey);
      throw new MutationRejectedError("This message can't be sent again from here.", { code: "send_again_invalid", retryable: false });
    }
    const confirmDraftContent = async (echo: { html?: unknown; forwardSources?: unknown } | null, row: string): Promise<void> => {
      try {
        await requireDraftQuoteEcho(m.html, echo?.html, row);
        requireDraftSourceEcho(m.forwardSources, echo?.forwardSources, row);
      } catch (error) {
        this.forgetSendKey(idempotencyKey);
        throw error;
      }
    };
    const pressed = sendFingerprint(m);
    const resumed = this.draftForKey.has(idempotencyKey);
    const rewrite = resumed && this.fingerprintForKey.get(idempotencyKey) !== pressed;
    let earlierWordsKept = false;
    /** When this press's own save left the draft: a repeated plan stands only over that. */
    let leftAt = createdRow?.at ?? null;
    let draftId = again ? m.draftId : this.draftForKey.get(idempotencyKey) ?? m.draftId;
    if (!again && draftId && (!resumed || rewrite)) {
      this.draftForKey.set(idempotencyKey, draftId);
      const wantsBcc = (m.bcc?.length ?? 0) > 0;
      // `draftId` is a `let` and a closure does not keep its narrowing; the row is fixed here.
      const row = draftId;
      type PutEcho = Pick<
        Untrusted<AnswerOf<"PUT /drafts/:id">>, "bcc" | "mailboxId" | "contentRevision" | "status" | "html" | "forwardSources" | "updatedAt" | "savedAt"
      >;
      /**
       * How the last save ended: `answered` with an echo, `frozen` (a send holds the row), `own` (the
       * edit itself was refused — {@link EDIT_OWN_REFUSALS}), or `unanswered`: no reply, an
       * unreadable one, or any other refusal (a 503, a 429, a 404), which says nothing about the row.
       */
      let ended = "answered" as "answered" | "frozen" | "own" | "unanswered";
      let refusal: MutationRejectedError | null = null;
      /** The revision this client last saw for the row, read BEFORE the save moves it. */
      const recordedRevision = this.revisionForKey.get(idempotencyKey) ?? this.revisionForDraft.get(row) ?? null;
      /** The version the press's words are based on, past this client's own later saves. */
      let stated: string | undefined;
      /** The save, expressed ONCE — the retry below is this same request, never a second copy. */
      const writeTheRow = async (): Promise<PutEcho | null> => {
        ended = "unanswered";
        refusal = null;
        stated = exactDraftRevision ? m.ifContentRevision : this.ownVersion(row, m.ifContentRevision);
        try {
          const put = await this.call("PUT /drafts/:id", {
            params: { id: row },
            body: {
              subject: m.subject ?? "",
              ...bodyOnWire(m),
              to: m.to ?? [],
              cc: m.cc ?? [],
              bcc: m.bcc ?? [],
              // THE SENDING IDENTITY, AT PRESS TIME. The row was born at the FIRST autosave,
              // under whatever the From picker held then; `m.mailboxId` is what the From line
              // resolved when Send was pressed. Carrying it re-homes the row while it is still
              // `draft`, so the send that follows dials the identity on screen rather than the
              // frozen one — the wrong-From incident this line exists to close.
              ...(m.mailboxId ? { mailboxId: m.mailboxId } : {}),
              // The original a forward sends, and the files it keeps, onto the row it sends.
              ...(m.forwardOf ? { forwardOfMessageId: m.forwardOf } : {}),
              ...(m.forwardOf && m.forwardParts ? { forwardParts: m.forwardParts } : {}),
              ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
              ...plannedNames(m),
              ...(stated ? { ifContentRevision: stated } : {}),
            },
            // A plan whose answer is lost asks again, and must hear when its own save left the draft.
            ...(m.sendAt && stated ? { idempotencyKey } : {}),
            echoLater: this.sendEchoLater,
          });
          if (put.ok) {
            const echo: PutEcho | null = await this.readUntrusted<"PUT /drafts/:id">(put).catch(() => null);
            if (echo !== null && typeof echo === "object") {
              ended = "answered";
              this.noteOwnStep(row, stated, echo.contentRevision);
              return echo;
            }
            return null;
          }
          refusal = await this.rejectionOf(put);
          if (put.status === 409 && (refusal.code === "draft_sent" || refusal.code === "send_recorded")) ended = "frozen";
          // The row moved off the version these words were written on: the edit itself is refused.
          else if (put.status === 409 && refusal.code === "draft_changed") ended = "own";
          else if (EDIT_OWN_REFUSALS.has(`${put.status} ${refusal.code ?? ""}`)) ended = "own";
        } catch { /* see above — the row stands, and the send is what matters */ }
        return null;
      };
      let echoed = await writeTheRow();
      /**
       * A SAVE THE SERVER PUT OFF (a 503 or a 429 that names its wait: its database was busy) SAYS
       * NOTHING OF THE ROW, THE BCC OR THE FROM EITHER, and the guards below would word it as theirs
       * and end the press. It waits as the answer says and saves once more; they read that answer.
       * An update answer names a wait too and keeps its own road, just below.
       */
      const putOff = refusal as MutationRejectedError | null;
      if (ended === "unanswered" && putOff !== null && (putOff.status === 503 || putOff.status === 429)
          && putOff.retryAfterMs !== null && !UPDATE_ANSWER_CODES.has(putOff.code as UpdateAnswerCode)) {
        await this.saveWaitFor(Math.min(putOff.retryAfterMs, SAVE_PUT_OFF_WAIT_MAX_MS));
        echoed = await writeTheRow();
      }
      /**
       * A SAVE THAT MET AN UPDATE ANSWER (this app is too old for the server, or the server is being
       * updated) SAYS NOTHING OF THE ROW, THE BCC OR THE FROM. The guards below would word it as
       * theirs and end the press; it waits under its key instead and saves first again, which is
       * the resumed road just below. The key was never shown to `/send`.
       */
      const met = refusal as MutationRejectedError | null;
      if (ended === "unanswered" && met !== null && UPDATE_ANSWER_CODES.has(met.code as UpdateAnswerCode)) {
        throw new MutationRejectedError(met.message, {
          code: met.code, status: met.status, retryable: true, retryAfterMs: met.retryAfterMs,
        });
      }
      /**
       * A RESUME'S SAVE THAT WAS NOT ANSWERED SENDS NOTHING, AND KEEPS ITS KEY. The row holds the
       * earlier words or the newer ones and this press cannot tell which: sending would deliver the
       * earlier ones under "sent", and forgetting the key would let the next press deliver a second
       * message. It re-queues under the same key. A refusal of the edit itself stays a refusal, under
       * the same key too, naming the row so the next press is about that row.
       */
      if (rewrite && ended === "unanswered") {
        const r = refusal as MutationRejectedError | null;
        // A letter for later whose draft was deleted, planned or is being sent elsewhere: no repeat gets it back.
        if (m.sendAt && r !== null
            && (r.message === "draft not found" || (r.status === 409 && r.code === "conflict"))) throw r;
        throw new MutationRejectedError(
          "The changed message could not be saved before sending. ohmail will try again under the same send.",
          { code: r?.code ?? "network", status: r?.status ?? null, retryable: true, retryAfterMs: r?.retryAfterMs ?? null },
        );
      }
      /**
       * THE EDIT'S OWN REFUSAL ON A RESUMED KEY IS TRUE ONLY OF A ROW STILL A DRAFT. The server
       * validates the patch before it reads the row, so a sent row answers it too: read the row
       * first. Past `draft`, a send holds it and its words went or are going — the press goes on
       * under the key as a frozen save does. A draft: nothing went, and the refusal is said. No
       * answer: retried under the key.
       */
      if (rewrite && ended === "own") {
        const r = refusal as unknown as MutationRejectedError;
        const state = await this.draftStatusOf(row);
        if (state === null) {
          throw new MutationRejectedError(
            "The changed message could not be saved before sending. ohmail will try again under the same send.",
            { code: "network", retryable: true },
          );
        }
        if (state === "draft") {
          throw new MutationRejectedError(r.message, {
            code: r.code, status: r.status, retryable: false, entityId: row,
            ...(r.details !== undefined ? { details: r.details } : {}),
          });
        }
        ended = "frozen";
      }
      /* A FIRST PRESS WHOSE WORDS THE SERVER REFUSED sends nothing: the row holds older words, and
         no retry can help until the words change. The key was never presented to /send. */
      if (!resumed && ended === "own") {
        const r = refusal as unknown as MutationRejectedError;
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(r.message, {
          code: r.code, status: r.status, retryable: false, entityId: row,
          ...(r.details !== undefined ? { details: r.details } : {}),
        });
      }
      /**
       * THE SAVE FAILED AND THIS CLIENT HAS NEVER SEEN A VERSION OF THIS ROW — one more try.
       *
       * With a remembered revision the press can vouch for what it last saw and the failure costs
       * nothing but a stale row; with none it can vouch for nothing at all, and that is the press
       * that used to go out unstated. So the one case that cannot be answered any other way buys
       * one repeat of the same request. A PUT is idempotent, so the repeat is free of consequence.
       */
      if (echoed === null && ended !== "frozen" && !this.revisionForDraft.has(row)) echoed = await writeTheRow();
      /**
       * NO ANSWER AT ALL IS NOT A SERVER THAT DID NOT CONFIRM. The line went, or the server failed, under
       * the save: nothing was said of the From or the Bcc, and the row may still hold earlier words. The
       * guards below would end the press as a refusal of the address. It waits under its key like every
       * send that meets no connection, and saves first again, which is the resumed road above.
       */
      const unheard = refusal as MutationRejectedError | null;
      if (echoed === null && ended === "unanswered" && (m.mailboxId || wantsBcc) && (unheard === null || unheard.retryable)) {
        throw new MutationRejectedError(
          "The message could not be saved before sending. ohmail will try again under the same send.",
          { code: unheard?.code ?? "network", status: unheard?.status ?? null, retryable: true, retryAfterMs: unheard?.retryAfterMs ?? null },
        );
      }
      /* A SEND ALREADY HOLDS THE ROW: its words are the ones that went or are going, so the press
         goes on under the same key for the reservation to answer, and says the earlier words went.
         The guards below are about THIS press's Bcc and identity, which are not the ones in play. */
      const frozen = ended === "frozen";
      /* A 200 over a row past `draft` comes from a server without the sent-row belt. It kept the
         earlier words in the delivery only if it took DIFFERENT ones now: known by the fingerprint,
         or with none known, by the revision moving. An unchanged restatement earns nothing. */
      const pastDraft = echoed !== null && typeof echoed.status === "string" && echoed.status !== "draft";
      const known = this.fingerprintForKey.get(idempotencyKey);
      const rewritten = known !== undefined
        ? known !== pressed
        : recordedRevision !== null && typeof echoed?.contentRevision === "string" && echoed.contentRevision !== recordedRevision;
      if (frozen || (pastDraft && rewritten)) earlierWordsKept = true;
      if (!frozen) {
        await confirmDraftContent(echoed, row);

        // ── THE VERSION-SKEW GUARD, ON THIS PATH TOO ────────────────────────────────────────
        //
        // The create path below refuses to send when blind recipients were asked for and the
        // server did not echo them, because an API that predates the field stores the draft
        // WITHOUT them and the mail leaves addressed to To/Cc only — a wrong delivery the sender
        // cannot see. Reusing an existing row skips that POST, so the same check runs here, and it
        // is the one thing on this path that is NOT swallowed: an unverified Bcc is exactly the
        // failure the guard exists for, and "the PUT did not answer" is not proof that it was
        // stored. A send with no Bcc is unaffected and still tolerates a blipped PUT.
        if (wantsBcc && !Array.isArray(echoed?.bcc)) {
          this.forgetSendKey(idempotencyKey);
          throw new MutationRejectedError(
            "This message was not sent: the server did not confirm the Bcc recipients. Reload to update, then try again.",
            { code: "bcc_unsupported", retryable: false },
          );
        }

        // ── AND THE SAME GUARD FOR THE SENDING IDENTITY ─────────────────────────────────────
        //
        // The send that follows dials the ROW's mailbox, so the PUT above is what makes the
        // picked From real — and a server that predates the movable column reads named fields
        // and ignores the rest: the PUT "succeeds" and the echo carries the row's OLD mailbox.
        // Going on to `/send` would deliver under an identity the sender explicitly moved off,
        // which is a wrong-From delivery the recipient sees and the sender cannot. So the echo
        // must name the picked mailbox, and anything else — the old id, or no echo because the
        // PUT blipped — refuses the send. Text tolerates a blipped PUT because a stale row is
        // at most one debounce old; the row's IDENTITY may be days old, so it does not.
        if (m.mailboxId && echoed?.mailboxId !== m.mailboxId) {
          this.forgetSendKey(idempotencyKey);
          throw new MutationRejectedError(
            "This message was not sent: the server did not confirm the sending address. Try again, or reload to update.",
            { code: "from_mailbox_unconfirmed", retryable: false },
          );
        }

        // THE VERSION THIS PRESS IS VOUCHING FOR. The PUT above wrote the message on screen and the
        // answer says which version the row is now at; the send below carries it, so a second window
        // whose autosave lands in between is refused instead of delivered. A server that predates the
        // field echoes none and the send goes as it always did.
        if (typeof echoed?.contentRevision === "string" && echoed.contentRevision.length > 0) {
          this.revisionForKey.set(idempotencyKey, echoed.contentRevision);
          this.noteDraftRevision(row, echoed.contentRevision);
        } else if (echoed === null) {
          /**
           * NOTHING SAVED, SO NOTHING FRESH TO VOUCH WITH — and a press that vouches for nothing is
           * admitted as unstated by the send route, which is how the other window's words used to
           * leave under it. The last version this client was SHOWN stands in instead: a row this
           * screen wrote and saw, so a row that has since moved is refused. A fresh read would
           * vouch for text nobody here has looked at. With not even that the send is refused; the
           * guards above already cover a Bcc or a picked From, and this is the ordinary reply.
           */
          const observed = this.revisionForDraft.get(row);
          if (observed) this.revisionForKey.set(idempotencyKey, observed);
          else {
            this.forgetSendKey(idempotencyKey);
            throw new MutationRejectedError(
              "This message was not sent: it could not be saved first, so ohmail cannot tell whether "
                + "the draft is still the one on this screen. Try again.",
              { code: "draft_unsaved", retryable: false },
            );
          }
        }
        // THE ROW IS REPORTED ON THIS ROAD TOO, so a reload replays it knowing which words it holds;
        // a save that did not land records none, and the next resume asks again.
        const wrote = echoed !== null && !earlierWordsKept;
        leftAt = typeof echoed?.savedAt === "string" ? echoed.savedAt
          : typeof echoed?.updatedAt === "string" ? echoed.updatedAt : null;
        if (wrote) this.fingerprintForKey.set(idempotencyKey, pressed);
        if (onDraftRow) {
          await onDraftRow({
            id: row, revision: this.revisionForKey.get(idempotencyKey) ?? null,
            fingerprint: this.fingerprintForKey.get(idempotencyKey) ?? null,
            at: leftAt,
          }).catch(() => undefined);
        }
      }
    }
    if (!draftId && (createAttemptedBefore || this.createAttempted.has(idempotencyKey))) {
      /**
       * A CREATE UNDER THIS KEY ALREADY WENT OUT AND ITS ANSWER WAS UNREADABLE.
       *
       * Sending it again would create a second draft, because the route does not honour the key.
       * The honest answer is that this device cannot tell what happened — the same shape as an
       * unverified send, and for the same reason: the only safe repeat is one the server would
       * recognise, and there is none.
       */
      throw new MutationRejectedError(
        "ohmail could not tell whether this draft was created, and will not create a second one. "
          + "Reload to see what the server has.",
        { code: "draft_unverified", status: null, retryable: false },
      );
    }
    if (!draftId) {
      const created = await this.call("POST /drafts", {
        body: {
          // As in `draft_save`: an act without a mailbox is the server's to refuse.
          mailboxId: m.mailboxId as string,
          threadId: m.threadId ?? null,
          inReplyToMessageId: m.inReplyTo,
          // The row a forward makes names its original, so a reopened copy still forwards it.
          ...(m.forwardOf ? { forwardOfMessageId: m.forwardOf } : {}),
          ...(m.forwardOf && m.forwardParts ? { forwardParts: m.forwardParts } : {}),
          ...(m.forwardSources !== undefined ? { forwardSources: m.forwardSources } : {}),
          ...plannedNames(m),
          subject: m.subject ?? "",
          // The body fields follow `bodyOnWire`. `DraftsService` derives the text/plain alternative
          // from the sanitized html itself and refuses a request that carries a `body`
          // beside it — a client that sent both would be asserting what plaintext readers
          // see, which is precisely the assertion the server takes back so the two parts of
          // the multipart cannot disagree. `m.body` is still the local plain rendering; it
          // stays out of the request when there is markup to derive a better one from.
          ...bodyOnWire(m),
          to: m.to ?? [],
          cc: m.cc ?? [],
          bcc: m.bcc ?? [],
        },
        // Harmless today (the route is unmarked, so the middleware returns early) and
        // forward-protective: the day `POST /drafts` is marked `idempotent`, replay
        // protection turns on with no client change. The request hash covers method+path+
        // body, and the envelope was frozen by `Engine.enrich` before it was queued, so a
        // retry hashes identically and replays rather than 409ing on a hash mismatch.
        idempotencyKey,
        echoLater: this.sendEchoLater,
      });
      if (!created.ok) throw await this.rejectionOf(created);
      this.noteSeq(created);
      const draft = await readJsonOrAmbiguous<Partial<AnswerOf<"POST /drafts">>>(created, "draft create");
      if (!draft.id) {
        /**
         * AN UNREADABLE CREATE IS AMBIGUOUS, AND THE CREATE IS NOT IDEMPOTENT: The old sentence here said ohmail
         * would "ask again under the same key". It does not, because `POST /drafts` IGNORES the idempotency key — as
         * the comment on the request itself records. So the retry issued a second create and the server, which had
         * already committed the first one, wrote another: a duplicate draft on every autosave, and on a send an
         * orphaned first draft with the message going out under the second. The key is remembered as having attempted
         * a create, so the next attempt under it does not POST again. The refusal is still retryable — a person may
         * press Try again — but it comes back through the branch below, which refuses rather than repeating the
         * create.
         */

        /**
         * Reporting failure instead would be worse: it says no draft was made about one that may have been written.
         */
        this.createAttempted.add(idempotencyKey);
        throw new MutationRejectedError(
          "We could not read the server's answer to this draft, so ohmail cannot tell whether it "
            + "was created. It will not create a second one.",
          {
            code: "unreadable_response", status: created.status, retryable: true,
            retryAfterMs: retryAfterMsOf(created),
            // PERSISTED WITH THE INTENT: this set dies with the adapter, the outbox row does not.
            createAttempted: true,
          },
        );
      }
      // VERSION-SKEW GUARD: a dropped Bcc must NEVER become a silent send: `bcc` is the newest field on `POST
      // /drafts`. An API that predates it does not 400 an unknown key — `DraftsService` reads named fields and
      // ignores the rest — it stores the draft WITHOUT the blind recipients and echoes a DTO with no `bcc` array. If
      // this client then went on to `/send`, the mail would leave addressed to To/Cc only and the sender would
      // believe three people were blind-copied who never were. That is a correctness failure the user cannot see, so
      // it is caught HERE, before the irreversible second request: a server that accepted bcc echoes the array
      // (possibly empty); one that did not omits the key entirely. Only fires when bcc was actually asked for — a
      // plain or To/Cc-only send is unaffected and still works against any server.

      // The draft the old API stored is an orphan (the same cost the create-lost path already documents), never a
      // wrong delivery. Non-retryable: retrying the same key against the same old API repeats the same drop.
      if (m.bcc && m.bcc.length > 0 && !Array.isArray(draft.bcc)) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "This message was not sent: the server did not accept the Bcc recipients. Reload to update, then try again.",
          { code: "bcc_unsupported", retryable: false },
        );
      }
      draftId = draft.id;
      await confirmDraftContent(draft, draftId);
      this.draftForKey.set(idempotencyKey, draftId);
      // The row this press made a moment ago — vouched for on the send exactly as an existing
      // row's is, so the field is on every send this client makes rather than on most of them.
      const revision = typeof draft.contentRevision === "string" && draft.contentRevision.length > 0
        ? draft.contentRevision : null;
      if (revision) {
        this.revisionForKey.set(idempotencyKey, revision);
        this.noteDraftRevision(draftId, revision);
      }
      // The row is reported BEFORE the send request, so a reload replays this row, not a new one.
      // A report that fails costs only that; the send still goes.
      this.fingerprintForKey.set(idempotencyKey, pressed);
      leftAt = draft.updatedAt ?? null;
      if (onDraftRow) {
        await onDraftRow({ id: draftId, revision, fingerprint: pressed, at: leftAt }).catch(() => undefined);
      }
    }

    // ── SEND LATER (mail 0077): the press becomes an APPOINTMENT, not a delivery ─────────────
    //
    // The row half above is IDENTICAL on purpose — the same PUT-with-guards or create, so the
    // scheduled message is exactly the message on screen, Bcc and From confirmations included.
    // What differs is the second request: `POST /drafts/:id/schedule` writes `send_at` +
    // `status: 'scheduled'` and dials nothing; the server's scheduled-send pass runs the
    // ordinary gated send when the time comes.
    const vouched = again ? undefined : this.revisionForKey.get(idempotencyKey);
    /* WHAT THE PRESS SAW: the row's version, and the draft's files beside it when the press named
       them. It stands where `vouched` stood. */
    const seen = m.draftFiles === undefined ? vouched : {
      ...(vouched ? { revision: vouched } : {}), files: m.draftFiles,
      ...(m.draftFilesCarried?.length ? { carried: m.draftFilesCarried } : {}),
    };
    if (m.sendAt) {
      // The scheduled pass cannot stream a forward's original, so a forward carries no
      // appointment; a letter's files go with it to a door that keeps them (`scheduleFilesCheck`,
      // asked above), in the transport its send would take. The compose surface says so before the
      // pick; this is the same rule where it cannot be bypassed, refused before the row is marked.
      const withFiles = (m.attachments?.length ?? 0) > 0 || (m.draftFiles?.length ?? 0) > 0;
      if (m.forwardOf) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "Send later isn't available for forwarded messages. Send it now.",
          { code: "schedule_unsupported_content", retryable: false },
        );
      }
      if (withFiles && !this.scheduleFilesCheck) {
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "Send later isn't available for messages with attachments or forwards yet.",
          { code: "schedule_unsupported_content", retryable: false },
        );
      }
      /* THE SEND'S OWN TRANSPORT: staged above the inline ceiling where this client stages, inline
         otherwise — decided by `attachments` alone; the files the server holds ride the door,
         never these fields. */
      let files: { attachments?: typeof m.attachments; stagedAttachmentIds?: string[] } = {};
      const carrying = (m.attachments?.length ?? 0) > 0;
      if (carrying && this.willStage(m)) {
        const staged = await this.stagedIdsFor(m, idempotencyKey).catch((err: unknown) => {
          if (!(err instanceof MutationRejectedError)) throw err;
          throw new MutationRejectedError(err.message, {
            status: err.status, code: err.code, retryable: err.retryable, retryAfterMs: err.retryAfterMs,
            details: err.details, createAttempted: err.createAttempted, entityId: draftId ?? null,
          });
        });
        files = { stagedAttachmentIds: staged ?? [] };
      } else if (carrying) {
        files = { attachments: m.attachments };
      }

      const body = {
        sendAt: m.sendAt, ...(seen ? { ifContentRevision: seen } : {}),
        // The name on screen: the appointment is refused under another, and the letter leaves under this one.
        ...(m.senderName !== undefined ? { ifSenderName: m.senderName } : {}),
        // The reader's clock, for the date of the letter this one quotes, written when it leaves.
        ...(m.forwardClock ? { forwardZone: m.forwardClock.zone, forwardLocale: m.forwardClock.locale } : {}),
        ...(schedulePress ? { schedulePress: schedulePress.id } : {}),
        // Asked again after the line went, it is refused over a draft somebody has touched since.
        ...(leftAt ? { ifUpdatedAt: leftAt } : {}),
      };
      /* THE ASK IS ON DISK BEFORE THE REQUEST: a lost answer replays knowing the request may have
         left, and a server that cannot tell is read instead of asked again. A row the disk refuses
         sends nothing this round. */
      if (onScheduleAsk) await onScheduleAsk();
      const res = withFiles
        ? await this.call("POST /drafts/:id/schedule-with-files", {
          params: { id: draftId },
          body: { ...body, ...files },
          idempotencyKey,
        })
        : await this.call("POST /drafts/:id/schedule", {
          params: { id: draftId },
          body,
          idempotencyKey,
        });
      const seq = this.noteSeq(res);
      if (res.status === 404 && withFiles) {
        // A door that keeps no files answers 404: the draft stands, nothing was scheduled, and
        // nothing leaves without its files.
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(SCHEDULE_FILES_NOT_KEPT_SENTENCE, {
          status: 404, code: "schedule_files_unsupported", retryable: false,
        });
      }
      if (res.status === 404) {
        // VERSION SKEW: a server that predates scheduling answers its ordinary 404 here. The
        // draft row stands (it is in Drafts, nothing lost); what must not happen is a silent
        // fallback to sending NOW — the user picked a time, and mail leaving early is the one
        // surprise this feature exists to rule out.
        this.forgetSendKey(idempotencyKey);
        throw new MutationRejectedError(
          "This message was not scheduled: the server does not support Send later yet. Reload to update.",
          { status: 404, code: "schedule_unsupported", retryable: false },
        );
      }
      if (!res.ok) {
        this.forgetSendKey(idempotencyKey);
        const refusal = await this.rejectionOf(res);
        const went = refusal.code !== "draft_changed" ? null
          : this.wentElsewhere(m, { id: draftId, revision: vouched }, await this.draftStands(draftId));
        if (went) return went;
        /* The row moved off the version this press wrote, or the files it holds are not the ones
           this press saw: the row is named either way, and neither is retried by itself. */
        if (refusal.code === "draft_changed" || refusal.code === "draft_files_changed"
          || refusal.code === "draft_files_unseen" || refusal.code === "sender_name_changed") {
          throw new MutationRejectedError(refusal.message, { ...refusal, entityId: draftId });
        }
        throw refusal;
      }
      this.forgetSendKey(idempotencyKey);
      // THE SCHEDULED ROW RIDES THE ECHO — the route answers the draft DTO with its seq, and
      // handing it back as a change is what keeps the Scheduled group populated across the
      // confirm: the engine drops the optimistic overlay the moment this outcome resolves, and
      // an empty `changes` would leave the group EMPTY until a background drain lands (or does
      // not — a hidden tab aborts it). `draft_save`'s exact pattern, for `draft_discard`'s
      // reason: read-your-writes must not depend on which path the next drain takes.
      //
      // No providerMessageId — nothing left the building, so the engine materialises no Sent
      // overlay (its gate reads exactly that field).
      let dto: { id?: string; updatedAt?: string } = {};
      try {
        dto = await this.readAnswer<"POST /drafts/:id/schedule">(res);
      } catch { /* an empty body degrades to the drain, exactly the pre-echo behaviour */ }
      return {
        changes: seq === null || !dto.id ? [] : [{
          type: "draft", op: "update", id: dto.id, seq, updatedAt: dto.updatedAt ?? "",
          entity: dto as unknown as Record<string, unknown>,
        }],
        seq,
        entityId: draftId,
      };
    }

    // ATTACHMENTS AND `forwardOf` RIDE THE SEND, not the draft. Attachment bytes are base64 on this one request; the
    // server decodes them, caps the total, hands them to the transport, and stores none of them. `forwardOf` is just
    // the original's id — the server reads the original, refuses a no_forward one, builds the quoted MIME and streams
    // its attachments. Omitted when neither is set; a plain send now carries the vouched row version and nothing else.
    // …UNLESS THEY DO NOT FIT, AND THIS CLIENT IS ALLOWED TO STAGE: See {@link HttpAdapter.stagedIdsFor}. The
    // threshold, not "always", is the decision: under the inline ceiling the request is byte-identical to the one
    // this client has always sent, so the overwhelming majority of sends gain no new failure mode, and the staged
    // path exists for exactly the sends that are impossible without it.
    const sendBody: {
      attachments?: typeof m.attachments;
      stagedAttachmentIds?: string[];
      forwardOf?: string;
      forwardConfirmed?: true;
      forwardParts?: string[];
      forwardZone?: string;
      forwardLocale?: string;
      ifContentRevision?: string | DraftPressSeen;
      ifSenderName?: string | null;
      again?: true;
    } = again ? { again: true } : {};
    // WHAT THE PRESS SAW — the row's version (see `revisionForKey`), and the draft's files it named
    // beside it. Absent only where neither is stated; the server reads absence as unstated and
    // sends, which is what keeps this client working against an API that predates the field.
    if (seen) sendBody.ifContentRevision = seen;
    if (m.senderName !== undefined) sendBody.ifSenderName = m.senderName;
    /* THE KEY GOES FIRST ON A STAGED SEND. A reservation under it means this press has already
       been answered once, so nothing is re-uploaded: the request below carries no files and the
       server answers from the reservation it already holds. See {@link keyWasPresented} for why
       every uncertain answer stages instead. */
    const alreadyPresented = !again && this.willStage(m) && await this.keyWasPresented(draftId, idempotencyKey);
    const staged = alreadyPresented || again ? null : await this.stagedIdsFor(m, idempotencyKey).catch((err: unknown) => {
      /* A STAGING REFUSAL NAMES THE ROW, as the send's own refusals do: a waiting send stays bound to
         it across a reload, and a terminal one hands it back to the composer instead of a second draft. */
      if (!(err instanceof MutationRejectedError)) throw err;
      throw new MutationRejectedError(err.message, {
        status: err.status, code: err.code, retryable: err.retryable, retryAfterMs: err.retryAfterMs,
        details: err.details, createAttempted: err.createAttempted, entityId: draftId ?? null,
      });
    });
    if (staged) sendBody.stagedAttachmentIds = staged;
    else if (!alreadyPresented && m.attachments && m.attachments.length) sendBody.attachments = m.attachments;
    if (m.forwardOf) sendBody.forwardOf = m.forwardOf;
    // A held forward names its original on the row; its confirmation and clock ride Send again too.
    if ((m.forwardOf || again) && m.forwardConfirmed === true) sendBody.forwardConfirmed = true;
    if (m.forwardOf && m.forwardParts !== undefined) sendBody.forwardParts = m.forwardParts;
    if ((m.forwardOf || m.inReplyTo || again) && m.forwardClock) {
      sendBody.forwardZone = m.forwardClock.zone;
      sendBody.forwardLocale = m.forwardClock.locale;
    }
    const res = await this.call("POST /drafts/:id/send", {
      params: { id: draftId },
      idempotencyKey,
      ...(Object.keys(sendBody).length ? { body: sendBody } : {}),
      echoLater: this.sendEchoLater,
    }).catch((err: unknown) => {
      // A send step that did not reach the server still carries what the save learned: the
      // newer words were kept back, and the send already holding the row carries the earlier ones.
      if (!earlierWordsKept || !(err instanceof MutationRejectedError)) throw err;
      throw new MutationRejectedError(err.message, {
        status: err.status, code: err.code, retryable: err.retryable, retryAfterMs: err.retryAfterMs,
        details: { earlierWordsKept: true },
      });
    });
    // BEFORE any throw: the route echoes X-Sync-Seq on the unverified answer too, and a
    // rejection is no reason to let `lastSyncSeq` fall behind the log.
    const seq = this.noteSeq(res);

    let wire: SendWire = {};
    try {
      wire = await this.readAnswer<"POST /drafts/:id/send">(res);
    } catch {
      /* non-JSON body — fall through to the status-code branches below */
    }

    if (res.ok && wire.status === "sent") {
      this.forgetSendKey(idempotencyKey);
      // No echo turned into changes: the answer is `{status, providerMessageId}`, not a
      // seq'd DTO, and the draft's `sent` transition arrives on the authoritative drain the
      // engine runs when `changes` is empty — the `triage_set`/`mark_seen` contract.
      //
      // `providerMessageId` IS surfaced, and it is the one field this outcome adds over that
      // contract: it is the minted Message-ID the server appended to Sent, which the engine uses
      // to materialise an optimistic Sent overlay on confirm and to reconcile it against the real
      // row when a later drain ingests it (`OhmailEngine.dispatch`). A missing/empty value simply
      // means no overlay — the send still confirmed.

      // WHOSE SEND THIS WAS, when the server says it was not this one's. Shape-checked rather
      // than forwarded: a malformed value would otherwise reach a surface as a fact about
      // somebody's mail, and absence is the only other state — there is nothing to guess at.
      const first = wire.firstSend;
      const firstSend = typeof first?.status === "string" && typeof first.at === "string"
        ? { status: first.status, at: first.at }
        : null;
      const sentCopy = typeof wire.sentCopy === "string" && SENT_COPY_STATES.has(wire.sentCopy)
        ? wire.sentCopy as NonNullable<MutationOutcome["sentCopy"]> : null;
      const sentCopyReason = sentCopy !== null && sentCopy !== "filed" && typeof wire.sentCopyReason === "string"
        && SENT_COPY_REASONS.has(wire.sentCopyReason) ? wire.sentCopyReason as NonNullable<MutationOutcome["sentCopyReason"]> : null;
      const untilAt = sentCopy === "pending" && typeof wire.sentCopyUntil === "string" && /^\d{4}-\d{2}-\d{2}T/.test(wire.sentCopyUntil)
        ? Date.parse(wire.sentCopyUntil) : NaN;
      return {
        changes: [], seq, providerMessageId: wire.providerMessageId ?? null,
        ...(typeof wire.sentDraftId === "string" && wire.sentDraftId.length > 0 ? { sentDraftId: wire.sentDraftId } : {}),
        ...(typeof wire.sentDraftThrough === "number" ? { sentDraftThrough: wire.sentDraftThrough } : {}),
        ...(firstSend ? { firstSend } : {}),
        ...(sentCopy ? { sentCopy } : {}),
        ...(sentCopyReason ? { sentCopyReason } : {}),
        ...(Number.isFinite(untilAt) ? { sentCopyUntil: new Date(untilAt).toISOString() } : {}),
        ...(earlierWordsKept ? { earlierWordsKept: true } : {}),
      };
    }

    if (wire.status === "unverified") {
      // AMBIGUOUS, and it stays ambiguous: SMTP threw AND the Sent-folder probe found nothing. Non-retryable because
      // the server will replay this same answer for this key forever; the user decides whether to compose a fresh
      // send, with the warning on screen. An automatic resend here would be the second delivery this whole path is
      // built to make impossible: one press is one delivery. THE ROW GOES OUT WITH THE REFUSAL, AND IT IS READ OFF
      // *BEFORE* THE FORGETTING: `draftId` at this point is the row this send was about — the caller's, or the one
      // created for it a few lines above when the press carried none. The second case is the one that mattered: the
      // server marked THAT row `unverified`, this client was never told which row it was, and it therefore sat in
      // Drafts looking like an ordinary draft.

      // Opening it took the recovery door and one press delivered the message a second time (measured live, recipient
      // total 2). Naming it here is what lets the durable send record park the message. Read before
      // `draftForKey.delete`, deliberately: `draftId` is a local, but the ORDER of these two statements is the thing
      // a later edit would get wrong, and a refusal that names no row is indistinguishable from one whose row nobody
      // created.
      const unverifiedRow = draftId;
      this.forgetSendKey(idempotencyKey);
      throw new MutationRejectedError(
        // The fallback matches the shell's own sentence for this state: the send is HELD under the
        // key it went out under, so the honest instruction is to look rather than to press again —
        // pressing again is refused, which a sentence inviting it would not explain.
        wire.message
          ?? "We couldn't confirm this send. It's held under the same send — check your Sent folder to see whether it arrived.",
        {
          status: res.status, code: "send_unverified", retryable: false,
          entityId: unverifiedRow ?? null,
        },
      );
    }

    if (wire.status === "queued") {
      // THE SERVER HAS IT. It reserved the send, stopped waiting for the submission at its own attempt ceiling, and
      // kept the key — so the envelope may or may not have reached the mail server, and the reservation is what
      // decides which. Retryable, and `draftForKey` is deliberately NOT cleared, for the same reason as `in_flight`
      // below: the outbox replays this mutation under the SAME Idempotency-Key, which is the only thing that makes a
      // retry safe. `resumeExisting` answers `in_flight` while the attempt could still be alive and runs
      // verify-by-Sent once it provably is not; a fresh key would be a second delivery. Its own code rather than
      // `send_in_flight`, and the distinction is load-bearing on screen: this one means the server ACCEPTED the send,
      // so the compose surface may close and say so.

      // A transport rejection means the request may never have arrived, and that surface must stay open. Telling the
      // two apart is what stops "Accepted" being said about a request nobody received.
      throw new MutationRejectedError(
        wire.message ?? "This send was accepted and is still being handed to your mail server.",
        {
          status: res.status, code: "send_queued", retryable: true,
          // This press's newer words were kept back: the send already under way carries the earlier ones.
          ...(earlierWordsKept ? { details: { earlierWordsKept: true } } : {}),
          // A server that names an interval is obeyed even here: this arm is a WAIT, and the
          // client's own cadence is not better information than the server's.
          retryAfterMs: retryAfterMsOf(res),
          // The row this accepted send is about — see the `unverified` arm above. A reload inside
          // the queued window otherwise came back unable to name it, read it as an ordinary draft
          // and minted a second row for one message.
          entityId: draftId ?? null,
        },
      );
    }

    if (wire.status === "in_flight") {
      // A genuinely concurrent attempt under this key is still running. Retryable: the same
      // key will replay the terminal outcome once it lands, and past SEND_STALE_AFTER_MS it
      // triggers the server's verify-by-Sent recovery instead.
      throw new MutationRejectedError(
        wire.message ?? "A send for this draft is already in progress.",
        {
          status: res.status, code: "send_in_flight", retryable: true,
          ...(earlierWordsKept ? { details: { earlierWordsKept: true } } : {}),
          retryAfterMs: retryAfterMsOf(res),
        },
      );
    }

    /**
     * An unreadable answer on this route is AMBIGUITY, not failure. Reached when the status says the server acted
     * (`res.ok`, or 409) but `wire.status` is none of the five it speaks — a truncated body, a proxy rewrite. The old
     * fall-through read 200/202/409 as not-retryable → `rolled_back` → the composer unlocking on a send whose
     * reservation may be committed; the next press mints a FRESH key, and on the mobile path there is no `draftId`
     * for the server's 409 guard to see — a second delivery. So: retryable, under the SAME key, `draftForKey` KEPT —
     * the same-key replay verifies by reservation and by Sent before doing anything, which is why retrying is the
     * safe act and giving up the dangerous one. `send_queued` at 202, `send_in_flight` otherwise — the vocabulary the
     * ceiling already exempts as a modelled wait.
     */

    /**
     * A typed refusal is NOT ambiguity, which this guard could not see: a `ServiceError` from `reserve` has no
     * `status` field — it rides the ordinary `{error:{code,message}}` envelope — so every typed 409 landed here and
     * was rewritten into a retryable `send_in_flight`: wrong twice, saying "a send is already in progress" about an
     * outright refusal, and putting a terminal-by-construction refusal back on the outbox to be replayed and refused
     * for ever. Not hypothetical: `mailbox_disabled` is thrown at 409, and `SendStatus` has its own sentence keyed on
     * that code — which could not arrive. An envelope with a `code` is a READ answer and belongs to the branch below;
     * the guard keeps its original case (no `error.code`) and stops claiming the ones the server named.
     */
    const envelopeCode = (wire as WireError).error?.code;
    if (
      (res.ok || res.status === 409)
      && !SEND_WIRE_STATUSES.has(wire.status ?? "")
      && typeof envelopeCode !== "string"
    ) {
      throw new MutationRejectedError(
        "We could not read the server's answer to this send. It may already be on its way — "
        + "ohmail will ask again under the same key.",
        {
          status: res.status,
          code: res.status === 202 ? "send_queued" : "send_in_flight",
          retryable: true,
          retryAfterMs: retryAfterMsOf(res),
        },
      );
    }

    this.forgetSendKey(idempotencyKey);
    // A KEY A CANCEL TOMBSTONED: nothing left under it and nothing will. The withdrawn ending,
    // terminal, so no surface says "failed" over a send the person cancelled.
    if ((wire as WireError).error?.code === "send_withdrawn") {
      throw new MutationRejectedError((wire as WireError).error?.message ?? "This send was cancelled before it left.", {
        status: res.status, code: OUTBOX_WITHDRAWN_CODE, retryable: false,
      });
    }
    /* A TERMINAL REFUSAL NAMES THE ROW IT LEFT. The send never went and the row is an ordinary
       draft again, so the surface may bind it: the next press PUTs and sends THAT row instead of
       creating a second copy of one letter (measured on a phone with the network cut: one row per
       press). Unlike `unverified`'s row, this one may be adopted. Terminal refusals only — a
       retryable one stays on the queue under its key and names nothing. */
    const leftRow = draftId ?? null;
    /* THE FILES THIS PRESS SAW ARE NOT WHAT THE DRAFT HOLDS ANY MORE — or this press named none and
       the draft holds files. Terminal: the row is named so the next press is about it, the key is
       already forgotten above, and no retry of itself can help. */
    const filesRefusal = (wire as WireError).error?.code;
    if (filesRefusal === "draft_files_changed" || filesRefusal === "draft_files_unseen") {
      throw new MutationRejectedError((wire as WireError).error?.message ?? `HTTP ${res.status}`, {
        status: res.status, code: filesRefusal, retryable: false, entityId: leftRow,
      });
    }
    if (wire.status === "failed") {
      // A definitively-undelivered prior attempt under this key. Terminal, never retryable.
      throw new MutationRejectedError(
        wire.message ?? "A prior send under this key failed and was not delivered.",
        { status: res.status, code: "send_failed", retryable: false, entityId: leftRow },
      );
    }
    // NO `status` FIELD AT ALL ⇒ this rejection did not come from `SendService`; it came from
    // the pipeline in front of it, which speaks the ordinary `{error:{code,message}}`
    // envelope — auth, CSRF, the spend/verification gate, a 5xx. Reading it as the envelope
    // rather than flattening it to "HTTP 403" is what puts the server's own sentence in front
    // of the user, which is the entire content of the `failed` state on screen.
    const env = wire as WireError;
    const retryable = classifyRefusal(res.status, env.error, "write").retryable;
    throw new MutationRejectedError(env.error?.message ?? `HTTP ${res.status}`, {
      status: res.status,
      code: env.error?.code ?? null,
      retryable,
      ...(retryable ? {} : { entityId: leftRow }),
      // AND THE HEADER. This branch rebuilds the envelope by hand instead of going through
      // `rejectionFor`, and it silently omitted `Retry-After` — so eight `503 db_busy` answers on
      // the SEND route counted as unmodelled failures and abandoned a send the server had merely
      // asked us to wait for. A hand-rolled copy of a shared rule that drops one field is exactly
      // the drift the shared function exists to prevent; the field is named here rather than
      // inferred so the omission cannot recur silently.
      retryAfterMs: retryAfterMsOf(res),
      // The refusal's structured facts, forwarded verbatim and unread here. A surface that has its
      // OWN words for a code needs the facts that go with it — `duplicate_send` carries the first
      // attempt's state and time, which decides which of three sentences is true — and quoting the
      // server's English instead would put an untranslated sentence into a translated interface.
      //
      // Beside `retryAfterMs` and not instead of it: that field is MODELLED and branched on, this
      // one is opaque cargo. The line above is exactly the omission its own comment warns about, so
      // adding a second field here is the moment to check both survive — the census below does.
      ...(env.error?.details !== undefined ? { details: env.error.details } : {}),
    });
  }

  /**
   * Stage this send's attachment bytes, or answer `null` for "send them inline as always". Three conditions, all
   * required: the host asked ({@link HttpAdapterOptions.stageAttachments}), the send has files, and their total
   * exceeds {@link SEND_INLINE_MAX_TOTAL_BYTES}. The threshold rather than "always" is deliberate: staging every send
   * routes the common case through two extra round trips and a storage dependency for no gain, and under the ceiling
   * the request left alone is byte-for-byte what this client has always sent — the shape the server must keep
   * accepting for installed desktop builds. All or nothing: the server keeps the strict body cap for any send
   * carrying an inline attachment, so a mixed send would be refused for exactly the reason staging exists to remove.
   */

  /**
   * A failure is a refusal, not a fallback: this path only runs when the total is already over what inline can carry,
   * so falling back would produce a request the server refuses — a second, more confusing failure in place of the
   * real one.
   */
  /**
   * DOES THIS SEND GO THROUGH STAGING — the three conditions, in one place because two callers
   * need the answer: the upload loop below, and the key-first probe in {@link mailSend}, which
   * must not cost an extra request on a send that was never going to stage.
   */
  private willStage(m: Extract<EngineMutation, { kind: "mail_send" }>): boolean {
    const files = m.attachments ?? [];
    if (!this.stageAttachments || files.length === 0) return false;
    return files.reduce((n, a) => n + base64ByteLength(a.contentBase64), 0) > SEND_INLINE_MAX_TOTAL_BYTES;
  }

  /**
   * HAS THIS KEY ALREADY BEEN PRESENTED TO THE SEND — asked before anything is re-uploaded, so a
   * storage refusal on a retry cannot orphan a message that may already have gone. EVERY
   * UNCERTAIN ANSWER IS `false` — a server predating the route answers 404, an error answers
   * nothing — and `false` stages exactly as this client always did. Only an explicit `found:
   * true` skips the upload, and skipping is safe exactly then: the reservation exists, so the
   * send is answered from it rather than delivering a message without its files.
   */
  /**
   * `POST /sends/withdraw` — {@link EngineAdapter.withdrawSend}, on the door the send went to. The key
   * rides the header, never the path. A 404 is a server without the route (`unsupported`); any other
   * non-2xx, a transport failure or an answer outside the closed set is `unreachable` — never a word
   * the server did not say.
   */
  async withdrawSend(key: string, draftId: string | null): Promise<WithdrawSendAnswer> {
    try {
      // UNDER A DEADLINE: a stalled request would hold the Cancel until a reload. Asking twice is safe.
      return await this.withDeadline(WITHDRAW_SEND_TIMEOUT_MS, (signal) => this.askWithdraw(key, draftId, signal));
    } catch {
      return { outcome: "unreachable" };
    }
  }

  private async askWithdraw(key: string, draftId: string | null, signal: AbortSignal | undefined): Promise<WithdrawSendAnswer> {
    let res: Response;
    try {
      res = await this.call("POST /sends/withdraw", { idempotencyKey: key, body: { draftId }, ...(signal ? { signal } : {}) });
    } catch {
      return { outcome: "unreachable" };
    }
    if (res.status === 404) return { outcome: "unsupported" };
    /* A server that answered and could not decide (a 5xx, a 429, a body that does not read) counts
       toward the owed Cancel's ceiling; any other refusal (no session, a door that did not judge it)
       is asked again later and counts nothing. */
    const refused: WithdrawSendAnswer = { outcome: "unreachable", answered: true };
    if (!res.ok) {
      if (res.status < 500 && res.status !== 429) return { outcome: "unreachable" };
      const after = retryAfterMsOf(res);
      return after !== null ? { ...refused, retryAfterMs: after } : refused;
    }
    let wire: Untrusted<AnswerOf<"POST /sends/withdraw">> | null;
    try {
      wire = await this.readUntrusted<"POST /sends/withdraw">(res);
    } catch {
      return refused;
    }
    const outcome = wire?.outcome;
    if (outcome !== "withdrawn" && outcome !== "already_sent" && outcome !== "unverified"
      && outcome !== "in_flight" && outcome !== "failed") return refused;
    const first = wire?.firstSend;
    return typeof first?.status === "string" && typeof first.at === "string"
      ? { outcome, firstSend: { status: first.status, at: first.at } }
      : { outcome };
  }

  /**
   * IS THE ROW ALREADY SCHEDULED AS THIS PRESS ASKED — at its time, with as many files? Read before a
   * replay writes or stages anything; any uncertain answer is `false`, and the replay goes on as a
   * first attempt would.
   */
  private async scheduledAsPressed(draftId: string, m: Extract<EngineMutation, { kind: "mail_send" }>): Promise<boolean> {
    return (await this.appointmentAsPressed(draftId, m)) === "stands";
  }

  /**
   * THE SAME READ IN THREE ANSWERS: the appointment STANDS as this press asked, it does NOT stand
   * (another time, or no appointment), or the row COULD NOT BE READ — which says nothing either way.
   */
  private async appointmentAsPressed(
    draftId: string, m: Extract<EngineMutation, { kind: "mail_send" }>,
  ): Promise<"stands" | "not" | "unreadable"> {
    // Time and count do not say WHICH files of the draft an appointment took: with such files only the receipt does.
    if (m.draftFiles?.length) return "not";
    try {
      const res = await this.call("GET /drafts/:id", { params: { id: draftId } });
      // The draft is gone, so no appointment stands: another device discarded it.
      if (res.status === 404) return "not";
      if (!res.ok) return "unreadable";
      const row = await this.readUntrusted<"GET /drafts/:id">(res);
      // The DTO names sendFiles only when it is above zero, so an absent count IS the zero of a
      // plain appointment: read it as such.
      return row.status === "scheduled" && typeof row.sendAt === "string" && Date.parse(row.sendAt) === Date.parse(m.sendAt!)
        && (row.sendFiles ?? 0) === (m.attachments?.length ?? 0) ? "stands" : "not";
    } catch { return "unreadable"; }
  }

  private async keyWasPresented(draftId: string, sendKey: string): Promise<boolean> {
    return (await this.sendAttempt(draftId, sendKey)) === "yes";
  }

  /** Was this key presented for this draft? `unreadable` is no answer, which is never a no. A server without the question says 404. */
  private async sendAttempt(
    draftId: string, sendKey: string, recovery?: { signal: AbortSignal | undefined },
  ): Promise<"yes" | "no" | "unreadable"> {
    try {
      const res = await this.call("GET /drafts/:id/send-attempt", {
        params: { id: draftId }, idempotencyKey: sendKey, signal: recovery?.signal, cache: "no-store",
      });
      // Older servers can still stage a send, but cannot confirm that it never went.
      if (res.status === 404 && !recovery) return "no";
      if (!res.ok) return "unreadable";
      const { found } = await this.readUntrusted<"GET /drafts/:id/send-attempt">(res);
      return found === true ? "yes" : found === false ? "no" : "unreadable";
    } catch { return "unreadable"; }
  }

  private async stagedIdsFor(
    m: Extract<EngineMutation, { kind: "mail_send" }>,
    sendKey: string,
  ): Promise<string[] | null> {
    const files = m.attachments ?? [];
    if (!this.willStage(m)) return null;
    if (!m.mailboxId) {
      // The mint refuses the file against the SENDING MAILBOX's announced limit, so it needs to
      // know which mailbox. A send that could not resolve one cannot be staged — and it could not
      // have been composed against a real cap either.
      throw new MutationRejectedError(
        "This message was not sent: no sending address was resolved for its attachments.",
        { code: "staging_failed", retryable: false },
      );
    }

    const ids: string[] = [];
    for (const [index, file] of files.entries()) {
      const bytes = base64ToBytes(file.contentBase64);
      const declared = await sha256Hex(bytes);
      const minted = await this.call("POST /attachments/staging", {
        // THE UPLOAD TICKET'S KEY, DERIVED AND NOT MINTED: A mint writes a durable row and a grant to put bytes in
        // the server's storage, so a retry after a lost response would otherwise mint a second ticket and upload a
        // second copy — a duplicate the client cannot see, on every attempt, for as long as the send keeps failing.
        // The server's answer to that is to make the ticket's identity the key it was minted under, and this is the
        // client's half of it. The key is the SEND's own idempotency key plus the file's position. Both halves are
        // load-bearing:

        // · the send key is already durable and is RESUMED on a retry rather than re-minted (the send lock is
        //   persisted with the compose lane), so this key is stable across a reload, a crash, and a fresh tab.
        //   Minting one here — a random per attempt, or one held in a field — would be the defect this closes, one
        //   layer up;
        // · the INDEX is what keeps two attachments distinct. Without it, the same file attached twice would
        //   resolve to one ticket and the send route — which walks the DISTINCT ids — would deliver one copy of a
        //   file the composer showed twice. A message that quietly leaves without something the sender attached is a
        //   wrong send, and it is the worse failure of the two.
        idempotencyKey: `${sendKey}:att:${index}`,
        body: {
          mailboxId: m.mailboxId,
          filename: file.filename,
          contentType: file.contentType,
          sizeBytes: bytes.byteLength,
          // WHAT THESE BYTES ARE, so the send can hold the upload to the file the composer showed.
          // Omitted where this runtime has no SHA-256 to hand: the server reads absence as "none
          // stated" and judges on size alone, which is what every client did before the column.
          ...(declared === null ? {} : { contentSha256: declared }),
        },
      });
      if (!minted.ok) throw await this.rejectionOf(minted);
      const grant = await readJsonOrAmbiguous<Partial<AnswerOf<"POST /attachments/staging">>>(minted, "attachment upload ticket");
      if (!grant.id || !grant.uploadUrl) {
        throw new MutationRejectedError(
          "This message was not sent: the upload could not be prepared. Try again.",
          {
            code: "staging_failed", status: minted.status, retryable: true,
            retryAfterMs: retryAfterMsOf(minted),
          },
        );
      }
      // A grant this client may not reach (the page's policy refuses its host) fails the same way
      // on every retry, so the send ends here and says so.
      if (!this.uploadAdmits(grant.uploadUrl)) {
        throw new MutationRejectedError(
          "This message was not sent: files this large can't be uploaded from this page — your draft is kept. "
            + "Remove the largest attachments and send again.",
          { code: "staging_refused", retryable: false },
        );
      }

      // THE UPLOAD DOES NOT GO THROUGH `request()`. It carries no session cookie, no CSRF token
      // and none of this client's headers: its authority is the signed URL and nothing else, and
      // sending a credential to a URL the server handed us would widen what that URL can do. The
      // method and headers are used VERBATIM — the storage wire is the server's business, and a
      // client that reconstructed them would be a second implementation of a one-sided contract.
      let put: Response | null = null;
      try {
        // Called unbound: a native fetch refuses the adapter as its receiver.
        const upload = this.uploadFetch;
        put = await upload(grant.uploadUrl, {
          method: grant.uploadMethod ?? "PUT",
          headers: grant.uploadHeaders ?? {},
          body: bytes as unknown as BodyInit,
        });
      } catch { /* storage out of reach: below */ }
      // The desktop's hosted door answers its own PUT's throw as 503 `staging_unreachable`.
      const doorCode = put && !put.ok
        ? await put.json().then((b: { error?: { code?: unknown } } | null) => b?.error?.code, () => undefined)
        : undefined;
      if (put === null || doorCode === STAGING_UNREACHABLE_CODE) {
        throw new MutationRejectedError(
          "This message was not sent: an attachment could not be uploaded. Check your connection and try again.",
          {
            code: STAGING_UNREACHABLE_CODE, status: put?.status ?? null, retryable: true,
            retryAfterMs: put ? retryAfterMsOf(put) : null,
          },
        );
      }
      if (!put.ok) {
        throw new MutationRejectedError(
          "This message was not sent: an attachment could not be uploaded. Try again.",
          {
            status: put.status,
            code: "staging_failed",
            // 429 joins 5xx: the generic path has always read a rate limit as retryable and this
            // one did not, so a throttled storage backend was a terminal send failure here and a
            // patient retry everywhere else. One rule, both roads.
            retryable: put.status >= 500 || put.status === 429,
            // Storage throttles with `Retry-After` too; without it eight of them abandon a send
            // that was only ever being asked to slow down.
            retryAfterMs: retryAfterMsOf(put),
          },
        );
      }
      ids.push(grant.id);
    }
    return ids;
  }

  /** `GET /organizer-requests` — see {@link EngineAdapter.organizerRequests}. */
  async organizerRequests(): Promise<WaitingRequestWire[]> {
    const res = await this.call("GET /organizer-requests", {});
    if (!res.ok) throw await this.rejectionOf(res);
    return waitingRequestsOf(await this.readAnswer<"GET /organizer-requests">(res).catch(() => null));
  }
}

/**
 * THE CEILING THE INLINE TRANSPORT CAN CARRY, in raw attachment bytes. A fact about the REQUEST PIPELINE, not about
 * mail: inline bytes travel base64 on one JSON request, so their total has to clear the hosted API's serverless body
 * limit (~4.5 MB) with room for the envelope and the ~1.33× base64 inflation. 3 MB of raw bytes encodes to about 4
 * MB. It is the same number as `SEND_ATTACHMENT_MAX_TOTAL_BYTES` (the send service's) and
 * `COMPOSE_ATTACH_MAX_TOTAL_BYTES` (the compose form's), and the three are pinned to each other by the repository's
 * `compose-attach-cap-parity` suite. Three copies because the three live in bundles that may not import each other;
 * one value because a client that staged at a different threshold than the server refuses at would send a request
 * nothing accepts.
 */
export const SEND_INLINE_MAX_TOTAL_BYTES = 3 * 1024 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Send later with files refused by a door that keeps none. */
export const SCHEDULE_FILES_NOT_KEPT_SENTENCE =
  "This message was not scheduled: this server can't keep files for a later send. Send it now, or remove the files.";

/** Send later with files refused past the door's horizon, before anything is sent. */
export function scheduleFilesTooFarSentence(days: number): string {
  return `This message was not scheduled: a message with files can be scheduled at most ${days} days ahead. Pick a closer time.`;
}

/**
 * `sha256(bytes)` as lowercase hex, or null where this runtime cannot compute one.
 *
 * WebCrypto and nothing else: this module is bundled for a browser, a Tauri webview and React
 * Native, and `node:crypto` is not a thing in two of the three. `crypto.subtle` is absent in an
 * insecure context and on runtimes that ship no WebCrypto, and null is the honest answer there —
 * the mint reads absence as "no digest stated" and the send judges the upload on its size, which
 * is what every client did before the column existed.
 */
async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest("SHA-256", bytes as unknown as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    // A runtime that has `subtle` and refuses the call is the same state as one without it.
    return null;
  }
}

/** A rule row as `/sync` carries it, read defensively: the fields a placement and a list read. */
function isRuleRow(r: unknown): r is RuleDTO {
  const x = r as Partial<RuleDTO> | null;
  return typeof x === "object" && x !== null && typeof x.id === "string" && x.id !== ""
    && (x.kind === "sender" || x.kind === "domain" || x.kind === "header" || x.kind === "share")
    && typeof x.match === "string" && typeof x.destination === "string"
    && typeof x.enabled === "boolean" && typeof x.priority === "number" && typeof x.updatedAt === "string";
}

/** Decoded byte length of a base64 string, without decoding it. */
function base64ByteLength(b64: string): number {
  const len = b64.length;
  if (len === 0) return 0;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((len * 3) / 4) - padding;
}

/**
 * base64 → raw bytes. `atob` rather than `Buffer`, because this module is bundled for a browser
 * and `Buffer` is not a thing there; Node has had `atob` as a global since 16.
 */
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
