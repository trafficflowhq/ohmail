import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import {
  SCREENER_REVIEW_STATUS, SCREENER_SUGGESTION_PROVENANCE, approvals, changeLog, drafts, folderState, messages, messageStates, messageTags, prunedThroughSeq, routingDecisions, seqBounds,
  rules, tags, rulesTheActWrote, isCalendarRecordKind, unreadNeedsActionTail, type EntityType,
} from "@trafficflow/db";
import type {
  Assert,
  CalendarConnectionRecord,
  CalendarEventRecord,
  CalendarOnlyRecordKind,
  CalendarRecordKind,
  Complete,
  CalendarWindow,
  ChangeOp,
  DraftDTO,
  Folder,
  SettingsDTO,
  SnapshotResponse,
  SnapshotWindow,
  SyncChange,
  SyncResponse,
} from "@ohmail/wire";
import type { CalendarFeedPort, CalendarKeyset, CalendarSpanMs } from "./calendar-port.js";
import type { DeviceNumbersPort } from "./device-numbers.js";
import { withoutCalendarMailLinks } from "@trafficflow/core/calendar-privacy";
import { dialect } from "@trafficflow/db/dialect";
import { bridgeTx, type Db, type ServiceContext } from "./context.js";
import { arrivalKeyOf } from "./arrival-key.js";
import { ServiceError } from "./errors.js";
import { clampPageLimit } from "./pagination.js";
import { isUuid } from "./ids.js";

/**
 * The longest `?since=` cursor `/sync` will decode.
 *
 * A `change_log` seq is a `bigserial`, so each numeric segment is at most nineteen digits. The
 * widest legal body is `generation.seq~floor` — three nineteen-digit numbers and two separators,
 * 59 utf8 bytes — which base64url spells in 80 characters, and this bound leaves room for
 * nothing else.
 */
export const SYNC_CURSOR_MAX_CHARS = 80;

/**
 * The longest `?cursor=` `/sync/snapshot` will decode.
 *
 * A base64url JSON object of six small fields: a version, a nineteen-digit seq, a millisecond
 * date, a uuid, a count and a phase word. 512 characters is several times what that weighs.
 */
export const SNAPSHOT_CURSOR_MAX_CHARS = 512;

/**
 * The snapshot cursor's format. 2 since the window walks the ARRIVAL key: a v1 cursor carries a
 * header-date position, and resuming it under the new order could skip a stale-dated row, so it is
 * refused (410) and the client restarts the window once — `cloud-mirror.ts` `drainWindowFirst`.
 */
export const SNAPSHOT_CURSOR_VERSION = 2;

/**
 * THE RANGE THE COLUMN ACCEPTS, not the range `Date` can hold — the same note as `pagination.ts`,
 * found there first and again here. `Date#getTime()` spans ±8.64e15 ms; `timestamptz` spans 4713
 * BC to 294276 AD. The upper end of `Date`'s range is inside the column's, so the maximum is
 * safe; the LOWER end is not — a snapshot cursor carrying `"d": -8640000000000000` reached
 * PostgreSQL as a pre-4713 BC timestamp, a 500 for a caller-supplied cursor on a route that
 * otherwise answers 410. Two decoders substituted the producer's range for the sink's
 * independently, which is why both now name the sink.
 */
const MAX_EPOCH_MS = 8_640_000_000_000_000;
/** PostgreSQL's `timestamptz` floor, 4713-01-01 BC, in milliseconds from the epoch. */
const MIN_EPOCH_MS = -210_866_803_200_000;

/**
 * A signed `bigint`'s maximum — what a `bigserial` seq can actually reach.
 *
 * Nineteen DIGITS is not this: `9999999999999999999` is nineteen digits and larger than the
 * column can hold, so it survives a digit count and raises 22003 at the comparison. The range is
 * the bound; the digit count in front of it is what stops an unbounded `BigInt` parse.
 */
const MAX_BIGSERIAL = 9_223_372_036_854_775_807n;

/**
 * The largest `emitted` a snapshot cursor may claim.
 *
 * It counts rows this snapshot has already sent, so it cannot exceed what an account holds —
 * and `1e308` is an integer to `Number.isInteger`'s eye only in the sense that it has no
 * fractional part. Ten million is far beyond any real account and small enough to be a number.
 */
const MAX_EMITTED = 10_000_000;
import {
  approvalRowToDTO, draftRowToSnapshotDTO, draftRowWithheldDTO, folderRowToDTO, materialize,
  materializeApprovals,
  materializeDrafts, materializeMessageChildren, materializeMessages,
  materializeMessagesInOrder, materializeMessageStates, materializeRoutingDecisions,
  materializeRules, materializeSettings,
  materializeTags, materializeThreads,
  ruleRowToDTO, tagRowToDTO, type MessageChildChange,
  mailboxProfileRowToDTO, mailboxProfileRows,
} from "./dto/materialize.js";
import { withDraftFiles } from "./dto/draft-files.js";
import { materializeScreenerSuggestion } from "./dto/screener-suggestion.js";
import { foldersEnabled, listUserFolders, userFoldersByIds, type UserFolderRow } from "./folders.js";
import { DRAFT_ROW_MAX_BYTES, PageByteBudget, weighChange } from "./sync-page-byte-budget.js";
import { PAGE_MAX_ROW_BYTES } from "@trafficflow/core/transport-frame";

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2000;

/**
 * How many of a change page's prefetches run at once: the pooled handle's connections
 * (`POOLED_MAX_CONNECTIONS` in `@trafficflow/db`, not imported — that door is the hosted half and
 * this service also runs on the local stores). A fifth would only queue behind a busy connection.
 * `test/sync-page-prefetch-concurrency.test.ts` holds the two numbers together.
 */
export const PREFETCH_CONCURRENCY = 4;

/** Run `tasks` with at most `limit` in flight, answers in task order; the first refusal is the answer. */
async function atMost<T extends readonly (() => Promise<unknown>)[]>(
  limit: number, tasks: T,
): Promise<{ -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = new Array(tasks.length);
  let next = 0;
  let refused = false;
  const lane = async (): Promise<void> => {
    while (!refused && next < tasks.length) {
      const i = next++;
      try { out[i] = await tasks[i]!(); } catch (err) { refused = true; throw err; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, lane));
  return out as { -readonly [K in keyof T]: Awaited<ReturnType<T[K]>> };
}

/**
 * THE BACKLOG DIET'S ENGAGEMENT THRESHOLD. A resuming cursor whose span behind the horizon
 * (`max(seq) − since`, exact — the seq is gap-free) exceeds this is served COALESCED pages: the
 * latest change per entity in a bounded scan window, materialized at CURRENT state. At or below
 * it, the plain page path — byte-identical to the deployed shape. WHY 500 — one DEFAULT page:
 * below that, coalescing saves no round trip; above it every dropped PAGE is a whole invocation
 * saved (measured p50 1,084 ms per page). EQUIVALENCE-PRESERVING because `getChanges`
 * re-materializes the CURRENT entity per row — N changes are N copies of the SAME final upsert; a
 * dead entity's latest change materializes null and tombstones.
 */
export const STALE_COALESCE_SPAN = 500;

/**
 * How many change rows one coalesced page may SCAN (the dedup window), as distinct from how
 * many it may RETURN (`limit`). Bounds the per-page sort so a since-forever cursor cannot make
 * a single request sort an unbounded log; sized to cover the heaviest measured 7-day account
 * (9,831 rows, production probe 2026-08-29) in ONE window, where the same probe measured the
 * 10k scan+dedup at 74 ms of database time. Each request advances the cursor by up to this
 * many rows while emitting only the distinct tail, so even a 100k-row backlog converges in
 * ≤ 10 coalesced requests.
 */
export const COALESCE_SCAN_WINDOW = 10_000;

/**
 * The bootstrap window, SERVED in every snapshot response so no client hardcodes it.
 * See {@link SnapshotWindow} for what the three numbers mean together.
 *
 * WHY 10 000. It is the ceiling every windowed client keeps (the browser, the desktop and the
 * phone all evict past it), and a server that served FEWER than the largest client window would
 * starve a mirror of rows it is willing to hold and never get them back — the delta only carries
 * what changes. So the rule is one-directional: at least the largest client ceiling, never less.
 */
export const SNAPSHOT_WINDOW: SnapshotWindow & { maxRows: number } =
  { days: 90, minRows: 5000, maxRows: 10_000 };

/**
 * A ceiling under the floor is a misconfiguration, not a narrower window: the walk keeps paging
 * until the floor is met, so it would read as "the floor won" and the window it names would never
 * be the window it serves. Refused at module load rather than clamped — a silent reorder is the
 * shape that makes a wrong constant survive a release.
 */
export function assertSnapshotWindow(w: SnapshotWindow): void {
  if (w.maxRows !== undefined && w.maxRows < w.minRows) {
    throw new Error(`SNAPSHOT_WINDOW.maxRows (${w.maxRows}) is below minRows (${w.minRows})`);
  }
}
assertSnapshotWindow(SNAPSHOT_WINDOW);

/**
 * How many drafts one snapshot page carries, newest first. Page 1 used to emit EVERY draft row
 * the account holds with no limit applied — the one live-state read left unpaged after the child
 * rows moved onto their message's page. A draft is a whole composed message, so the count is also
 * a byte budget; this is the order of a default message page, which puts an ordinary account's
 * entire draft set on page 1 and pages anything larger. See the draft keyset in `getSnapshot`.
 */
export const SNAPSHOT_DRAFT_PAGE = 100;

/**
 * HOW MANY MESSAGES PAGE 1 CARRIES — a viewport's worth, so the reader has mail while the rest of
 * the window is still being read. Page 1 used to take {@link DEFAULT_LIMIT} like every other page,
 * and the walk's cost is linear in the rows it emits, so most of that page was work in front of a
 * first row nobody could see. It bounds the MESSAGE walk only: page 1's live state — rules, tags,
 * folders, settings, message-less approvals — is unpaged and stays that way, and the keyset makes
 * page 1 a strict PREFIX of what it replaced: the same rows, in the same order.
 */
export const SNAPSHOT_FIRST_PAGE_MESSAGES = 50;

const DAY_MS = 86_400_000;

const CALENDAR_ONLY_TYPES = ["settings", "calendar_connection", "calendar", "calendar_event"] as const;
type _CalendarOnlyTypesComplete = Assert<Complete<CalendarOnlyRecordKind, typeof CALENDAR_ONLY_TYPES>>;

function calendarOnlyEntity(type: EntityType, entity: unknown): unknown {
  if (type === "calendar_connection") return { ...(entity as CalendarConnectionRecord), grantMailboxId: null };
  return type === "calendar_event" ? withoutCalendarMailLinks(entity as CalendarEventRecord) : entity;
}

export interface GetChangesOptions {
  since?: string;
  limit?: number;
  types?: EntityType[];
  calendarOnly?: boolean;
  /**
   * The calendar's builders, from a composition that keeps a calendar. ABSENT: no calendar
   * change is built, sent or turned into a deletion; the cursor moves past them.
   */
  calendar?: CalendarFeedPort;
  /**
   * The request asked for the status facts of each calendar change (`calendarFacts=1`). ABSENT: the
   * builders are told nothing, and an event's record is read and sent as it always was.
   */
  calendarFacts?: boolean;
  /**
   * The account's named devices as the store this copy mirrors knows them ({@link withHeldDevices}).
   * ABSENT: the settings record counts this store's own devices.
   */
  devices?: DeviceNumbersPort;
  /** The hosted Action state when this sync reader fronts a paired store. */
  hostedAction?: (accountId: string) => Pick<SettingsDTO, "needsActionOn" | "needsActionExcluded"> | null;
}

/**
 * WHO IS SENT A CALENDAR RECORD: a request that names one of its kinds and the settings record
 * (a client older than the calendar names none, and a browser tab that names nothing must not
 * keep records it cannot read), on a server that keeps a calendar, for an account that switched
 * it on. The settings record is what tells a device the switch went off; nothing is sent while it
 * is off, deletions included, so a client that does not hear the switch could never let go of
 * what it held, nor of what an erasure took meanwhile. Asked only of a page that holds a calendar
 * change, so the mail feed pays nothing for it.
 */
async function servesCalendar(
  port: CalendarFeedPort | undefined, types: readonly EntityType[] | undefined,
  enabledAt: () => Promise<Date | null>,
): Promise<CalendarFeedPort | null> {
  if (port === undefined || types === undefined || !types.includes("settings")) return null;
  if (!types.some((t) => isCalendarRecordKind(t))) return null;
  return (await enabledAt()) === null ? null : port;
}

/**
 * THE SWITCH ON THE SETTINGS RECORD, where a composition keeps a calendar: `null` while it is off,
 * the instant it went on. With no calendar here the key is absent, and a client reads that as off.
 * `materializeSettings` is in the phone's own engine and names no calendar table, so the reader
 * adds it from the port.
 */
function withCalendarSwitch(settings: SettingsDTO | null, enabledAt: Date | null | undefined): SettingsDTO | null {
  if (settings === null || enabledAt === undefined) return settings;
  return { ...settings, calendarEnabledAt: enabledAt === null ? null : enabledAt.toISOString() };
}

/**
 * THE DEVICES ON THE SETTINGS RECORD, where this store mirrors another's account: the three numbers
 * that store's own record said, or none while none was read, in place of this store's count. A
 * desktop signed in to a server counts no device of that account in its own rows; a window told
 * the copy's count would never be told of a device paired to the account. With no port the record
 * is as `materializeSettings` built it.
 */
function withHeldDevices(settings: SettingsDTO | null, port: DeviceNumbersPort | undefined, accountId: string): SettingsDTO | null {
  if (settings === null || port === undefined) return settings;
  const { devices: _live, devicesMade: _made, devicesRevoked: _revoked, ...rest } = settings;
  const held = port.numbers(accountId);
  return held === null ? rest : { ...rest, devices: held.live, devicesMade: held.made, devicesRevoked: held.revoked };
}

function withHostedAction(
  settings: SettingsDTO | null, read: GetChangesOptions["hostedAction"], accountId: string,
): SettingsDTO | null {
  if (settings === null || read === undefined) return settings;
  const { needsActionOn: _on, needsActionExcluded: _excluded, ...rest } = settings;
  return { ...rest, ...read(accountId) };
}

/**
 * The longest span a calendar cursor may carry: the served window is a little over three years,
 * and a named span is clamped to one at the route. A bound against a cursor no server issued.
 */
const SNAPSHOT_CALENDAR_SPAN_MAX_MS = 4 * 366 * 86_400_000;

/** The longest span `?phase=calendar` loads at once: a year. A longer one is cut to a year from its start. */
export const NAMED_CALENDAR_SPAN_MAX_MS = 366 * 86_400_000;
/** An instant's longest spelling here: `+275760-09-13T00:00:00.000Z` and some room. */
const SPAN_INSTANT_MAX_CHARS = 40;
/** The years a calendar names, 0001 to 9999, well inside what the column holds. */
const SPAN_INSTANT_MIN_MS = -62_135_596_800_000;
const SPAN_INSTANT_MAX_MS = 253_402_300_799_999;

/**
 * `?from=&to=` beside `?phase=calendar`: the span a device loads besides the window, two instants,
 * both or neither, the first before the second, at most a year apart. Absent: the window around
 * today. Every door that serves the snapshot reads them with this.
 */
export function namedCalendarSpan(from: string | null, to: string | null): CalendarSpanMs | undefined {
  if (from === null && to === null) return undefined;
  const instant = (raw: string | null): number => {
    const ms = raw !== null && raw.length <= SPAN_INSTANT_MAX_CHARS ? Date.parse(raw) : Number.NaN;
    if (!(ms >= SPAN_INSTANT_MIN_MS && ms <= SPAN_INSTANT_MAX_MS)) {
      throw new ServiceError("validation_failed", 400, "from and to must both be instants");
    }
    return ms;
  };
  const fromMs = instant(from);
  const toMs = instant(to);
  if (toMs <= fromMs) throw new ServiceError("validation_failed", 400, "from must come before to");
  return { fromMs, toMs: Math.min(toMs, fromMs + NAMED_CALENDAR_SPAN_MAX_MS) };
}

export interface GetSnapshotOptions {
  /** The opaque `nextCursor` of the previous page. Absent ⇒ page 1. */
  cursor?: string;
  /** Messages per page. Clamped to [1, {@link MAX_LIMIT}]. */
  limit?: number;
  /**
   * `"tail"` on PAGE 1 asks for the LABELED TAIL ALONE — every message that owns a tag, newest
   * first, with no window ahead of it and no page-1 live state. A windowed client whose mirror
   * evicted tagged mail under an older retention policy needs exactly those rows and nothing
   * else: the ordinary walk reaches them only after paging the whole window, and its page 1 is
   * the mail such a client already holds. Cost is bounded by how much mail carries a tag, which
   * is what somebody tagged by hand. Absent — and any phase this build has never heard of, which
   * the route drops at the read — is the ordinary walk, byte for byte.
   *
   * `"calendar"` on page 1 is the calendar's phase alone (a device that switched its calendar on,
   * or asks for an earlier span); the route reads it only where a composition keeps a calendar.
   */
  phase?: "tail" | "calendar";
  calendarOnly?: boolean;
  /** The kinds the request names. The snapshot serves the calendar only to a request that names one. */
  types?: readonly EntityType[];
  /**
   * The calendar's builders, from a composition that keeps a calendar. ABSENT: the snapshot has
   * no calendar phase, and a cursor naming one is refused as this build always refused a word it
   * does not know.
   */
  calendar?: CalendarFeedPort;
  /** The request asked for the status facts of each calendar change; as {@link GetChangesOptions.calendarFacts}. */
  calendarFacts?: boolean;
  /** On a mirror, serve its calendar only once the snapshot for this switch has been copied. */
  calendarReadFor?: string | null;
  /** The account's named devices as the store this copy mirrors knows them; as {@link GetChangesOptions.devices}. */
  devices?: DeviceNumbersPort;
  /** The hosted Action state when this sync reader fronts a paired store. */
  hostedAction?: (accountId: string) => Pick<SettingsDTO, "needsActionOn" | "needsActionExcluded"> | null;
  /** With `phase: "calendar"`: the span to serve instead of the window around today. */
  span?: CalendarSpanMs;
}

/**
 * The decoded snapshot cursor: the point in time the whole snapshot reads at, plus where in the
 * newest-first message stream this page resumes. `date`/`id` are the keyset — the LAST row of the
 * previous page, not an offset: an OFFSET makes every page a different consistent point under
 * concurrent ingest, the one thing a bootstrap cannot afford — a row inserted at the front shifts
 * every later offset and a message is skipped for ever. A keyset walks a fixed ordering, so an
 * insert at the front (where new mail lands) is simply not in the window — and the delta from
 * `asOfSeq` delivers it, which is exactly right.
 */
interface DraftKeyset {
  /** The previous page's last `drafts.updated_at` as epoch ms. */
  updatedAt: number;
  id: string;
}

interface MessageSnapshotCursor {
  asOfSeq: bigint;
  /** The run of the store that issued it, `null` for a store with no runs. See {@link DraftsSnapshotCursor}. */
  generation: number | null;
  /** The previous page's last ARRIVAL KEY as epoch ms (`arrival-key.ts`); never null — undated is the epoch. */
  date: number;
  id: string;
  /** Messages emitted by every page so far — the `minRows` floor is cumulative. */
  emitted: number;
  /**
   * `"tail"` ⇒ this cursor resumes the LABELED-MESSAGES TAIL, not the windowed walk. Absent on
   * every windowed cursor (and on any cursor a client held before this field existed, which is why
   * absence and not a version bump means "windowed" — an in-flight bootstrap across a deploy keeps
   * paging correctly and transitions to the tail when the window is satisfied). See the tail block
   * in {@link SyncService.getSnapshot} for what the tail is and why it exists.
   */
  phase?: "tail";
  /**
   * Where the DRAFT walk resumes. ABSENT MEANS THE DRAFTS ARE FINISHED, and that reading is true
   * of a cursor issued before this field existed too: page 1 emitted every draft back then, so an
   * in-flight bootstrap across a deploy is already complete on drafts and must not restart them.
   */
  draft?: DraftKeyset;
}

/**
 * Drafts outlived the message walk: every message phase is done and drafts remain, so this page
 * carries drafts and nothing else. It holds NO message keyset — there is not always one to hold
 * (an account with more drafts than messages runs off the end of `messages` first) and a sentinel
 * would be a position the next page could act on.
 */
interface DraftsSnapshotCursor {
  asOfSeq: bigint;
  /**
   * THE RUN OF THE STORE THAT ISSUED THIS PAGE, `null` for a store with no runs. `asOfSeq` is a
   * seq of that run, so a walk that spans an unclean restart is refused rather than committed.
   */
  generation: number | null;
  emitted: number;
  phase: "drafts";
  draft: DraftKeyset;
}

/**
 * The calendar's phase, after every mail phase: the account's calendar as it stands, its events
 * keyset-paged on `(starts_at, id)` ascending within one span. `event` absent: the phase's first
 * page, which leads with the connections, the calendars and the newest open suggestions. `span`
 * absent: the served window, fixed (and narrowed to its row ceiling) by that first page, which
 * then carries it in every later cursor. `emitted` counts the events served so far.
 */
interface CalendarSnapshotCursor {
  asOfSeq: bigint;
  generation: number | null;
  emitted: number;
  phase: "calendar";
  event?: CalendarKeyset;
  span?: CalendarSpanMs;
  rankAt?: number;
}

type SnapshotCursor = MessageSnapshotCursor | DraftsSnapshotCursor | CalendarSnapshotCursor;

/**
 * The delta `/sync` reader. Reads `change_log` ascending by seq, re-materializes the CURRENT DTO
 * per row, tombstones rows whose live entity is gone, and never advances the cursor past a change
 * it dropped. A steady-state cursor (span ≤ `STALE_COALESCE_SPAN`) is served one change per log
 * row — the deployed shape, byte for byte. A STALE cursor is served COALESCED pages (the latest
 * change per entity within a bounded window), sound precisely BECAUSE this reader projects
 * current state rather than history: the skipped rows are superseded copies of the same upsert.
 */
/** A decoded `/sync` cursor: where in the log, and which run of the store issued it. */
export interface SyncCursor {
  seq: bigint;
  /** `null` ⇒ the cursor names no run, which only a first-generation store admits. */
  generation: number | null;
  /**
   * The retention floor this cursor was issued UNDER, present only while the cursor sits below
   * it — i.e. mid-replay over the compacted region (a `since=0` bootstrap paging retained
   * first rows). The floor arm admits such a cursor as long as the floor has not risen past the
   * tag: under an unchanged floor the compaction can only delete rows this replay does not need
   * (each consumed row was materialized at serve time, and every post-serve change writes a NEW
   * seq the 30-day grace protects), while a RISEN floor means churn this replay had not reached
   * was deleted — unrecoverable, 410, restart. `null` on every at-or-above-floor cursor, which
   * is every cursor that existed before this field did — those genuinely predate the prune.
   */
  floor: bigint | null;
}

export class SyncService {
  /**
   * Opaque base64 of the per-account high-water seq, and — where the store has one — the run of
   * that store the seq belongs to, in front of it.
   *
   * IN the cursor rather than beside it, because a cursor is the one value every client already
   * round-trips unread: a second wire field would have to be carried by the desktop mirror, the
   * phone and a browser, and any one of them dropping it would be a cursor that still LOOKS
   * valid. A store with no generation encodes exactly what it always did, so the hosted wire does
   * not move. See {@link decodeCursor} for what the two shapes mean to a reader.
   */
  encodeCursor(seq: bigint, generation?: number | null, floor?: bigint | null): string {
    const base = generation == null ? seq.toString(10) : `${generation}.${seq.toString(10)}`;
    // The floor tag rides IN the cursor for the field's own reason (see the docblock above):
    // every client already round-trips the cursor unread, so a mid-bootstrap resume over a
    // compacted log survives sidecars and engines that have never heard of retention.
    const body = floor == null ? base : `${base}~${floor.toString(10)}`;
    return Buffer.from(body, "utf8").toString("base64url");
  }

  /**
   * THE CURSOR IS REFUSED WHEN IT NAMES A RUN OF THE STORE THAT IS OVER.
   *
   * A store whose ingest does not wait for the flush gives back its last commits' seqs after a
   * kill, so rows re-derived from the mailbox land BELOW a parked cursor and are never served.
   * The horizon check below catches a client that polls inside that window; this catches the one
   * that does not. A cursor naming no run is admitted by a FIRST generation — the run no crash
   * has ended — which is how a cursor issued before this field existed survives the upgrade.
   */
  private assertSameStoreRun(cursor: number | null, store: number | null): void {
    if (cursor === store) return;
    if (cursor === null && store === 1) return;
    throw new ServiceError(
      "cursor_expired", 410,
      "sync cursor belongs to an earlier run of this store; re-bootstrap with since=0",
    );
  }

  /**
   * Inverse of `encodeCursor`. A cursor we cannot parse is treated as expired (410) — the client
   * re-bootstraps with `since="0"`. BOUNDED BEFORE THE DECODE: `?since=` was bounded by nothing —
   * an arbitrarily long base64 string was fully decoded, regex-scanned and handed to `BigInt`,
   * superlinear in digit count; the census's `identifier` disposition assumed the shape test was
   * the bound, and the shape test ran after the work. `SYNC_CURSOR_MAX_CHARS` is generous: a
   * `bigserial` seq is nineteen digits, 32 base64url characters covers that. Nineteen DIGITS is
   * not the range — `9999999999999999999` exceeds the column — so the value is checked against
   * `MAX_BIGSERIAL` too.
   */
  decodeCursor(cursor: string): SyncCursor {
    try {
      if (cursor.length > SYNC_CURSOR_MAX_CHARS) throw new Error("cursor too long");
      const dec = Buffer.from(cursor, "base64url").toString("utf8");
      // ONE parser for all three shapes, so neither the generation nor the floor tag can be
      // admitted by one reader and dropped by another. Both are bounded like the seq.
      const m = /^(?:(\d{1,19})\.)?(\d{1,19})(?:~(\d{1,19}))?$/.exec(dec);
      if (m === null) throw new Error("non-numeric cursor");
      const generation = m[1] === undefined ? null : Number(m[1]);
      if (generation !== null && !Number.isSafeInteger(generation)) throw new Error("generation out of range");
      // The digit count bounds the PARSE and the RANGE bounds the value — nineteen digits reaches
      // `9999999999999999999`, which is past what a `bigserial` holds. The same pair the snapshot
      // cursor's `s` carries, and for the same reason.
      const seq = BigInt(m[2]!);
      if (seq > MAX_BIGSERIAL) throw new Error("seq out of range");
      const floor = m[3] === undefined ? null : BigInt(m[3]);
      if (floor !== null && floor > MAX_BIGSERIAL) throw new Error("floor out of range");
      return { seq, generation, floor };
    } catch {
      throw new ServiceError("cursor_expired", 410, "sync cursor is malformed or expired; re-bootstrap with since=0");
    }
  }

  /** Opaque base64url of the snapshot's consistent point plus this page's keyset position. */
  encodeSnapshotCursor(c: SnapshotCursor): string {
    const payload = c.phase === "calendar"
      ? {
        v: SNAPSHOT_CURSOR_VERSION, s: c.asOfSeq.toString(10), n: c.emitted,
        ...(c.generation === null ? {} : { g: c.generation }),
        // The event keyset, `(starts_at, id)`: the message keyset's two fields, read by this phase's rule.
        ...(c.event ? { d: c.event.startsAtMs, i: c.event.id } : {}),
        p: c.phase,
        ...(c.span ? { f: c.span.fromMs, t: c.span.toMs } : {}),
        ...(c.rankAt === undefined ? {} : { r: c.rankAt }),
      }
      : {
        v: SNAPSHOT_CURSOR_VERSION, s: c.asOfSeq.toString(10), n: c.emitted,
        ...(c.generation === null ? {} : { g: c.generation }),
        // A drafts-phase cursor carries no message keyset; every other phase carries one.
        ...(c.phase === "drafts" ? {} : { d: c.date, i: c.id }),
        ...(c.phase ? { p: c.phase } : {}),
        ...(c.draft ? { da: c.draft.updatedAt, di: c.draft.id } : {}),
      };
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  }

  /**
   * Inverse of {@link encodeSnapshotCursor}. A cursor we cannot parse is a 410 for the same
   * reason the delta's is: the client's recovery is to start the snapshot again from page 1,
   * which costs a bootstrap and always heals, whereas guessing a position would silently serve
   * a window with a hole in it.
   */
  decodeSnapshotCursor(cursor: string): SnapshotCursor {
    try {
      // The same ceiling, for the same reason and BEFORE the decode: this one is a base64 JSON
      // object, so an unbounded cursor is an unbounded `JSON.parse` as well as an unbounded
      // decode. Its eight fields are a version, a seq, a date, a uuid, a count, a phase and the
      // draft keyset's own date and uuid — comfortably inside {@link SNAPSHOT_CURSOR_MAX_CHARS}.
      if (cursor.length > SNAPSHOT_CURSOR_MAX_CHARS) throw new Error("cursor too long");
      const raw: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (typeof raw !== "object" || raw === null) throw new Error("not an object");
      const { v, s, d, i, n, p, da, di, g, f, t, r } = raw as Record<string, unknown>;
      if (v !== SNAPSHOT_CURSOR_VERSION) throw new Error("unknown cursor version");
      if (g !== undefined && (typeof g !== "number" || !Number.isSafeInteger(g) || g < 0)) {
        throw new Error("bad store run");
      }
      const generation = g === undefined ? null : g as number;
      // The digit count bounds the PARSE (`BigInt` accepts a three-hundred-digit string happily,
      // which then reaches `Number(asOfSeq)` as `Infinity`) and the RANGE bounds the value — a
      // `change_log` seq is a `bigserial`, and nineteen digits reaches past what one can hold.
      // The other two numeric fields get the same treatment below: a cursor small enough to pass
      // the wire ceiling can still carry values no clock or counter could produce.
      if (typeof s !== "string" || !/^\d{1,19}$/.test(s) || BigInt(s) > MAX_BIGSERIAL) {
        throw new Error("bad asOfSeq");
      }
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_EMITTED) {
        throw new Error("bad emitted count");
      }
      if (p !== undefined && p !== "tail" && p !== "drafts" && p !== "calendar") throw new Error("bad phase");
      if (p === "calendar") return this.decodeCalendarCursor(BigInt(s), generation, n, { d, i, da, di, f, t, r });
      // THE DRAFT KEYSET, both halves or neither: one half alone is a position nothing can
      // resume from, and reading it as absent would silently declare the drafts finished.
      // Same range rules as the message keyset below, for the same reason.
      if ((da === undefined) !== (di === undefined)) throw new Error("half a draft keyset");
      if (di !== undefined && !isUuid(di)) throw new Error("bad draft keyset id");
      if (da !== undefined
          && (typeof da !== "number" || !Number.isFinite(da) || da > MAX_EPOCH_MS || da < MIN_EPOCH_MS)) {
        throw new Error("bad draft keyset date");
      }
      const draft = da === undefined
        ? undefined
        : { draft: { updatedAt: da as number, id: di as string } };
      if (p === "drafts") {
        // A drafts-phase cursor has no message keyset to carry and cannot be resumed without a
        // draft position — either shape is a cursor this service never issued.
        if (d !== undefined || i !== undefined) throw new Error("a drafts cursor with a message keyset");
        if (draft === undefined) throw new Error("a drafts cursor with no draft keyset");
        return { asOfSeq: BigInt(s), generation, emitted: n, phase: "drafts", ...draft };
      }
      // A UUID, not merely a non-empty string: `i` is bound against `messages.id` (and its
      // siblings) further down, so `{"i":"x"}` in a hand-built cursor reached Postgres as 22P02 —
      // a 500 for a value this function had already claimed to validate. Every other field here
      // is shape-checked; this one said "not empty" and meant it.
      if (!isUuid(i)) throw new Error("bad keyset id");
      // `Date`'s own range, not merely "finite": `1e308` is a finite number and not a date, and
      // it reaches a `timestamptz` comparison as one.
      if (typeof d !== "number" || !Number.isFinite(d) || d > MAX_EPOCH_MS || d < MIN_EPOCH_MS) {
        throw new Error("bad keyset date");
      }
      return {
        asOfSeq: BigInt(s), generation, date: d, id: i, emitted: n,
        ...(p === "tail" ? { phase: "tail" as const } : {}),
        ...draft,
      };
    } catch {
      throw new ServiceError(
        "cursor_expired", 410,
        "snapshot cursor is malformed or expired; restart the snapshot with no cursor",
      );
    }
  }

  /**
   * The calendar phase's cursor, by the same rules as the mail shapes: the event keyset and the
   * span each whole or absent, every number inside what the column holds, and no draft keyset.
   * A later page always carries its span; only the phase's first page may leave it to the window.
   * Throws plain errors, which {@link decodeSnapshotCursor} answers 410.
   */
  private decodeCalendarCursor(
    asOfSeq: bigint, generation: number | null, emitted: number,
    raw: { d: unknown; i: unknown; da: unknown; di: unknown; f: unknown; t: unknown; r: unknown },
  ): CalendarSnapshotCursor {
    const { d, i, da, di, f, t, r } = raw;
    const instant = (x: unknown): x is number =>
      typeof x === "number" && Number.isFinite(x) && x <= MAX_EPOCH_MS && x >= MIN_EPOCH_MS;
    if (da !== undefined || di !== undefined) throw new Error("a calendar cursor with a draft keyset");
    if ((d === undefined) !== (i === undefined)) throw new Error("half an event keyset");
    if ((f === undefined) !== (t === undefined)) throw new Error("half a span");
    if (i !== undefined && (!isUuid(i) || !instant(d))) throw new Error("bad event keyset");
    if (f !== undefined && (!instant(f) || !instant(t) || f >= t || t - f > SNAPSHOT_CALENDAR_SPAN_MAX_MS)) {
      throw new Error("bad span");
    }
    if (i !== undefined && f === undefined) throw new Error("an event keyset with no span");
    if (r !== undefined && (!instant(r) || f === undefined)) throw new Error("bad calendar rank time");
    return {
      asOfSeq, generation, emitted, phase: "calendar",
      ...(i !== undefined ? { event: { startsAtMs: d as number, id: i as string } } : {}),
      ...(f !== undefined ? { span: { fromMs: f as number, toMs: t as number } } : {}),
      ...(r !== undefined ? { rankAt: r as number } : {}),
    };
  }

  /**
   * THE ACCOUNT'S HIGH-WATER **COMMITTED** SEQ — the whole gap-free delta contract. A snapshot
   * reporting `asOfSeq = N` must have seen everything ≤ N: the client never asks again, so a
   * missed row is missing for ever. `seqBounds`' `max` IS that value — `max(change_log.seq)`,
   * never below the retention floor, so a snapshot's own cursor is never 410'd as pruned. Rows
   * become visible in seq order (`allocateSeqRange` holds the counter row lock to COMMIT); the
   * counter (`next_seq`) is NOT the source, it can sit above the log after a restore. NO LOCK
   * HERE. MUST RUN BEFORE ANY ENTITY IS READ — after, the projection can be older than its
   * cursor (`sync-snapshot-seq.pg.test.ts` drives the race on real Postgres).
   */
  private async highWaterSeq(db: Db, accountId: string): Promise<bigint> {
    return (await seqBounds(db, accountId)).max ?? 0n;
  }

  async getChanges(ctx: ServiceContext, opts: GetChangesOptions = {}): Promise<SyncResponse> {
    if (opts.calendarOnly) {
      if (!opts.calendar) throw new ServiceError("not_found", 404, "calendar sync is unavailable");
      opts = { ...opts, types: [...CALENDAR_ONLY_TYPES] };
    }
    const { db, accountId } = ctx;
    const limit = clampPageLimit(opts.limit, DEFAULT_LIMIT, MAX_LIMIT);

    // since omitted / "0" ⇒ bootstrap (full replay from seq 0).
    const storeGeneration = ctx.storeGeneration ?? null;
    const parsed = opts.since && opts.since !== "0" ? this.decodeCursor(opts.since) : null;
    /* BEFORE EVERY OTHER QUESTION, because every other question is about a log this cursor may
       not belong to: a seq compared against the bounds of the wrong run is a comparison of two
       unrelated numbers. See {@link assertSameStoreRun}. */
    if (parsed !== null) this.assertSameStoreRun(parsed.generation, storeGeneration);
    const sinceSeq = parsed?.seq ?? 0n;

    // BOTH ENDS OF THE CURSOR WINDOW, FROM ONE READ. A resuming cursor must name a point INSIDE
    // this account's log; two ways out, and only the first used to be checked. BELOW the floor —
    // the changes are pruned. ABOVE the ceiling — a seq the account never issued: `seq > since`
    // matches nothing FOREVER, a 200 with an empty delta on every poll, every optimistic edit
    // appearing to revert (measured live: a mirror at seq 2173 against a log max of 1684). Both
    // answer 410 `cursor_expired` → re-snapshot. RACE POSTURE: tolerate in the safe direction — a
    // change committing in between only RAISES `max`, so the worst case is one extra empty 200; a
    // FALSE 410 needs `max(seq)` to move backwards, which only account erasure does. `sinceSeq
    // === 0n` skips all of it — an empty log has no ceiling.
    let horizonSeq: bigint | null = null;
    /** The retention floor, read on EVERY path: the resuming arm needs it for the 410, and the
     *  bootstrap arm needs it to TAG the sub-floor page cursors it hands out (see below). */
    let prunedThrough = 0n;
    if (sinceSeq > 0n) {
      const { min: minSeq, max: maxSeq, prunedThrough: floor } = await seqBounds(db, accountId);
      prunedThrough = floor;
      // THE RETENTION FLOOR (mail 0122), the authoritative one: the pass compacts below
      // `pruned_through_seq` — tombstones included — while RETAINING each live entity's first
      // row, so `min` stays low and only this explicit floor can see the gap. A cursor AT the
      // floor is fine; below it, rows it never saw are gone — EXCEPT a cursor whose floor TAG is
      // at or above the current floor, which is a post-prune bootstrap mid-replay over the
      // retained sub-floor rows: each consumed row was materialized at serve time, and under an
      // unmoved floor the compactor deletes nothing such a replay needs ({@link SyncCursor.floor}).
      // The `min` check stays as the belt for the shapes that empty the log outright;
      // raised-before-delete keeps the race one-sided (an empty 200 becomes the NEXT poll's 410,
      // never a gap).
      const bootstrapUnderCurrentFloor = parsed?.floor != null && parsed.floor >= prunedThrough;
      if (prunedThrough > 0n && sinceSeq < prunedThrough && !bootstrapUnderCurrentFloor) {
        throw new ServiceError(
          "cursor_expired", 410,
          "sync cursor is older than the retention horizon; re-bootstrap with since=0",
        );
      }
      if (minSeq != null && minSeq > sinceSeq + 1n) {
        throw new ServiceError(
          "cursor_expired", 410,
          "sync cursor is older than the retention horizon; re-bootstrap with since=0",
        );
      }
      if (maxSeq == null || sinceSeq > maxSeq) {
        throw new ServiceError(
          "cursor_expired", 410,
          "sync cursor is ahead of this account's change log; re-bootstrap with since=0",
        );
      }
      /* A CURSOR THAT IS ALREADY THE HORIZON IS ANSWERED HERE, out of the read the 410 checks
         just took — the rest of this function computes the same empty answer from it, since
         `seq > since` matches nothing. An IDENTITY, not a 304: the answer is a function of the
         rows above the cursor and there are none. It is exact because no row at or below
         `maxSeq` can become visible afterwards — `allocateSeqRange` refuses a handle outside a
         transaction and its counter UPDATE holds that row's lock to commit, so allocation order
         is commit order, which a Postgres test drives with two overlapping writers. */
      if (sinceSeq === maxSeq) {
        return {
          changes: { creates: [], updates: [], moves: [], deletes: [] },
          cursor: this.encodeCursor(sinceSeq, storeGeneration),
          hasMore: false,
          serverTime: ctx.now().toISOString(),
        };
      }
      horizonSeq = maxSeq;
    } else if (opts.calendarOnly) {
      // The calendar bootstrap needs BOTH ends: the floor to tag page cursors and the horizon to
      // acknowledge mail-only progress. `seqBounds` carries the floor as a scalar subquery, so
      // one read answers both — the pair of helpers read the same row twice.
      const bounds = await seqBounds(db, accountId);
      prunedThrough = bounds.prunedThrough;
      horizonSeq = bounds.max ?? 0n;
    } else {
      // The bootstrap replay pages through the compacted region, so its outgoing cursors need
      // the floor tag from page one — one PK-row read, never the aggregate.
      prunedThrough = await prunedThroughSeq(db, accountId);
    }

    const filters = [eq(changeLog.accountId, accountId), gt(changeLog.seq, sinceSeq)];
    if (opts.types && opts.types.length > 0) {
      filters.push(inArray(changeLog.entityType, opts.types));
    }

    // THE BACKLOG DIET: a stale cursor is served COALESCED pages. The span is exact, read from
    // the bounds the 410 checks fetched — zero added queries decide the mode. The page: scan
    // `COALESCE_SCAN_WINDOW` rows in seq order, keep the LATEST change per entity, emit in
    // FIRST-APPEARANCE order, cut at `limit`; every emitted row flows through the SAME
    // materialize pipeline. FIRST-APPEARANCE, NOT LATEST-SEQ: the desktop mirror FK-guards its
    // applies assuming a parent's create carries a lower seq; latest-seq order could emit
    // STATE-then-MESSAGE and a page cut between them skips the state for ever. THE CURSOR STAYS
    // HONEST: the page is fetched with ONE LOOKAHEAD entity, and a CUT page's cursor is that
    // entity's first-seq MINUS ONE — the lookahead keeps a cut page's cursor MOVING. No lookahead
    // ⇒ the window was consumed and the cursor advances to its max seq.
    const span = horizonSeq !== null && sinceSeq > 0n ? horizonSeq - sinceSeq : 0n;
    const coalesced = span > BigInt(STALE_COALESCE_SPAN);

    let rows: (typeof changeLog.$inferSelect)[];
    /** Coalesced mode only: the lookahead entity's first-seq − 1, `null` ⇒ window consumed. */
    let coalescedCutCursor: bigint | null = null;
    /** Coalesced mode only: each emitted row's entity's first seq in the window, by position. */
    let firstSeqs: bigint[] = [];
    if (coalesced) {
      // scoped-by: `filters` above leads with eq(changeLog.accountId, accountId)
      const spanRows = db.$with("span").as(
        db.select()
          .from(changeLog)
          .where(and(...filters))
          .orderBy(asc(changeLog.seq))
          .limit(COALESCE_SCAN_WINDOW),
      );
      // scoped-by: spanRows is the account-filtered CTE defined just above
      const pageEntities = db.$with("page_entities").as(
        db.select({
          entityType: spanRows.entityType,
          entityId: spanRows.entityId,
          firstSeq: sql<string>`min(${spanRows.seq})`.as("first_seq"),
          lastSeq: sql<string>`max(${spanRows.seq})`.as("last_seq"),
        })
          .from(spanRows)
          .groupBy(spanRows.entityType, spanRows.entityId)
          .orderBy(sql`min(${spanRows.seq})`)
          .limit(limit + 1), // the lookahead — see the cursor argument above
      );
      const joined = await db.with(spanRows, pageEntities)
        .select({
          accountId: spanRows.accountId,
          seq: spanRows.seq,
          entityType: spanRows.entityType,
          entityId: spanRows.entityId,
          op: spanRows.op,
          meta: spanRows.meta,
          createdAt: spanRows.createdAt,
          firstSeq: pageEntities.firstSeq,
        })
        .from(spanRows)
        .innerJoin(pageEntities, and(
          eq(spanRows.entityType, pageEntities.entityType),
          eq(spanRows.entityId, pageEntities.entityId),
          eq(spanRows.seq, sql`${pageEntities.lastSeq}`),
        ))
        .orderBy(sql`${pageEntities.firstSeq}`);
      const lookahead = joined.length > limit ? joined[limit] : undefined;
      coalescedCutCursor = lookahead === undefined ? null : BigInt(lookahead.firstSeq) - 1n;
      firstSeqs = joined.slice(0, limit).map((r) => BigInt(r.firstSeq));
      rows = joined.slice(0, limit).map(({ firstSeq: _first, ...row }) => row);
    } else {
      // scoped-by: `filters` above leads with eq(changeLog.accountId, accountId)
      rows = await db
        .select()
        .from(changeLog)
        .where(and(...filters))
        .orderBy(asc(changeLog.seq))
        .limit(limit);
    }

    const creates: SyncChange[] = [];
    const updates: SyncChange[] = [];
    const moves: SyncChange[] = [];
    const deletes: SyncChange[] = [];

    /**
     * PREFETCH THE PAGE'S MESSAGES IN THREE QUERIES, before the loop. The loop used to call
     * `materialize()` per row — three sequential round trips per message, 1,500 at the 500-row
     * default, enough to run past the function timeout: `/sync` returned nothing and every view
     * rendered empty. `message` AND `thread` are prefetched because they appear in volume (ingest
     * records a thread change beside nearly every message create); `materializeThread` measured
     * in the tens of seconds for a page of hundreds against a remote database. The other six
     * types stay per-row, which is correct and rare. Both batch readers apply the same
     * `accountId` predicate the per-row calls did — this changes cost and nothing else.
     */
    const idsOf = (t: EntityType): string[] =>
      rows.filter((r) => r.entityType === t && r.op !== "delete").map((r) => r.entityId);

    /**
     * `folder` JOINS THE PREFETCH — measured, like the two above. Folder changes arrive in
     * ACCOUNT-WIDE BURSTS: the "Use folders" toggle writes one create per user folder in one
     * transaction, so the first page an enabling account drains is nothing but folder creates —
     * 527 on the first production mailbox this shipped to. The per-row path priced that at ~1,000
     * serial round trips — measured 30.7 s for a 400-row page against a 60 s budget — so the rail
     * stayed empty while the account watched its own switch do nothing. Batched, the page costs
     * TWO queries flat: one flag read, one `userFoldersByIds`. Same scoping, same
     * null-means-tombstone semantics.
     */
    const folderIds = idsOf("folder");

    /**
     * THE REMAINING SMALL-STATE TYPES JOIN THE PREFETCH — measured, like the three above. A
     * backlog page is not only mail: triage from another device is `message_state` rows,
     * composing is `draft` rows, screening is `rule` rows — each cost a sequential round trip
     * (~18 ms on the live serverless path; a 500-row page carrying 38 such rows spent ~680 ms of
     * its 1,084 ms p50 in the loop, and a page carrying hundreds was the measured p90 at 1,939
     * ms). One `inArray` per type PRESENT on the page; absent types cost nothing; the projection
     * functions are shared with the per-id readers so the paths cannot drift. `settings` is
     * memoized rather than batched: one row per account, every change row names the same id.
     */
    /* AND THEY RUN TOGETHER: each reads the page's own ids and nothing another returns — the one
       ordering is the folder flag gating the folder read, inside its own task — so a mixed page
       pays the slowest of them instead of their sum, PREFETCH_CONCURRENCY at a time. */
    const [
      prefetched, prefetchedThreads, prefetchedFolders, prefetchedStates, prefetchedDecisions,
      prefetchedApprovals, prefetchedRules, prefetchedDrafts, prefetchedTags,
    ] = await atMost(PREFETCH_CONCURRENCY, [
      () => materializeMessages(db, accountId, idsOf("message")),
      () => materializeThreads(db, accountId, idsOf("thread")),
      async () => folderIds.length > 0 && await foldersEnabled(db, accountId)
        ? userFoldersByIds(db, accountId, folderIds)
        : new Map<string, UserFolderRow>(),
      () => materializeMessageStates(db, accountId, idsOf("message_state")),
      () => materializeRoutingDecisions(db, accountId, idsOf("routing_decision")),
      () => materializeApprovals(db, accountId, idsOf("approval")),
      () => materializeRules(db, accountId, idsOf("rule")),
      () => materializeDrafts(db, accountId, idsOf("draft")),
      () => materializeTags(db, accountId, idsOf("tag")),
    ] as const);
    const settingsMemo = new Map<string, unknown | null>();
    /* The account's switch, read at most once a page and only by a page that asks: one holding a
       calendar change, or a settings change on a server that keeps a calendar. */
    const port = opts.calendar;
    let enabledAtRead: Promise<Date | null> | undefined;
    const enabledAt = (): Promise<Date | null> => (enabledAtRead ??= port!.enabledAt(db, accountId));

    /* THE CALENDAR'S ROWS, behind their gate ({@link servesCalendar}): built in one call per kind
       present, or skipped whole. A page without one asks nothing. */
    const calendarRows = rows.filter((r) => isCalendarRecordKind(r.entityType));
    const calendarPort = calendarRows.length === 0
      ? null
      : await servesCalendar(port, opts.types, enabledAt);
    const builtCalendar = new Map<CalendarRecordKind, ReadonlyMap<string, unknown>>();
    if (calendarPort !== null) {
      const liveIds = new Map<CalendarRecordKind, string[]>();
      for (const r of calendarRows) {
        if (r.op === "delete") continue;
        const kind = r.entityType as CalendarRecordKind;
        const ids = liveIds.get(kind) ?? [];
        ids.push(r.entityId);
        liveIds.set(kind, ids);
      }
      for (const [kind, ids] of liveIds) {
        builtCalendar.set(kind, opts.calendarFacts === true
          ? await calendarPort.build(db, accountId, kind, ids, { facts: true })
          : await calendarPort.build(db, accountId, kind, ids));
      }
    }

    const profiles = new Map<string, unknown>();
    const suggestions = new Map<string, unknown>();
    const prefetched2 = new Map<EntityType, Map<string, unknown>>([
      ["message_state", prefetchedStates],
      ["routing_decision", prefetchedDecisions],
      ["approval", prefetchedApprovals],
      ["rule", prefetchedRules],
      ["draft", prefetchedDrafts],
      ["tag", prefetchedTags],
    ]);

    /* Read once per page: catching up after several organizer changes used to re-read the same
       suggestion or mailbox per log row. Local to this page; a null answer is a read too. */
    const readOnce = async (map: Map<string, unknown>, id: string, load: () => Promise<unknown>) => {
      if (!map.has(id)) map.set(id, await load());
      return map.get(id) ?? null;
    };

    /**
     * THE SNAPSHOT'S BYTE BOUND, ON THE DELTA TOO. Rows alone let one page of large drafts pass
     * the frame the local transport refuses whole. Every change is charged; the first row the
     * budget does not admit ends the page, and the cursor resumes AT that row. The first row
     * always rides, so the walk advances; a draft heavier than any page is withheld exactly as
     * the snapshot withholds it, which is what keeps that first row inside the frame.
     */
    const budget = new PageByteBudget(PAGE_MAX_ROW_BYTES);
    let carried = 0;
    /** The position of the first row this page did not carry, `null` ⇒ the bytes cut nothing. */
    let cutAt: number | null = null;
    const carry = (bucket: SyncChange[], at: number, change: SyncChange): boolean => {
      let bytes = weighChange(change);
      if (change.type === "draft" && change.entity !== undefined && bytes > DRAFT_ROW_MAX_BYTES) {
        change = { ...change, entity: draftRowWithheldDTO(change.entity as DraftDTO) };
        bytes = weighChange(change);
      }
      if (carried > 0 && !budget.admits(bytes)) {
        cutAt = at;
        return false;
      }
      budget.charge(bytes);
      bucket.push(change);
      carried += 1;
      return true;
    };

    for (const [at, row] of rows.entries()) {
      const type = row.entityType as EntityType;
      const id = row.entityId;
      const seq = Number(row.seq);
      const op = row.op as ChangeOp;

      // Not this request's, or not this account's yet: neither built, sent nor a deletion. The
      // cursor still moves past it, which is the point: a client that may not read it never will.
      if (isCalendarRecordKind(type) && calendarPort === null) continue;

      if (op === "delete") {
        if (!carry(deletes, at, { type, op: "delete", id, seq, updatedAt: row.createdAt.toISOString() })) break;
        continue;
      }

      // Re-materialize the live entity. If it is gone, emit a delete tombstone
      // instead — regardless of the original op. A message or thread absent from its
      // prefetch is absent for the same reason the per-row call returned null.
      const batched = prefetched2.get(type);
      const entity = isCalendarRecordKind(type)
        ? (builtCalendar.get(type)?.get(id) ?? null)
        : type === "message"
          ? (prefetched.get(id) ?? null)
          : type === "thread"
            ? (prefetchedThreads.get(id) ?? null)
            : type === "folder"
              ? (() => { const f = prefetchedFolders.get(id); return f ? folderRowToDTO(f) : null; })()
              : batched
                ? (batched.get(id) ?? null)
                : type === "settings"
                  ? await (async () => {
                    if (!settingsMemo.has(id)) {
                      if (opts.calendarOnly) {
                        settingsMemo.set(id, { accountId, calendarEnabledAt: (await enabledAt())?.toISOString() ?? null });
                      } else {
                        const settings = await materializeSettings(db, accountId, id);
                        settingsMemo.set(id, withHostedAction(withHeldDevices(
                          withCalendarSwitch(settings, settings !== null && port ? await enabledAt() : undefined), opts.devices, accountId,
                        ), opts.hostedAction, accountId));
                      }
                    }
                    return settingsMemo.get(id) ?? null;
                  })()
                  : type === "screener_suggestion"
                    ? await readOnce(suggestions, id, () => materializeScreenerSuggestion(db, accountId, id))
                    : type === "mailbox_profile"
                      ? await readOnce(profiles, id, () => materialize(db, accountId, type, id))
                      : await materialize(db, accountId, type, id);
      if (entity === null) {
        if (!carry(deletes, at, { type, op: "delete", id, seq, updatedAt: row.createdAt.toISOString() })) break;
        continue;
      }

      const updatedAt = (entity as { updatedAt?: string }).updatedAt ?? row.createdAt.toISOString();
      const change: SyncChange = { type, op, id, seq, updatedAt, entity: opts.calendarOnly ? calendarOnlyEntity(type, entity) : entity };

      let bucket = updates;
      if (op === "move") {
        const meta = (row.meta as { from: Folder | null; to: Folder } | null) ?? null;
        if (meta) change.move = meta;
        bucket = moves;
      } else if (op === "create") {
        bucket = creates;
      }
      if (!carry(bucket, at, change)) break;
    }

    // cursor and hasMore, per mode. Plain page: cursor = max seq actually returned (unchanged
    // when empty); a full page means "maybe more". Coalesced, CUT (a lookahead entity exists):
    // cursor = that unemitted entity's first-seq − 1, and there is trivially more. Coalesced,
    // WINDOW CONSUMED: every scanned entity was emitted, so the cursor advances to the window's
    // own max seq, and "more?" is that cursor against the horizon this request read for its 410
    // checks — fullness says nothing here, since a window can dedup to fewer than `limit` rows
    // while thousands remain beyond it. The `rows.length > 0` guard keeps a types-filtered window
    // that matched nothing from answering an unchanged cursor with `hasMore: true`, which a drain
    // loop would spin on for ever.
    let cursorSeq: bigint;
    let hasMore: boolean;
    const cut = cutAt as number | null;
    if (cut !== null) {
      // THE BYTES ENDED THE PAGE: resume AT the row they refused — its seq on a plain page, its
      // entity's first seq on a coalesced one (the lookahead's rule, one entity earlier).
      cursorSeq = (coalesced ? firstSeqs[cut]! : rows[cut]!.seq) - 1n;
      hasMore = true;
    } else if (!coalesced) {
      cursorSeq = rows.length > 0 ? rows[rows.length - 1]!.seq : sinceSeq;
      hasMore = rows.length === limit;
    } else if (rows.length === 0) {
      cursorSeq = sinceSeq;
      hasMore = false;
    } else if (coalescedCutCursor !== null) {
      cursorSeq = coalescedCutCursor;
      hasMore = true;
    } else {
      cursorSeq = rows.reduce((m, r) => (r.seq > m ? r.seq : m), 0n);
      hasMore = horizonSeq !== null && cursorSeq < horizonSeq;
    }

    // With all eligible rows consumed, the account's mail-only advances can be acknowledged too.
    if (opts.calendarOnly && !hasMore && horizonSeq !== null && horizonSeq > cursorSeq) cursorSeq = horizonSeq;
    // A concurrent compaction can drop a calendar deletion between the bounds and the row read.
    if (opts.calendarOnly && sinceSeq > 0n && cursorSeq > sinceSeq) {
      const nowPrunedThrough = await prunedThroughSeq(db, accountId);
      if (nowPrunedThrough > sinceSeq && nowPrunedThrough > (parsed?.floor ?? 0n)) {
        throw new ServiceError("cursor_expired", 410, "sync cursor is older than the retention horizon");
      }
    }

    return {
      changes: { creates, updates, moves, deletes },
      // A cursor still below the retention floor is a replay over the compacted region — tag it
      // with the floor it is valid under, so the NEXT page is admitted rather than 410'd (see
      // {@link SyncCursor.floor}); at or above the floor the cursor is the plain shape it always was.
      cursor: this.encodeCursor(cursorSeq, storeGeneration, cursorSeq < prunedThrough ? prunedThrough : null),
      hasMore,
      serverTime: ctx.now().toISOString(),
    };
  }

  /**
   * `GET /sync/snapshot` — THE BOOTSTRAP READER. A first-run client used to replay `change_log`
   * from seq 0 — history rather than state; this reads the LIVE TABLES, so the cost is the size of
   * the mailbox. Page 1 carries the live small state — every rule and tag, unpaged, and `folder`
   * while the flag is on — plus the newest page of messages. EVERY page carries the THREADS its own
   * messages name, their child rows, and the next {@link SNAPSHOT_DRAFT_PAGE} drafts. Three phases:
   * the message window (`SNAPSHOT_WINDOW` — two floors and a ceiling), then a TAIL carrying the
   * messages below it that own a tag, a PARK, a pending approval or a pending routing decision —
   * otherwise unreachable — then drafts outliving both. Every row is `op:"create"` at
   * `seq = asOfSeq`.
   */
  async getSnapshot(ctx: ServiceContext, opts: GetSnapshotOptions = {}): Promise<SnapshotResponse> {
    if (opts.calendarOnly) {
      if (!opts.calendar) throw new ServiceError("not_found", 404, "calendar sync is unavailable");
      opts = { ...opts, types: CALENDAR_ONLY_TYPES };
    }
    const { db, accountId } = ctx;
    const limit = clampPageLimit(opts.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const cursor = opts.cursor && opts.cursor !== "" ? this.decodeSnapshotCursor(opts.cursor) : null;
    const gen = ctx.storeGeneration ?? null;
    /* A PAGE CURSOR OF ANOTHER RUN IS REFUSED, and one naming no run where the store has one is
       too: its `asOfSeq` counts a log that may have lost rows since. Unlike the delta's first-run
       admission, a restarted walk costs one bootstrap, so no cursor is admitted on a guess. */
    if (cursor !== null && cursor.generation !== gen) {
      throw new ServiceError(
        "cursor_expired", 410,
        "snapshot cursor belongs to another run of this store; restart the snapshot with no cursor",
      );
    }
    /* THE CALENDAR'S PHASE EXISTS ONLY WHERE A COMPOSITION KEEPS A CALENDAR. Elsewhere its cursor is
       a word this build does not serve, refused as an unknown phase always was. */
    const port = opts.calendar;
    if (opts.calendarOnly && cursor !== null && cursor.phase !== "calendar") {
      throw new ServiceError("cursor_expired", 410, "the calendar snapshot requires a calendar cursor");
    }
    if (cursor !== null && cursor.phase === "calendar" && port === undefined) {
      throw new ServiceError(
        "cursor_expired", 410,
        "snapshot cursor names a phase this server does not serve; restart the snapshot with no cursor",
      );
    }
    // TAIL-ONLY: page 1 of a walk that starts IN the tail. Only ever true on page 1; later pages
    // carry `phase: "tail"` in the cursor itself. The route decides the vocabulary at the read
    // (where `input-bounds-census` asks for it).
    const tailOnly = cursor === null && opts.phase === "tail";

    // THE GAP-FREE SEQ IS FIXED BEFORE ANY ENTITY READ. See `highWaterSeq` for what depends on
    // this line
    // running first and nothing depending on it running at all if a cursor already fixed the point.
    const asOfSeq = cursor ? cursor.asOfSeq : await this.highWaterSeq(db, accountId);
    const seq = Number(asOfSeq);

    /* The account's switch, read at most once a page: by the settings record on page 1 and by the
       gate where the calendar's phase would begin or goes on. */
    let enabledAtRead: Promise<Date | null> | undefined;
    const enabledAt = (): Promise<Date | null> => (enabledAtRead ??= port!.enabledAt(db, accountId));
    const servedCalendar = () => servesCalendar(port, opts.types, async () => {
      const at = await enabledAt();
      return opts.calendarReadFor === undefined || at?.toISOString() === opts.calendarReadFor ? at : null;
    });

    // THE CALENDAR'S PHASE: a page of it, or the phase alone (`?phase=calendar`, page 1), which is
    // named once like `tailOnly`: the mail's page 1 stays the one `cursor === null` block.
    const calendarOnly = cursor === null && (opts.calendarOnly || opts.phase === "calendar") && port !== undefined;
    if (cursor !== null && cursor.phase === "calendar") {
      return this.calendarSnapshotPage(ctx, { served: await servedCalendar(), cursor, span: null, asOfSeq, gen, limit, excludeSuggestions: opts.calendarOnly === true, facts: opts.calendarFacts === true });
    }
    if (calendarOnly) {
      const served = await servedCalendar();
      const page = await this.calendarSnapshotPage(ctx, {
        served, cursor: null, span: opts.span ?? null, asOfSeq, gen, limit, excludeSuggestions: opts.calendarOnly === true,
        facts: opts.calendarFacts === true,
      });
      if (opts.calendarOnly) {
        page.changes.unshift({
          type: "settings", id: accountId, op: "create", seq, updatedAt: ctx.now().toISOString(),
          entity: { accountId, calendarEnabledAt: (await enabledAt())?.toISOString() ?? null },
        });
      }
      return page;
    }
    /** Where the mail's walk would end: the calendar's phase begins, for a request it serves. */
    const calendarNext = async (): Promise<{ nextCursor: string; calendarWindow: CalendarWindow } | null> => {
      const served = await servedCalendar();
      return served === null ? null : {
        nextCursor: this.encodeSnapshotCursor({ asOfSeq, generation: gen, emitted: 0, phase: "calendar" }),
        calendarWindow: served.window,
      };
    };

    const changes: SyncChange[] = [];
    /**
     * ONE BUDGET FOR THE WHOLE PAGE, IN THE UNIT THE TRANSPORT REFUSES ON. Rows were the only
     * bound and the encoder counts bytes, so a page correct by every row rule could not be
     * delivered at all — the frame is refused, the stdio host answers `sidecar_failed`, and the
     * bootstrap never completes. Every emission below is charged, and the two PAGED phases stop
     * on it. See `sync-page-byte-budget.ts` for where the number comes from.
     */
    const budget = new PageByteBudget(PAGE_MAX_ROW_BYTES);
    const changeOf = (type: EntityType, id: string, entity: unknown, updatedAt: string): SyncChange =>
      ({ type, op: "create", id, seq, updatedAt, entity });
    /** Emit and charge. Page-1 live state and a message's own children go through here: they are
     *  mandatory, so they are counted rather than refused. */
    const emit = (type: EntityType, id: string, entity: unknown, updatedAt: string): void => {
      const change = changeOf(type, id, entity, updatedAt);
      budget.charge(weighChange(change));
      changes.push(change);
    };

    if (cursor === null && !tailOnly) {
      // ── Page 1: the live state, one query per type, projected by the SAME functions the
      //    per-row `materialize` path uses. The entity id is the ROW id in every case — a
      //    `message_state` DTO carries `messageId` and not its own, and the client keys on the
      //    change's id, which is what the delta's `change_log.entity_id` holds.
      const ruleRows = await db.select().from(rules).where(eq(rules.accountId, accountId));
      const actWrote = await rulesTheActWrote(bridgeTx(db), accountId, ruleRows);
      for (const r of ruleRows) emit("rule", r.id, ruleRowToDTO(r, actWrote.has(r.id)), r.updatedAt.toISOString());

      // AND THE ARRANGEMENT THEY STAND IN FOR on every mailbox this install only reads: the
      // organizer's rules out of the cached document, one entity per mailbox, beside the local
      // rows a client judges every other mailbox by.
      for (const row of await mailboxProfileRows(db, accountId)) {
        const profile = mailboxProfileRowToDTO(row);
        if (profile !== null) emit("mailbox_profile", profile.mailboxId, profile, profile.updatedAt);
      }

      // AN APPROVAL WITH NO MESSAGE has no page to ride with, so it stays here — under the page
      // limit, which is the whole point. `kind` admits later message-less kinds (`draft_send`,
      // `workflow_action`); `routing` is the only one that exists and it always names a message,
      // so this read is dormant rather than dead.
      const orphanApprovals = await db.select().from(approvals).where(and(
        eq(approvals.accountId, accountId),
        isNull(approvals.messageId),
      )).limit(limit);
      for (const a of orphanApprovals) {
        emit("approval", a.id, approvalRowToDTO(a), a.updatedAt.toISOString());
      }

      // TAGS ARE LIVE STATE, IN FULL, AND ON PAGE 1. A tag is identity — a name and a hue — and
      // the client renders its rail by filtering the tag list against each message's `labels`.
      // Ship a tag late and the rail boots EMPTY while messages already carry ids pointing into
      // it, which reads as "my tags are gone" rather than as "still loading". The set is small
      // and bounded by what a person typed, so there is nothing to page.
      const tagRows = await db.select().from(tags).where(eq(tags.accountId, accountId));
      for (const t of tagRows) emit("tag", t.id, tagRowToDTO(t), t.updatedAt.toISOString());

      // THE MAILBOX'S OWN FOLDERS — live state, in full, on page 1, and ONLY while "Use
      // folders" is on (see the header). Post-exclusion by construction: `listUserFolders`
      // never answers the organized six, the Sent folder or the ohmail namespace.
      if (await foldersEnabled(db, accountId)) {
        for (const f of await listUserFolders(db, accountId)) {
          emit("folder", f.id, folderRowToDTO(f), f.updatedAt.toISOString());
        }
      }

      // THE CALENDARS THEMSELVES, WITHOUT THEIR EVENTS: a letter's menu offers an event as soon as a calendar can take
      // it, and the calendar's own phase comes after all the mail. That phase brings these rows again, at this seq.
      const calendar = await servedCalendar();
      if (calendar !== null) {
        const now = ctx.now();
        const { lead } = await calendar.snapshotPage(db, accountId, {
          now, window: calendar.window, span: { fromMs: now.getTime(), toMs: now.getTime() }, after: null, limit: 0, excludeSuggestions: true,
        });
        for (const r of lead) emit(r.kind, r.id, r.entity, r.updatedAt);
      }

      // THE SETTINGS DOORBELL — one row, always, on page 1 (never null for the caller's own
      // account: a missing row materializes as the default-shaped DTO). Live state like the
      // tags above, and the row that closes the bootstrap race named below: a settings
      // write landing between a fresh mirror's boot `GET /consent` and this snapshot's
      // `asOfSeq` is BELOW the cursor this page commits, so the delta would never deliver it —
      // the tab held stale consent until the next settings write, however far away that was.
      // With the entity on page 1 the mirror's stamp starts at the row's own instant and the
      // client's re-ask covers the gap.
      const settings = withHostedAction(withHeldDevices(withCalendarSwitch(
        await materializeSettings(db, accountId, accountId), port ? await enabledAt() : undefined,
      ), opts.devices, accountId), opts.hostedAction, accountId);
      if (settings !== null) emit("settings", accountId, settings, settings.updatedAt);
    }

    // ── DRAFTS RIDE THE PAGES, newest first, keyset-paged on (updated_at desc, id desc) ───────
    //
    // Page 1 used to emit every draft row unpaged — the last such read, and the one carrying whole
    // composed messages. A keyset for the message window's reason: an OFFSET makes every page a
    // different consistent point, and a draft saved mid-bootstrap would shift the rest and skip one
    // for ever. `drafts_account_updated_idx` is that ordering.
    // ABSENT `cursor.draft` MEANS FINISHED — true of a cursor issued after exhausting them and of
    // one issued before the field existed, when page 1 emitted them all, so a bootstrap in flight
    // across a deploy neither restarts the set nor loses it. No cursor at all starts at the newest.
    const draftResume = cursor === null ? undefined : cursor.draft;
    const draftsDone = cursor !== null && cursor.draft === undefined;
    let draftNext: DraftKeyset | undefined;
    /**
     * Read the next drafts and emit what this page has room for, newest first.
     *
     * Runs LAST on a message page — after the walk, which stops a draft's width early so the
     * first row here always has somewhere to go. Two bounds, not one: the COUNT
     * (`SNAPSHOT_DRAFT_PAGE`) and the BYTES, and the walk stops at whichever it reaches first,
     * reporting the keyset it actually reached rather than the one it read.
     */
    const emitDrafts = async (): Promise<void> => {
      if (draftsDone) return;
      const draftKeyset = draftResume === undefined
        ? undefined
        : or(
          lt(drafts.updatedAt, new Date(draftResume.updatedAt)),
          and(eq(drafts.updatedAt, new Date(draftResume.updatedAt)), lt(drafts.id, draftResume.id)),
        );
      const draftRows = await db.select().from(drafts)
        .where(and(eq(drafts.accountId, accountId), ...(draftKeyset ? [draftKeyset] : [])))
        .orderBy(desc(drafts.updatedAt), desc(drafts.id))
        .limit(SNAPSHOT_DRAFT_PAGE);
      // AND NOT EVERY DRAFT'S BYTES: a stored body past `DRAFT_BODY_MAX_BYTES` arrives as `null`
      // with its reason and the client asks for it by id. The page bounds the COUNT; this bounds
      // what one row weighs, and the two ceilings are independent.
      let lastDraft: (typeof draftRows)[number] | undefined;
      const draftDtos = await withDraftFiles(db, accountId, draftRows.map(draftRowToSnapshotDTO));
      for (const [i, d] of draftRows.entries()) {
        let change = changeOf("draft", d.id, draftDtos[i]!, d.updatedAt.toISOString());
        let bytes = weighChange(change);
        // A ROW NO PAGE COULD EVER CARRY IS WITHHELD, NOT DROPPED AND NOT LEFT TO WEDGE THE WALK.
        // `body` has a ceiling and `html` a database CHECK; `rationale` and the recipient lists
        // have neither, so this is reachable while every documented limit holds. The withheld row
        // still lists, and `GET /drafts/:id` opens it.
        if (bytes > DRAFT_ROW_MAX_BYTES) {
          change = changeOf("draft", d.id, draftRowWithheldDTO(change.entity as DraftDTO), change.updatedAt);
          bytes = weighChange(change);
        }
        // THE FIRST DRAFT OF A PAGE ALWAYS RIDES — that is what makes the walk advance, and what
        // lets the keyset below always name a row. It cannot overshoot: the message phase held
        // `DRAFT_ROW_MAX_BYTES` back, and anything heavier than that was withheld one line up.
        if (lastDraft !== undefined && !budget.admits(bytes)) break;
        budget.charge(bytes);
        changes.push(change);
        lastDraft = d;
      }
      // A SHORT PAGE IS THE END. A full one may or may not be, and asking again for an empty page
      // is the price of not paying for a count on every page of every bootstrap. A page the BYTES
      // ended is never the end, however few rows it carried.
      const readThemAll = lastDraft !== undefined && lastDraft === draftRows[draftRows.length - 1];
      if (lastDraft !== undefined && (!readThemAll || draftRows.length === SNAPSHOT_DRAFT_PAGE)) {
        draftNext = { updatedAt: lastDraft.updatedAt.getTime(), id: lastDraft.id };
      }
    };

    if (cursor !== null && cursor.phase === "drafts") {
      // THE THIRD PHASE: the message walk and its tail are both finished and drafts are not. This
      // page carries drafts and nothing else — there is no message keyset left to walk, so the
      // whole budget is theirs.
      await emitDrafts();
      const calendarAfter = draftNext === undefined ? await calendarNext() : null;
      if (calendarAfter !== null) {
        return {
          asOfSeq: seq, changes, nextCursor: calendarAfter.nextCursor, window: SNAPSHOT_WINDOW,
          ...(gen === null ? {} : { storeGeneration: gen }), calendarWindow: calendarAfter.calendarWindow,
        };
      }
      return {
        asOfSeq: seq,
        changes,
        nextCursor: draftNext === undefined ? null : this.encodeSnapshotCursor({
          asOfSeq, generation: gen, emitted: cursor.emitted, phase: "drafts", draft: draftNext,
        }),
        window: SNAPSHOT_WINDOW,
      };
    }

    // ── The message window: newest ARRIVAL first, keyset-paged on (key desc, id desc) — the
    // arrival key every client sorts by (`arrival-key.ts`), so the window a mirror holds is the
    // newest by the order it shows, and a stale-dated arrival is inside it. The key is non-null
    // (undated at the epoch, past every dated row), so the predicate is one btree range.
    const arrivalKey = arrivalKeyOf(db);
    const keyset = cursor === null
      ? undefined
      : dialect(db).keysetBelow(arrivalKey, sql`${messages.id}`, new Date(cursor.date), cursor.id);

    // ── WHAT A MESSAGE BELOW THE WINDOW MUST OWN TO BE CARRIED ───────────────────────────────
    //
    // The tail is the SAME keyset walk resumed past the window, restricted to messages owning
    // something the client cannot do without, so its cost is bounded by how much mail owns one of
    // these rather than by the mailbox. A TAG, because a rail over mail the client lacks reads as
    // empty. A PARK, because the window is days over the ARRIVAL stamp and a message parked until
    // next month is one whose arrival says nothing about whether it is wanted. A PENDING approval
    // or routing decision, because those are actions somebody is waiting to take. Settled rows and
    // `none` parks are history, which is what the window is for. Every arm filters `account_id`
    // too, so a bug that let the two disagree fails closed rather than leaking into another
    // account's bootstrap.
    const inTail = cursor?.phase === "tail" || tailOnly;
    // Start from the retained ids. UNION carries a message once even if several records need it.
    // Drafts also carry their originals so a device can render a kept reply or forward.
    const repliedTo = inTail
      ? db.select({ id: drafts.inReplyToMessageId }).from(drafts)
        .where(and(eq(drafts.accountId, accountId), isNotNull(drafts.inReplyToMessageId)))
      : undefined;
    const forwarded = inTail
      ? db.select({ id: drafts.forwardOfMessageId }).from(drafts)
        .where(and(eq(drafts.accountId, accountId), isNotNull(drafts.forwardOfMessageId)))
      : undefined;
    const retained = repliedTo && forwarded ? sql`(
      select action.message_id as id from (${unreadNeedsActionTail(bridgeTx(ctx.db), accountId)}) as action
      union
      select ${messageTags.messageId} as id from ${messageTags}
        where ${messageTags.accountId} = ${accountId}
      union
      select ${approvals.messageId} from ${approvals}
        where ${approvals.accountId} = ${accountId} and ${approvals.status} = 'pending'
      union
      select ${messageStates.messageId} from ${messageStates}
        where ${messageStates.accountId} = ${accountId} and ${messageStates.state} <> 'none'
      union
      select ${routingDecisions.messageId} from ${routingDecisions}
        where ${routingDecisions.accountId} = ${accountId} and ${routingDecisions.status} = 'pending_approval'
      union
      select ${routingDecisions.messageId} from ${routingDecisions}
        join ${folderState} on ${folderState.messageId} = ${routingDecisions.messageId}
        where ${routingDecisions.accountId} = ${accountId} and ${folderState.accountId} = ${accountId}
          and ${routingDecisions.inputProvenance} = ${SCREENER_SUGGESTION_PROVENANCE}
          and ${routingDecisions.status} = ${SCREENER_REVIEW_STATUS}
          and ${folderState.desiredFolder} = 'ohmail/Screener'
      union
      select ${messages.id} from ${messages}
        where ${messages.accountId} = ${accountId} and ${inArray(messages.id, repliedTo)}
      union
      select ${messages.id} from ${messages}
        where ${messages.accountId} = ${accountId} and ${inArray(messages.id, forwarded)}
    ) as kept` : undefined;

    const where = and(
      eq(messages.accountId, accountId),
      // Mail 0065: a tombstoned message (user delete, or every watched copy expunged) is not in
      // the mirror's living views, so a FRESH mirror must not be handed it. The delta path needs
      // no twin predicate — the tombstone IS the delta (`op: "delete"`), and a getChanges row for
      // a deleted entity already tombstones.
      isNull(messages.deletedAt),
      ...(keyset ? [keyset] : []),
    );

    /* THE BOUND THIS PAGE'S MESSAGE WALK TAKES. Page 1 of an ordinary cold start takes a
       viewport's worth ({@link SNAPSHOT_FIRST_PAGE_MESSAGES}); every later page, and a walk that
       starts in the tail, takes the caller's own limit. `Math.min` so a caller asking for FEWER
       still gets what it asked for, and `fullPage` below compares against this and not `limit` —
       against `limit` a short first page would read as the end of the mailbox. */
    const walkLimit = cursor === null && !tailOnly
      ? Math.min(SNAPSHOT_FIRST_PAGE_MESSAGES, limit)
      : limit;

    // scoped-by: `where` above leads with eq(messages.accountId, accountId)
    const page = db
      .select({ id: messages.id, key: arrivalKey })
      .from(messages);
    const rows = await (retained ? page.innerJoin(retained, sql`kept.id = ${messages.id}`) : page)
      .where(where)
      .orderBy(sql`${arrivalKey} desc`, desc(messages.id))
      .limit(walkLimit);

    const pageMessages = await materializeMessagesInOrder(db, accountId, rows.map((r) => r.id));

    // THREADS RIDE WITH THE PAGE THAT REFERENCES THEM — not the thread table: a thread whose
    // every message is outside the window would be a header over mail the client does not have,
    // and the full table is unbounded exactly where the message window is bounded. Each page
    // carries the threads ITS OWN messages name, so a client that stops paging holds threads for
    // precisely the mail it holds. DUPLICATES ACROSS PAGES ARE ACCEPTED: a straddling thread is
    // named by both pages, and the cursor cannot carry the emitted set (it grows without bound
    // and the cursor is a URL). It costs nothing: both copies are `op:"create"` at the SAME `seq
    // = asOfSeq`, so the older-or-equal guard makes the second a no-op. Within ONE page they ARE
    // deduped, because that is free.
    const threadIds = [...new Set(
      pageMessages.map((m) => m.threadId).filter((id): id is string => id != null),
    )];
    const threadsById = await materializeThreads(db, accountId, threadIds);

    // A MESSAGE'S CHILD STATE RIDES WITH THE MESSAGE, NEVER WITH THE ACCOUNT. `message_state`, a
    // pending `routing_decision` and an `approval` are keyed to a message, and reading them per
    // ACCOUNT made page 1 unbounded AND window-incoherent: the client was handed actionable state
    // for a message it never received, the cursor moved past that change for ever, and the row
    // sat unreachable — a pile entry titled with a bare id. Keyed to the page, both close: at
    // most `limit` parents is at most `limit` children, and a child cannot arrive without its
    // row. On `pageMessages` and NOT the keyset `rows`: `materializeMessagesInOrder` re-applies
    // the living-view filter, so a message tombstoned between the reads is in `rows` and absent
    // from the page — keying on `rows` would emit its children with no parent.
    const childrenOf = new Map<string, MessageChildChange[]>();
    for (const c of await materializeMessageChildren(db, accountId, pageMessages.map((m) => m.id))) {
      const parent = c.entity.messageId;
      if (parent === null) continue;   // unreachable: every child read above named a message
      const bucket = childrenOf.get(parent);
      if (bucket) bucket.push(c); else childrenOf.set(parent, [c]);
    }

    // ── THE PAGE STOPS AT WHICHEVER BOUND IT REACHES FIRST: the row limit above, or these bytes.
    //
    // A message is weighed WITH its thread and its children, because a page may not be cut
    // between them — a child with no parent is the unreachable-row defect the block above exists
    // to prevent, and a thread is the header its messages are drawn under. The first group of a
    // page always rides, so the keyset below always names a row and the walk always advances;
    // only the live state of page 1 sits ahead of it, and that is bounded by what a person typed.
    // `DRAFT_ROW_MAX_BYTES` is held back for the draft phase, which runs after this one.
    const seenThread = new Set<string>();
    // Keyed, not scanned: `limit` reaches 2000 and a scan per row is four million comparisons on
    // the page this walk exists to make cheap.
    const liveById = new Map(pageMessages.map((m) => [m.id, m]));
    let stoppedAt = rows.length;
    let emittedMessages = 0;
    for (const [at, row] of rows.entries()) {
      const dto = liveById.get(row.id);
      // Tombstoned between the keyset read and the materialize: it costs nothing and the walk
      // must still step past it, exactly as it did before there was a byte bound.
      if (dto === undefined) continue;
      const group: SyncChange[] = [changeOf("message", dto.id, dto, dto.updatedAt)];
      const thread = dto.threadId !== null && !seenThread.has(dto.threadId)
        ? threadsById.get(dto.threadId) : undefined;
      if (thread) group.push(changeOf("thread", thread.id, thread, thread.updatedAt));
      for (const c of childrenOf.get(dto.id) ?? []) {
        group.push(changeOf(c.type, c.id, c.entity, c.updatedAt));
      }
      const bytes = group.reduce((n, c) => n + weighChange(c), 0);
      if (emittedMessages > 0 && !budget.admits(bytes, DRAFT_ROW_MAX_BYTES)) {
        stoppedAt = at;
        break;
      }
      budget.charge(bytes);
      changes.push(...group);
      if (thread) seenThread.add(thread.id);
      emittedMessages += 1;
    }
    // The keyset this page COMMITS to is the part of the read it actually delivered.
    const walked = stoppedAt === rows.length ? rows : rows.slice(0, stoppedAt);

    // The drafts come last so the walk above could hold room for them; `draftNext` has to be
    // known before `keysetOf` reads it, and it is.
    await emitDrafts();

    const emitted = (cursor?.emitted ?? 0) + walked.length;
    const last = walked[walked.length - 1];
    // A page the BYTES ended has more at this very keyset, so it continues like a full one.
    const fullPage = (walked.length === walkLimit || stoppedAt < rows.length) && last !== undefined;
    const keysetOf = (phase?: "tail"): string => this.encodeSnapshotCursor({
      asOfSeq,
      generation: gen,
      date: last!.key.getTime(),
      id: last!.id,
      emitted,
      ...(phase ? { phase } : {}),
      ...(draftNext ? { draft: draftNext } : {}),
    });

    // ── WHERE THE NEXT PAGE COMES FROM: window → tail → drafts → done ────────────────────────
    //
    // The window is the recency floor or the volume floor, whichever is not yet met, under the row
    // CEILING. When it stops the walk opens the TAIL rather than ending: below the window a message
    // owning a tag, a park, a pending approval or a pending routing decision is otherwise lost —
    // the change that made it interesting (`message_tags`, `message_states`) sits below the
    // client's post-bootstrap cursor and no delta re-delivers it. The tail resumes the same keyset
    // under `reachableTail` and ends on a short page; a walk that ran off the end has no tail.
    // THE CEILING STOPS THE WINDOW, NEVER THE TAIL — counted newest-first like the floor, so it
    // ends the walk above it and the tail still reaches below. Read at a PAGE boundary, so a
    // snapshot serves at most `maxRows` plus the page in flight.
    let nextCursor: string | null;
    if (inTail) {
      nextCursor = fullPage ? keysetOf("tail") : null;
    } else {
      const cutoff = ctx.now().getTime() - SNAPSHOT_WINDOW.days * DAY_MS;
      // Inside the recency floor ⇒ keep going. Past it ⇒ keep going only until the volume floor is
      // met. The floor reads the arrival KEY; an undated row sits at the epoch, past the floor by
      // construction, so it can only be carried by the volume arm.
      const withinWindow = last !== undefined && last.key.getTime() >= cutoff;
      const underCeiling = emitted < SNAPSHOT_WINDOW.maxRows;
      if (fullPage && underCeiling && (withinWindow || emitted < SNAPSHOT_WINDOW.minRows)) {
        nextCursor = keysetOf();            // still inside the window
      } else if (fullPage) {
        nextCursor = keysetOf("tail");      // window satisfied, mail below it ⇒ open the tail
      } else {
        nextCursor = null;                  // ran off the end of the mailbox ⇒ no tail
      }
    }

    // Drafts outliving both message phases get their own pages rather than being dropped: a draft
    // the bootstrap never delivers is unreachable, because its `change_log` row sits below the
    // cursor the client adopts when the snapshot ends.
    if (nextCursor === null && draftNext !== undefined) {
      nextCursor = this.encodeSnapshotCursor({
        asOfSeq, generation: gen, emitted, phase: "drafts", draft: draftNext,
      });
    }
    // And where the mail ends, the calendar's phase, for a request it serves.
    const calendarAfter = nextCursor === null ? await calendarNext() : null;
    if (calendarAfter !== null) nextCursor = calendarAfter.nextCursor;

    /* Spread, not `?? undefined`: a store with no generation must leave the field ABSENT, which
       is the answer a client reads as "mint the shape you always did". */
    return {
      asOfSeq: seq, changes, nextCursor, window: SNAPSHOT_WINDOW,
      ...(gen === null ? {} : { storeGeneration: gen }),
      ...(calendarAfter !== null ? { calendarWindow: calendarAfter.calendarWindow } : {}),
    };
  }

  /**
   * ONE PAGE OF THE CALENDAR'S PHASE: on its first page the account's connections, calendars and
   * newest open suggestions, then the span's events in `(starts_at, id)` order under the page's
   * byte budget, every row at `asOfSeq`, the first event always riding so the walk advances. The
   * port reads and builds; this charges and cuts, as the message walk does. A request the calendar
   * does not serve (the switch went off, or it names no calendar kind) gets an empty last page.
   */
  private async calendarSnapshotPage(ctx: ServiceContext, p: {
    served: CalendarFeedPort | null;
    cursor: CalendarSnapshotCursor | null;
    span: CalendarSpanMs | null;
    asOfSeq: bigint;
    gen: number | null;
    limit: number;
    excludeSuggestions: boolean;
    facts: boolean;
  }): Promise<SnapshotResponse> {
    const { served, cursor, asOfSeq, gen } = p;
    const seq = Number(asOfSeq);
    const generation = gen === null ? {} : { storeGeneration: gen };
    if (served === null) return { asOfSeq: seq, changes: [], nextCursor: null, window: SNAPSHOT_WINDOW, ...generation };
    const now = ctx.now();
    const span = cursor?.span ?? p.span;
    const rankAt = cursor?.rankAt ?? (span === null ? now.getTime() : undefined);
    const remaining = rankAt === undefined ? p.limit : served.window.maxRows - (cursor?.emitted ?? 0);
    if (remaining <= 0) return { asOfSeq: seq, changes: [], nextCursor: null, window: SNAPSHOT_WINDOW, ...generation, calendarWindow: served.window };
    const slice = await served.snapshotPage(ctx.db, ctx.accountId, {
      now, window: served.window, span, after: cursor?.event ?? null, limit: Math.min(p.limit, remaining),
      ...(rankAt === undefined ? {} : { rankAt }),
      ...(p.excludeSuggestions ? { excludeSuggestions: true } : {}),
      ...(p.facts ? { facts: true } : {}),
    });
    const budget = new PageByteBudget(PAGE_MAX_ROW_BYTES);
    const changes: SyncChange[] = [];
    const changeOf = (type: EntityType, id: string, entity: unknown, updatedAt: string): SyncChange =>
      ({ type, op: "create", id, seq, updatedAt, entity });
    // The lead is the calendar's small state, bounded by what the person connected: charged, never refused.
    for (const r of slice.lead) {
      const entity = p.excludeSuggestions ? calendarOnlyEntity(r.kind, r.entity) : r.entity;
      const change = changeOf(r.kind, r.id, entity, r.updatedAt);
      budget.charge(weighChange(change));
      changes.push(change);
    }
    let sent = 0;
    let last: CalendarKeyset | undefined;
    let cut = false;
    for (const r of slice.events) {
      const entity = p.excludeSuggestions ? calendarOnlyEntity(r.kind, r.entity) : r.entity;
      const change = changeOf(r.kind, r.id, entity, r.updatedAt);
      const bytes = weighChange(change);
      if (sent > 0 && !budget.admits(bytes)) {
        cut = true;
        break;
      }
      budget.charge(bytes);
      changes.push(change);
      last = r.keyset;
      sent += 1;
    }
    // A page the bytes cut resumes after its last event; a full read after the last row it read.
    const resume = rankAt !== undefined && sent >= remaining ? undefined : cut ? last : slice.full ? (slice.readTo ?? undefined) : undefined;
    return {
      asOfSeq: seq, changes,
      nextCursor: resume === undefined ? null : this.encodeSnapshotCursor({
        asOfSeq, generation: gen, emitted: (cursor?.emitted ?? 0) + sent, phase: "calendar",
        event: resume, span: slice.span,
        ...(rankAt === undefined ? {} : { rankAt }),
      }),
      window: SNAPSHOT_WINDOW, ...generation, calendarWindow: served.window,
    };
  }
}

export const syncService = new SyncService();
