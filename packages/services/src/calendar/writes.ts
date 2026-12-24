import { providerEnabled, reviewedRemoval, type CalendarRollout, capabilitiesOf, refusalFor, type CalendarCapability } from "@ohmail/cal-core";
import { changedSeriesAudience, limitCalendarRefusals, type CalendarTransfer, type SeriesCancellation } from "@trafficflow/db/calendar";
import { deleteAudienceOf, namesOccurrence, sameDeleteAudience } from "@ohmail/cal-core";
import { cloudDeleteMembers, implicitSeriesEnd } from "@ohmail/cal-providers/series";
import { repeatDeleteScopes } from "@ohmail/cal-providers/repeat-shapes";
/**
 * THE CALENDAR'S WRITES, AS THE SERVER RECORDS THEM. A person's act on an event becomes one
 * `cal_writes` row under the key the device made for the press; nothing here reaches a provider.
 * The worker's drain carries the row out inside the account's binding, and the event's record
 * carries the row (`writes`) until the provider has taken it.
 *
 * Existing rows keep the provider’s copy. Local removal only updates that account’s visibility.
 * New events wait in the store under the create row’s id until the provider names them.
 *
 * A change is only ever written onto the copy it was made on. The device says which copy it held
 * (`base`, the record's `updatedAt`, and `after`, its own previous act on the event); where the
 * store's copy has moved on without an unbroken chain of our own edits, a delete is refused (`version_stale`), so the conflict
 * reaches every device the way any write does, and nothing is sent.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { calAlarms, calAttendees, calCalendars, calConnections, calEvents, calWrites, changeLog, messageInvitations, messages } from "@trafficflow/db/mail";
import { fenceErased, fencedAccountOf, recordCalendarChanges, invitationCalendarId, invitationStanding, readOwnAddresses, sameAddress, storedAuthScreens, type CalendarChange, type LedgerTx, type Tx } from "@trafficflow/db";
import {
  CALENDAR_WRITE_LIMITS, CONTINUED_FIELDS, CalendarConnectionGone, asCalendarWriteFault, calendarActFingerprint, changedDaysOf, exceptionBaseOf, holdCalendarConnection, isWriteKey, isWriteUuid, oauthIdentityAmbiguous, ownOrganizerAddresses,
  calendarOriginalOf, parseCalendarAct, parseWritePayload, isAttendeeCopy, sharedCalDavCalendar, sharedCopyNeedsProtection, verifiedOrganizer, writeActRefusal, writePayloadOf, writeRowOf, type CalendarWriteException, type CalendarWritePayload, type ContinuedField,
} from "@trafficflow/db/calendar";
import { dialect } from "@trafficflow/db/dialect";
import { formatRRule, parseRRule } from "@ohmail/cal-core/recur/rrule";
import { intlZones, platformZoneName } from "@ohmail/cal-core/time/zones";
import { draftRepeatSupported, invitedRepeatSupported, PROVEN_REPEATS, proofPlaceOf, seriesEditShape, seriesProven, type ProofPlace, type ProvenRepeats } from "@ohmail/cal-providers/repeat-shapes";
import { carriedExclusions, clockOf, continuedSeries, endedRule, isDayOf, movedRule, offItsClock, personalSeriesOf, confirmedDeleteAudience, sharedSeriesOf, storedObjectFacts, untilSkipped, wholeSingleEvent } from "@ohmail/cal-providers/series";
import type {
  CalendarEventAct, CalendarEventFields, CalendarEventRecord, CalendarTime, CalendarWriteAnswer, CalendarWriteFault,
  CalendarWriteReceipt, InvitationAnswer,
} from "@ohmail/wire";
import { bridgeTx, withAccountTx, type ServiceContext } from "../context.js";
import { ServiceError } from "../errors.js";
import { derivedRange, storedOccurrence } from "./event-range.js";
import { CALENDAR_BUILDERS, hideIdentityOf } from "./feed.js";
import { requireCalendarOn } from "./settings-service.js";
import { eventTimeOf, momentOrUtc, storedTimeOf } from "./time.js";
import { pullConnectionDue } from "./wake.js";

const L = CALENDAR_WRITE_LIMITS;
const ZONES = intlZones();

/**
 * What recording an act came to: its receipt, the events it touched, the changes the caller records
 * as its transaction's last statement, and the connection to wake once that transaction has
 * committed ({@link wakeCalendarConnection}; `null` where nothing waits to be sent).
 */
export interface EnqueuedCalendarWrite {
  readonly receipt: CalendarWriteReceipt;
  readonly eventIds: readonly string[];
  readonly changes: readonly CalendarChange[];
  readonly wake: string | null;
}

const invalid = (message: string): ServiceError => new ServiceError("validation_failed", 400, message);
const notFound = (): ServiceError => new ServiceError("not_found", 404, "no event or calendar of this account under that id");
const readOnly = (message: string): ServiceError => new ServiceError("calendar_read_only", 409, message);
const stopped = (): ServiceError => new ServiceError("calendar_connection_stopped", 409, "the calendar's connection waits for the person");

// ── the act, checked against the calendar's rules ───────────────────────────────

/** A mail address as an invitation may carry it: one at sign, nothing a line or a list could break on. */
const ADDRESS = /^[^\s@<>"?\u0000-\u001f\u007f]+@[^\s@<>"?\u0000-\u001f\u007f]+$/;
const ADDRESS_MAX_CHARS = 254;
const CALL_LINK = /^https:\/\/[^\s\u0000-\u001f\u007f]+$/;

function storedTime(t: CalendarTime): import("@ohmail/cal-core").StoredTime {
  return t.zone === undefined ? { kind: t.kind, value: t.value } : { kind: t.kind, value: t.value, zone: t.zone };
}

/** A time the core reads, in a zone the one zone source knows; its moment, or `null`. */
function momentOf(t: CalendarTime): number | null {
  const time = eventTimeOf(storedTime(t));
  if (time === null) return null;
  const ms = momentOrUtc(time, ZONES);
  if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) return null;
  if (time.kind === "zoned" && ZONES.offsetAt(time.tzid, ms) === null) return null;
  return ms;
}

function checkProviderFields(
  cal: HeldCalendar, fields: Partial<CalendarEventFields>, options: { fixes?: CalendarRollout; capabilities?: CalendarRollout },
  scope?: "record" | "occurrence" | "following", series = false, message?: string,
): void {
  const enabled = providerEnabled(options.capabilities, cal.provider);
  if (!enabled && !providerEnabled(options.fixes, cal.provider)) return;
  const allowed = capabilitiesOf(cal.provider === "caldav" ? "caldav:collection" : cal.provider, {
    access: cal.access, autoSchedule: !!(cal.autoSchedule && cal.organizerAddresses?.length),
  });
  const requireOption = (word: CalendarCapability) => {
    if (!allowed.has(word)) throw new ServiceError("validation_failed", 400,
      word === "floating_time" ? "this calendar cannot keep a floating time" : "this calendar cannot keep this change",
      { reason: refusalFor(word) });
  };
  if (fields.start?.kind === "floating" || fields.end?.kind === "floating") requireOption("floating_time");
  if (!enabled) return;
  if (fields.callLink) requireOption("call_link");
  if ((fields.alarms?.length ?? 0) > 1) requireOption("reminders_many");
  if (fields.invitees && (scope || fields.invitees.length)) requireOption(series ? "guests_on_series" : "guests");
  if (scope === "occurrence" && fields.private !== undefined) requireOption("private_on_occurrence");
  if (message) requireOption("cancel_message");
}

/** The fields an act names, held to the calendar's rules and written in their one spelling. */
function checkedFields<F extends Partial<CalendarEventFields>>(f: F, whole: boolean): F {
  const out: Partial<CalendarEventFields> = { ...f };
  if (f.start !== undefined || f.end !== undefined) {
    // A change of times names both: an end is never moved by a start alone.
    if (f.start === undefined || f.end === undefined) throw invalid("start and end are changed together");
    // Exchange names carry a wall clock. Providers can share its IANA spelling without changing the hour.
    for (const field of ["start", "end"] as const) {
      const time = f[field]!;
      if (time.zone?.includes(" ")) out[field] = { ...time, zone: platformZoneName(time.zone) ?? time.zone };
    }
    const start = momentOf(f.start);
    const end = momentOf(f.end);
    if (start === null || end === null) throw invalid("a time is no time the calendar can place");
    if ((f.start.kind === "date") !== (f.end.kind === "date")) throw invalid("a whole day ends on a day, a time at a time");
    if (end <= start) throw invalid("an event ends after it starts");
  } else if (whole) throw invalid("a new event has a start and an end");
  if (f.repeat !== undefined && f.repeat !== null) {
    const rule = parseRRule(f.repeat);
    if (rule === null) throw invalid("the repeat is no rule the calendar reads");
    out.repeat = formatRRule(rule);
  }
  if (f.callLink !== undefined && f.callLink !== null) {
    let ok = CALL_LINK.test(f.callLink);
    try {
      ok = ok && new URL(f.callLink).protocol === "https:";
    } catch {
      // No address at all: refused below as a link that is none.
      ok = false;
    }
    if (!ok) throw invalid("a call's link is an https address");
  }
  if (f.invitees !== undefined) {
    out.invitees = f.invitees.map((p) => {
      const address = p.address.trim().toLowerCase();
      if (address.length > ADDRESS_MAX_CHARS || !ADDRESS.test(address)) throw invalid("an invitee is named by a mail address");
      return { address, name: p.name === null || p.name.trim() === "" ? null : p.name.trim(), role: p.role, ...(p.resource === true && { resource: true as const }) };
    });
    if (new Set(out.invitees.map((p) => p.address)).size !== out.invitees.length) throw invalid("an invitee is named once");
  }
  return out as F;
}

/** The act as it is recorded: the door's own parser, then the calendar's rules. What a series takes is `writeActRefusal`'s, asked once the row is read. */
export function checkedAct(body: unknown): CalendarEventAct {
  const act = parseCalendarAct(body);
  if (act === null) throw invalid("the act is no calendar act this server takes");
  if (Buffer.byteLength(JSON.stringify(act), "utf8") > L.payloadBytes) throw new ServiceError("payload_too_large", 413, "the act is too large");
  switch (act.kind) {
    case "calendar_event_create":
      return { ...act, event: checkedFields(act.event, true) };
    case "calendar_event_update":
      return { ...act, change: checkedFields(act.change, false) };
    case "calendar_event_delete":
    case "calendar_event_answer":
      return act;
    case "calendar_event_move":
      return act;
  }
}

// ── recording ────────────────────────────────────────────────────────────────────

interface Row {
  readonly id: string;
  readonly state: string;
  readonly refusal: string | null;
  readonly payload: unknown;
}

const receiptOf = (key: string, r: Pick<Row, "id" | "state" | "refusal">): CalendarWriteReceipt => ({
  id: r.id,
  key,
  state: r.state === "applied" || r.state === "refused" ? r.state : "pending",
  reason: r.refusal === null ? null : asCalendarWriteFault(r.refusal),
});

// SQLite loads the shared routes without a calendar table. Read these fields only for calendar writes.
function writeKeyFields() {
  return {
    id: calWrites.id, state: calWrites.state, refusal: calWrites.refusal, payload: calWrites.payload,
    updatedAt: calWrites.updatedAt, eventId: calWrites.eventId, calendarId: calWrites.calendarId, attempts: calWrites.attempts,
  };
}

function replyCheckOf(payload: unknown): { id: string; fingerprint: string } | null {
  if (payload === null || typeof payload !== "object" || !("replyCheckOf" in payload) ||
    !("fingerprint" in payload) || !isWriteUuid(payload.replyCheckOf) || typeof payload.fingerprint !== "string") return null;
  return { id: payload.replyCheckOf, fingerprint: payload.fingerprint };
}

function dismissedReply(payload: unknown): boolean {
  return payload !== null && typeof payload === "object" && "dismissedReply" in payload && payload.dismissedReply === true;
}

function supersededEdit(payload: unknown): string | null {
  return payload && typeof payload === "object" && "supersededEdit" in payload && typeof payload.supersededEdit === "string"
    ? payload.supersededEdit : null;
}

function supersededReply(payload: unknown): boolean {
  return payload !== null && typeof payload === "object" && "replySuperseded" in payload && payload.replySuperseded === true;
}

function replyOutcome<T extends Pick<Row, "state" | "refusal" | "payload">>(row: T): T {
  return dismissedReply(row.payload) || replyResentAs(row.payload) !== null
    ? { ...row, state: "refused", refusal: "answer_unconfirmed" } : row;
}

function fingerprintOf(payload: unknown): string | null {
  return payload !== null && typeof payload === "object" && "fingerprint" in payload &&
    typeof payload.fingerprint === "string" && /^v1:[0-9a-f]{64}$/.test(payload.fingerprint) ? payload.fingerprint : null;
}

function replyResentAs(payload: unknown): string | null {
  return payload !== null && typeof payload === "object" && "replyResentAs" in payload && isWriteUuid(payload.replyResentAs)
    ? payload.replyResentAs : null;
}

async function writeNamedByKey(tx: Tx, accountId: string, key: string) {
  const [row] = await tx.select(writeKeyFields()).from(calWrites)
    .where(and(eq(calWrites.accountId, accountId), eq(calWrites.idempotencyKey, key))).limit(1);
  if (!row) return null;
  const check = replyCheckOf(row.payload);
  const findReply = (id: string) => tx.select(writeKeyFields()).from(calWrites)
    .where(and(eq(calWrites.accountId, accountId), eq(calWrites.calendarId, row.calendarId), eq(calWrites.id, id),
      row.eventId === null ? isNull(calWrites.eventId) : eq(calWrites.eventId, row.eventId))).limit(1);
  let current = check ? (await findReply(check.id))[0] : row;
  if (!current && check) current = { ...row, id: check.id, state: "refused", refusal: "answer_unconfirmed" };
  const seen = new Set<string>();
  while (current) {
    const next = replyResentAs(current.payload);
    if (next === null || seen.has(next)) break;
    seen.add(next);
    const [resent] = await findReply(next);
    if (!resent) break;
    current = resent;
  }
  return { row: replyOutcome(current ?? row), identity: row, fingerprint: check?.fingerprint ?? fingerprintOf(row.payload) };
}

/**
 * The row a key already names, as a press made again finds it, or `null`. The connection is woken
 * again while that row is still owed: the first press's wake runs after its commit, and a press made
 * again is how a device that never heard the answer asks once more.
 */
async function replayed(tx: Tx, accountId: string, key: string, act: CalendarEventAct): Promise<EnqueuedCalendarWrite | null> {
  const known = await recorded(tx, accountId, key, act);
  if (known === null) return null;
  const owed = known.receipt.state === "pending"
    ? (await tx.select({ connectionId: calCalendars.connectionId }).from(calCalendars)
      .where(and(eq(calCalendars.id, known.calendarId), eq(calCalendars.accountId, accountId))).limit(1))[0]
    : undefined;
  return { receipt: known.receipt, eventIds: [], changes: [], wake: owed?.connectionId ?? null };
}

/** The row a key already names, or `null`. The same key with another act is refused; the first row stays. */
async function recorded(tx: Tx, accountId: string, key: string, act: CalendarEventAct): Promise<{ receipt: CalendarWriteReceipt; calendarId: string } | null> {
  const named = await writeNamedByKey(tx, accountId, key);
  if (!named) return null;
  const { row, identity } = named;
  const was = parseWritePayload(identity.payload);
  const fingerprint = named.fingerprint ?? (was && calendarActFingerprint(was.act));
  if (fingerprint === null) throw new ServiceError("idempotency_replay", 409, "this earlier receipt cannot confirm the calendar act");
  if (fingerprint !== calendarActFingerprint(act)) {
    throw new ServiceError("idempotency_replay", 409, "this key was used for another calendar act");
  }
  const archived = supersededEdit(row.payload);
  const outcome = archived !== null ? { ...row, state: "refused", refusal: archived }
    : row.id !== identity.id && row.state === "refused" && parseWritePayload(row.payload)?.resendsReply
    ? { ...row, refusal: "answer_unconfirmed" } : row;
  return { receipt: receiptOf(key, outcome), calendarId: row.calendarId };
}

interface HeldCalendar {
  readonly id: string;
  readonly connectionId: string;
  readonly provider: string;
  readonly access: string;
  readonly autoSchedule?: boolean;
  readonly nativeMove: boolean;
  readonly mailboxId: string | null;
  /** The connection's stored address (CalDAV): where its series are proven. */
  readonly serverUrl: string | null;
  /** Whom the connection signs in as: one of the account's own addresses where it is an address. */
  readonly principal: string | null;
  readonly organizerAddresses: readonly string[] | null;
}

/**
 * The calendar of this account, and its connection held as the fence orders it: a connection that
 * waits for the person (signed out, being removed) takes no write. Another account's id is not found.
 */
async function holdCalendar(tx: Tx, accountId: string, calendarId: string, capabilities?: CalendarRollout): Promise<HeldCalendar> {
  const [cal] = await tx.select({ id: calCalendars.id, connectionId: calCalendars.connectionId, access: calCalendars.access, ...(capabilities && { autoSchedule: calCalendars.autoSchedule }), nativeMove: calCalendars.nativeMove })
    .from(calCalendars).where(and(eq(calCalendars.id, calendarId), eq(calCalendars.accountId, accountId))).limit(1);
  if (cal === undefined) throw notFound();
  let status: string;
  try {
    status = (await holdCalendarConnection(tx, dialect(tx), { accountId, connectionId: cal.connectionId })).status;
  } catch (err) {
    if (err instanceof CalendarConnectionGone) throw err.reason === "removing" ? stopped() : notFound();
    throw err;
  }
  if (status !== "active" && status !== "failing") throw stopped();
  const [conn] = await tx.select({ provider: calConnections.provider, serverUrl: calConnections.serverUrl, principal: calConnections.principal, organizerAddresses: calConnections.organizerAddresses, mailboxId: calConnections.mailboxId })
    .from(calConnections).where(and(eq(calConnections.id, cal.connectionId), eq(calConnections.accountId, accountId))).limit(1);
  if (conn === undefined) throw notFound();
  return { ...cal, provider: conn.provider, serverUrl: conn.serverUrl, principal: conn.principal, organizerAddresses: conn.organizerAddresses, mailboxId: conn.mailboxId };
}

/** A calendar a person may write: owner or writer, and not a subscription. */
function assertWritable(cal: HeldCalendar): void {
  if (cal.provider === "ics" || (cal.access !== "owner" && cal.access !== "writer")) throw readOnly("this calendar takes no writes");
}

/** What the door holds a series against, as the drain does: the repeats proven where the calendar's connection is, and today. */
interface DoorShapes {
  readonly place: ProofPlace | null;
  readonly now: number;
  readonly proven: ProvenRepeats;
}

const shapesOf = (cal: HeldCalendar, o: { readonly now: number; readonly proven: ProvenRepeats }): DoorShapes =>
  ({ place: proofPlaceOf(cal.provider as "google" | "caldav" | "microsoft" | "ics", cal.serverUrl), now: o.now, proven: o.proven });

/** A series that is no shape proven where the calendar's connection is: refused here as the drain refuses it (`repeat_unsupported`). */
function assertProven(d: DoorShapes, rule: import("@ohmail/cal-core").RRule | null, start: import("@ohmail/cal-core").EventTime | null, mode: boolean | "draft" | "invited" = false, newRepeat = false): void {
  if (rule === null) return;
  if (start === null || !(mode === "draft"
    ? draftRepeatSupported(d.place, rule, start, ZONES, d.now)
    : mode === "invited" ? invitedRepeatSupported(d.place, rule, start, ZONES, d.now)
    : mode ? seriesEditShape(d.place, rule, start, ZONES, d.now)
    : seriesProven(d.place, rule, start, ZONES, d.now, d.proven)) ||
    (newRepeat && untilSkipped({ first: start, firstEnd: start, rule }, ZONES))) {
    throw new ServiceError("validation_failed", 400, "this calendar cannot keep this repeat rule", { reason: "repeat_unsupported" });
  }
}

/** A current copy can be edited independently of a refused ordinary edit. Retire
 * only changes fully covered by this save, leaving unrelated failures recoverable. */
async function planFreshEdit(
  tx: Tx, accountId: string, act: Extract<CalendarEventAct, { kind: "calendar_event_update" }>,
  predecessor: string | null,
) {
  const rows = await dialect(tx).forUpdate(tx.select(writeKeyFields()).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), eq(calWrites.eventId, act.eventId), eq(calWrites.state, "refused"),
  )), { mode: "update" });
  const edits = rows.flatMap(row => {
    const payload = parseWritePayload(row.payload);
    const old = payload?.act;
    return payload && !payload.part && !payload.exception && !payload.draftSession &&
      old?.kind === "calendar_event_update" && old.scope.kind === "record" &&
      old.eventId === act.eventId && !old.invitationMessageId
      ? [{ row, old, after: payload.after }] : [];
  });
  if (predecessor !== null && !edits.some(edit => edit.row.id === predecessor)) return null;
  const covered = edits.filter(({ old }) => Object.keys(old.change).every(field => Object.hasOwn(act.change, field)));
  const replace = new Set<string>();
  if (predecessor === null) {
    for (const { row } of covered) replace.add(row.id);
  } else {
    let id: string | null = predecessor;
    while (id && !replace.has(id)) {
      const edit = covered.find(candidate => candidate.row.id === id);
      if (!edit) break;
      replace.add(id);
      id = edit.row.refusal === "earlier_refused" ? edit.after : null;
    }
  }
  if (!replace.size) return { replaced: [] };
  const dependents = await tx.select({ id: calWrites.id }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), inArray(calWrites.state, ["pending", "refused"]),
    // Refusals can outnumber the pending slots. Bind the ids as one array.
    sql`${calWrites.payload}->>'after' = any(${sql.param([...replace])}::text[])`,
  ));
  if (dependents.some(({ id }) => !replace.has(id))) return { replaced: [] };
  return { replaced: covered.filter(({ row }) => replace.has(row.id)) };
}

/** Only pending writes need room. A refusal stays recoverable until a covering
 * edit replaces it or it is dismissed. Retrying it needs room again. */
async function openCount(tx: Tx, accountId: string, eventId: string | null): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), eq(calWrites.state, "pending"),
    eventId === null ? undefined : eq(calWrites.eventId, eventId),
  ));
  return Number(row?.n ?? 0);
}

async function assertRoom(tx: Tx, accountId: string, eventId: string | null, waitingForEdit = false): Promise<void> {
  if (await openCount(tx, accountId, null) >= L.openPerAccount
    || (eventId !== null && await openCount(tx, accountId, eventId) >= L.openPerEvent)) {
    throw new ServiceError("calendar_writes_full", 409, "too many calendar writes are waiting", undefined, waitingForEdit);
  }
}

/**
 * The provider is asked soon: the connection's next turn is pulled to now, unless it waits for a
 * word or a provider's wish. In a short transaction of its own, once the act's has committed: inside
 * it, this update would wait on the connection row that a press beside it holds for its fence,
 * while that press waits for this one's event. Called at once after that commit: the act's change
 * rang the worker's bell, whose read waits only a moment for this (`CALENDAR_RING_SETTLE_MS`).
 */
export async function wakeCalendarConnection(ctx: ServiceContext, connectionId: string): Promise<void> {
  await withAccountTx(ctx, async (tx) => {
    await pullConnectionDue(bridgeTx(tx), { accountId: ctx.accountId, connectionId }, null);
  });
}

/**
 * The row inserted, or the row a concurrent request under the same key inserted first. Nothing
 * else of the act has been written when this runs.
 */
async function insertRow(tx: Tx, values: typeof calWrites.$inferInsert): Promise<{ id: string } | null> {
  // The account's erasure fence, here where the row is written (the caller's transaction took it first; this holds it in sight).
  await fenceErased(tx, dialect(tx), { accountId: values.accountId });
  const [made] = await tx.insert(calWrites).values(values)
    .onConflictDoNothing({ target: [calWrites.accountId, calWrites.idempotencyKey] }).returning({ id: calWrites.id });
  return made ?? null;
}

const ms = (d: Date): number => d.getTime();

/** Walk back from the locked copy. A provider read or a missing receipt breaks the chain. */
async function onlyOwnEdits(
  tx: Tx, accountId: string, event: { id: string; updatedAt: Date; versionTag: string | null }, base: number,
  occurrence: string | null, after?: string,
): Promise<boolean> {
  if (!event.versionTag || !(base < ms(event.updatedAt))) return false;
  const edits = await tx.select({
    at: calWrites.updatedAt, before: calWrites.baseVersionTag,
    base: sql<string>`${calWrites.payload}->>'editBase'`, version: sql<string>`${calWrites.payload}->>'editVersion'`,
    occurrence: sql<string | null>`${calWrites.payload}->>'editOccurrence'`,
  }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), eq(calWrites.eventId, event.id), eq(calWrites.state, "applied"),
    after === undefined ? undefined : eq(calWrites.idempotencyKey, after),
    eq(calWrites.op, "update"), sql`${calWrites.updatedAt} > ${new Date(base).toISOString()}`,
    sql`${calWrites.payload}->>'editBase' is not null`,
  )).orderBy(desc(calWrites.updatedAt));
  let at = ms(event.updatedAt);
  let version: string | null = event.versionTag;
  for (const edit of edits) {
    if (edit.occurrence !== occurrence || ms(edit.at) !== at || edit.version !== version) return false;
    at = Date.parse(edit.base);
    if (at === base) return true;
    version = edit.before;
  }
  return false;
}

/**
 * Was the act made on the copy the store holds? `base` is the record's `updatedAt` as the device
 * held it. Where it is older, the device's own previous act on the event (`after`) may explain it:
 * applied, and closed in the transaction that stamped the event (one `now()` for both), or still
 * owed (this one then waits for it), or refused (and this one is refused with it).
 */
async function standing(
  tx: Tx, accountId: string, event: { id: string; updatedAt: Date; versionTag: string | null }, act: Extract<CalendarEventAct, { base: string }>,
  exact = false, outlookReply = false,
): Promise<{ after: string | null; refusal: CalendarWriteFault | null }> {
  const base = Date.parse(act.base);
  const current = base === ms(event.updatedAt) || (act.kind === "calendar_event_delete" &&
    act.scope.kind !== "following" && await onlyOwnEdits(tx, accountId, event, base,
      act.scope.kind === "occurrence" ? act.scope.at : null));
  if (exact || (act.kind === "calendar_event_delete" && !current)) return { after: null, refusal: current ? null : "version_stale" };
  if (act.kind === "calendar_event_update" && act.personalSeries && !current) return { after: null, refusal: "version_stale" };
  if (act.kind === "calendar_event_move" && !act.copyThenRemove && !current) {
    // Only the named edit may bridge the reviewed copy and the version pinned to the move.
    const edited = act.after !== undefined && await onlyOwnEdits(tx, accountId, event, base, null, act.after);
    return { after: null, refusal: edited ? null : "version_stale" };
  }
  if (current && act.after === undefined) return { after: null, refusal: null };
  if (act.after !== undefined) {
    const prev = (await writeNamedByKey(tx, accountId, act.after))?.row;
    if (prev?.eventId === event.id) {
      if (prev.state === "pending") return { after: prev.id, refusal: null };
      if (prev.state === "refused") {
        // A fresh answer on the current copy need not wait for an earlier reply whose confirmation failed.
        if (outlookReply && prev.refusal === "answer_unconfirmed" && current &&
          (parseWritePayload(prev.payload)?.answerSyncChecks === 1 || supersededReply(prev.payload) ||
            replyResentAs(prev.payload) !== null)) return { after: null, refusal: null };
        return { after: prev.id, refusal: "earlier_refused" };
      }
      if (ms(prev.updatedAt) === ms(event.updatedAt) && supersededEdit(prev.payload) === null) return { after: null, refusal: null };
    }
    if (current) return { after: null, refusal: null };
  }
  return { after: null, refusal: "version_stale" };
}

/** The local draft uses the epoch until the server has a copy of it. */
const localDraftBase = new Date(0).toISOString();
const writableDraftCalendar = (cal: HeldCalendar): boolean =>
  cal.access === "owner" || sharedCalDavCalendar(cal.access, cal.provider);

async function draftPredecessor(
  tx: Tx, accountId: string, cal: HeldCalendar,
  event: { id: string; versionTag: string | null; updatedAt: Date },
  after: string, session: string,
): Promise<{ after: string | null } | null> {
  const prev = (await writeNamedByKey(tx, accountId, after))?.row;
  if (!prev || prev.eventId !== event.id || prev.calendarId !== cal.id) return null;
  if (prev.state === "pending") {
    return parseWritePayload(prev.payload)?.draftSession === session ? { after: prev.id } : null;
  }
  if (prev.state !== "applied" || !event.versionTag || !prev.payload || typeof prev.payload !== "object") return null;
  const receipt = prev.payload as Record<string, unknown>;
  return receipt.draftSession === session && receipt.draftVersion === event.versionTag &&
    ms(prev.updatedAt) === ms(event.updatedAt) ? { after: null } : null;
}

/** A new event's row as the person wants it, named by its `create` row until the provider names it. */
async function insertWanted(
  tx: Tx, accountId: string, calendarId: string, eventId: string, writeId: string, f: CalendarEventFields,
  mailAnswer: InvitationAnswer | null = null,
): Promise<void> {
  const range = derivedRange({
    start: storedTime(f.start), end: storedTime(f.end), duration: null,
    rules: f.repeat === null ? [] : [f.repeat], added: [], recurrenceId: "",
  });
  if (range === null || !Number.isFinite(range.startsAt.getTime()) || (range.endsAt !== null && !Number.isFinite(range.endsAt.getTime()))) {
    throw invalid("the event's times derive no range the calendar can keep");
  }
  const name = `pending:${writeId}`;
  await fenceErased(tx, dialect(tx), { accountId });
  await tx.insert(calEvents).values({
    id: eventId, accountId, calendarId, providerId: name, versionTag: null, uid: name, recurrenceId: "",
    title: f.title, notes: f.notes, place: f.place, callLink: f.callLink,
    startKind: f.start.kind, startLocal: f.start.value, startZone: f.start.zone ?? null,
    endKind: f.end.kind, endLocal: f.end.value, endZone: f.end.zone ?? null, duration: null,
    startsAt: range.startsAt, endsAt: range.endsAt, occurrenceAt: null,
    repeatRule: f.repeat, busy: f.busy, private: f.private, mailAnswer,
  });
  if (f.invitees.length > 0) {
    await tx.insert(calAttendees).values(f.invitees.map((p) => ({ accountId, eventId, address: p.address, name: p.name, role: p.resource === true ? "resource" : p.role, answer: "none" })));
  }
  if (f.alarms.length > 0) {
    await tx.insert(calAlarms).values(f.alarms.map((m) => ({ accountId, eventId, calendarId: null, minutesBefore: m, method: "notice" })));
  }
}

const PARENT_GONE = "23503";
const TAKEN = "23505";
function storeCode(err: unknown): string | null {
  for (let e: unknown = err, depth = 0; e !== null && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && code !== "") return code;
  }
  return null;
}

/**
 * Record one act under one key, inside the caller's transaction, which holds the account's fence:
 * the account is the one that transaction is fenced for, never a field of the input. The key made
 * twice is one row. The caller records `changes` last, so a write of its own (a link to a letter)
 * can stand beside the row in the same transaction.
 */
export async function enqueueCalendarWrite(
  db: LedgerTx, input: { readonly key: string; readonly act: CalendarEventAct },
  o: {
    /** Now, in epoch milliseconds: a series is held against the clock times its zone skips from today on. */
    readonly now?: number;
    /** The repeats proven at each place (the providers' own table where not said), as the drain takes them. */
    readonly proven?: ProvenRepeats;
    readonly fixes?: CalendarRollout; readonly capabilities?: CalendarRollout;
    readonly originSession?: string;
  } = {},
): Promise<EnqueuedCalendarWrite> {
  const shapes = { fixes: o.fixes, capabilities: o.capabilities, now: o.now ?? Date.now(), proven: o.proven ?? PROVEN_REPEATS, originSession: o.originSession };
  const accountId = fencedAccountOf(db);
  if (accountId === undefined) throw new Error("a calendar write is recorded inside its account's fenced transaction");
  if (!isWriteKey(input.key)) throw new ServiceError("idempotency_key_required", 400, "a calendar write carries a key of its own");
  const act = checkedAct(input.act);
  const tx = bridgeTx(db);
  const known = await replayed(tx, accountId, input.key, act);
  if (known !== null) return known;
  try {
    const result = act.kind === "calendar_event_create"
      ? await recordCreate(tx, accountId, input.key, act, shapes)
      : await recordOnEvent(tx, accountId, input.key, act, shapes);
    const reserve = act.kind === "calendar_event_create" || act.kind === "calendar_event_answer" || act.kind === "calendar_event_move"
      || ("scope" in act && act.scope.kind === "following");
    if (result.receipt.state !== "refused" && !reserve) return result;
    const changes = [...result.changes];
    if (!await limitCalendarRefusals(tx, accountId, changes))
      throw new ServiceError("calendar_writes_full", 409, "too many calendar writes need recovery");
    return { ...result, changes };
  } catch (err) {
    const code = storeCode(err);
    if (code === PARENT_GONE) throw notFound();
    if (code === TAKEN) throw invalid("the new event's id is taken");
    throw err;
  }
}

async function recordCreate(
  tx: Tx, accountId: string, key: string, act: Extract<CalendarEventAct, { kind: "calendar_event_create" }>,
  o: { readonly now: number; readonly proven: ProvenRepeats; readonly originSession?: string; readonly fixes?: CalendarRollout; readonly capabilities?: CalendarRollout },
): Promise<EnqueuedCalendarWrite> {
  const cal = await holdCalendar(tx, accountId, act.calendarId, o.capabilities);
  assertWritable(cal);
  checkProviderFields(cal, act.event, o);
  const mailAnswer = act.invitationMessageId
    ? await reviewedInvitationCopy(tx, accountId, act.invitationMessageId, act)
    : null;
  if (act.invitationMessageId && mailAnswer === null)
    throw readOnly("the invitation is no longer available to add");
  // A new series in a shape proven where the calendar is, from a start its rule names: the drain sends no other.
  // An accepted invitation's series is held to the shapes the editor writes, like a rule a person selected.
  assertProven(shapesOf(cal, o), act.event.repeat === null ? null : parseRRule(act.event.repeat), eventTimeOf(storedTime(act.event.start)), act.repeatSelected ? "draft" : act.invitationMessageId ? "invited" : false, true);
  await assertRoom(tx, accountId, null);
  const made = await insertRow(tx, {
    accountId, calendarId: cal.id, eventId: act.eventId, op: "create",
    payload: {
      ...writePayloadOf(act, null, null),
      ...(o.originSession && writableDraftCalendar(cal) && !act.invitationMessageId &&
        act.event.repeat === null && act.event.invitees.length === 0 &&
        { draftSession: o.originSession }),
    },
    baseVersionTag: null, idempotencyKey: key, state: "pending",
  });
  if (made === null) return (await replayed(tx, accountId, key, act))!;
  await insertWanted(tx, accountId, cal.id, act.eventId, made.id, act.event, mailAnswer);
  return {
    receipt: { id: made.id, key, state: "pending", reason: null },
    eventIds: [act.eventId],
    changes: [{ kind: "calendar_event", id: act.eventId, op: "create" }],
    wake: cal.connectionId,
  };
}

/** The changed days a series' row has beside it in its calendar: the rows of its UID that each replace one of its days. */
async function changedRows(tx: Tx, accountId: string, calendarId: string, uid: string, at?: string): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(calEvents).where(and(
    eq(calEvents.accountId, accountId), eq(calEvents.calendarId, calendarId), eq(calEvents.uid, uid), at ? eq(calEvents.recurrenceId, at) : sql`${calEvents.recurrenceId} <> ''`,
  ));
  return Number(row?.n ?? 0);
}

const OP: Record<Exclude<CalendarEventAct["kind"], "calendar_event_create">, "update" | "delete" | "move" | "answer"> = {
  calendar_event_update: "update", calendar_event_delete: "delete", calendar_event_move: "move", calendar_event_answer: "answer",
};

async function holdEventCopy(tx: Tx, accountId: string, calendarId: string, match: ReturnType<typeof and>) {
  const [held, second] = await dialect(tx).forUpdate(tx.select({
    id: calEvents.id, versionTag: calEvents.versionTag, updatedAt: calEvents.updatedAt,
    organizer: calEvents.organizer, calendarOrganizer: calEvents.calendarOrganizer, myAnswer: calEvents.myAnswer, status: calEvents.status, thisAndFuture: calEvents.thisAndFuture, providerId: calEvents.providerId, uid: calEvents.uid, sequence: calEvents.sequence,
    repeatRule: calEvents.repeatRule, recurrenceId: calEvents.recurrenceId, addedDates: calEvents.addedDates, excludedDates: calEvents.excludedDates,
    startKind: calEvents.startKind, startLocal: calEvents.startLocal, startZone: calEvents.startZone, startsAt: calEvents.startsAt,
    endKind: calEvents.endKind, endLocal: calEvents.endLocal, endZone: calEvents.endZone,
    title: calEvents.title, notes: calEvents.notes, place: calEvents.place, callLink: calEvents.callLink, busy: calEvents.busy, private: calEvents.private,
    original: calendarOriginalOf(), portableCopy: calEvents.portableCopy, googleDefaultEvent: calEvents.googleDefaultEvent, partial: calEvents.partial, duration: calEvents.duration,
    removedOccurrences: calEvents.removedOccurrences, heldBack: calEvents.heldBack,
  }).from(calEvents).where(and(
    eq(calEvents.accountId, accountId), eq(calEvents.calendarId, calendarId), match,
  )).limit(2), { mode: "update" });
  if (!held || second) return null;
  return { ...held, ...storedObjectFacts(held.original, held.organizer) };
}

async function calendarLetter(tx: Tx, accountId: string, id: string, hold = false) {
  const query = tx.select({ invitation: messageInvitations, sender: messages.fromAddress, auth: messages.authVerdict })
    .from(messageInvitations).innerJoin(messages, and(
      eq(messages.id, messageInvitations.messageId), eq(messages.accountId, accountId)))
    .where(and(eq(messageInvitations.accountId, accountId), eq(messages.id, id), isNull(messages.deletedAt))).limit(1);
  const [letter] = await (hold ? dialect(tx).forUpdate(query, { of: messageInvitations }) : query);
  return letter;
}

async function reviewedInvitationCopy(
  tx: Tx, accountId: string, messageId: string,
  act: Extract<CalendarEventAct, { kind: "calendar_event_create" }>,
): Promise<InvitationAnswer | null> {
  const letter = await calendarLetter(tx, accountId, messageId, true);
  const invitation = letter?.invitation;
  if (!invitation || storedAuthScreens(letter.auth) || invitation.method !== "REQUEST" || !invitation.organizer || !invitation.invitedAddress ||
    invitationCalendarId(invitation) !== act.eventId) return null;
  const answer = invitation.answer;
  if (answer !== "accepted" && answer !== "tentative" && (answer !== "declined" || act.event.busy)) return null;
  const start = eventTimeOf(storedTime(act.event.start));
  if (start === null || (invitation.startsAt && start.kind !== "date" ?
    momentOrUtc(start, ZONES) !== invitation.startsAt.getTime() : invitation.startRaw !== act.event.start.value)) return null;
  const standing = await invitationStanding(tx, invitation);
  if (standing.cancelled || standing.replacedBy) return null;
  const held = await tx.select({ key: calEvents.recurrenceId, zone: calEvents.startZone }).from(calEvents)
    .innerJoin(calCalendars, and(eq(calCalendars.id, calEvents.calendarId), eq(calCalendars.accountId, accountId)))
    .innerJoin(calConnections, and(eq(calConnections.id, calCalendars.connectionId), eq(calConnections.accountId, accountId)))
    .where(and(eq(calEvents.accountId, accountId), eq(calEvents.uid, invitation.uid),
      sql`lower(${calEvents.organizer}) = ${invitation.organizer.toLowerCase()} and ${calEvents.myAnswer} is not null`,
      or(eq(calConnections.mailboxId, invitation.mailboxId), and(isNull(calConnections.mailboxId),
        sql`exists (select 1 from ${calAttendees} where ${calAttendees.accountId} = ${accountId}
          and ${calAttendees.eventId} = ${calEvents.id} and lower(${calAttendees.address}) = ${invitation.invitedAddress.toLowerCase()})`)),
    ));
  return held.some(({ key, zone }) => namesOccurrence(invitation.recurrenceId, key, zone, ZONES)) ? null : answer;
}

async function cancelledByLetter(
  tx: Tx, accountId: string, id: string,
  event: NonNullable<Awaited<ReturnType<typeof holdEventCopy>>>,
  at: string, mailboxId: string | null,
) {
  const letter = await calendarLetter(tx, accountId, id);
  const cancellation = letter?.invitation;
  if (!cancellation || storedAuthScreens(letter.auth) || cancellation.method !== "CANCEL" || !cancellation.invitedAddress ||
    !sameAddress(cancellation.organizer, letter?.sender)) return false;
  if (!namesOccurrence(cancellation.recurrenceId, at, event.startZone, ZONES)) return false;
  const standing = await invitationStanding(tx, cancellation);
  if (!standing.cancelled || standing.replacedBy !== null) return false;
  if (invitationCalendarId(cancellation) === event.id) return true;
  if (event.myAnswer === null || event.uid !== cancellation.uid || event.sequence > cancellation.sequence ||
    !sameAddress(event.organizer, cancellation.organizer)) return false;
  if (mailboxId !== null) return mailboxId === cancellation.mailboxId;
  const [invitee] = await tx.select({ address: calAttendees.address }).from(calAttendees).where(and(
    eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id),
    sql`lower(${calAttendees.address}) = ${cancellation.invitedAddress.toLowerCase()}`,
  )).limit(1);
  return invitee !== undefined;
}

async function attendeeIdentityOf(
  tx: Tx, accountId: string, cal: HeldCalendar,
  event: NonNullable<Awaited<ReturnType<typeof holdEventCopy>>>, own: ReadonlySet<string>,
) {
  const guests = await tx.select({ address: calAttendees.address, role: calAttendees.role, answer: calAttendees.answer })
    .from(calAttendees).where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id)));
  const identity = hideIdentityOf({ ...event, access: cal.access, provider: cal.provider, organizerAddresses: cal.organizerAddresses }, cal.principal, own, guests);
  return identity && { ...identity, answer: guests.find(({ address }) => sameAddress(address, identity.attendee))?.answer };
}

async function recordLocalRemoval(
  tx: Tx, accountId: string, cal: HeldCalendar, key: string,
  act: Extract<CalendarEventAct, { kind: "calendar_event_delete" }>,
  event: NonNullable<Awaited<ReturnType<typeof holdEventCopy>>>,
): Promise<EnqueuedCalendarWrite> {
  const at = act.scope.kind === "record" ? "" : act.scope.at;
  let stale = Date.parse(act.base) !== ms(event.updatedAt);
  let target = event;
  let prior = event.removedOccurrences ?? [];
  let marks = prior;
  if (act.hide) {
    const own = await readOwnAddresses(tx, accountId);
    const identity = await attendeeIdentityOf(tx, accountId, cal, event, own);
    if (!identity || act.copy?.calendarId !== cal.id || act.copy.attendee !== identity.attendee || event.status === "cancelled" || identity.answer === "declined" || event.thisAndFuture)
      throw readOnly("only an active own invitation can be hidden");
    const paired = exceptionBaseOf(act.base);
    if (event.recurrenceId) {
      if (!paired || at !== event.recurrenceId) throw invalid("this occurrence needs its reviewed series and day");
      const master = await holdEventCopy(tx, accountId, cal.id,
        and(eq(calEvents.uid, event.uid), eq(calEvents.recurrenceId, "")));
      const masterIdentity = master && await attendeeIdentityOf(tx, accountId, cal, master, own);
      if (!master || writeRowOf(master) !== "series" || master.status === "cancelled" ||
          !masterIdentity || masterIdentity.attendee !== identity.attendee || masterIdentity.organizer !== identity.organizer)
        throw readOnly("this occurrence belongs to another invitation");
      await refuseWhileMoving(tx, accountId, master.id);
      stale = Date.parse(paired[0]) !== ms(event.updatedAt) || Date.parse(paired[1]) !== ms(master.updatedAt);
      target = master;
      prior = master.removedOccurrences ?? [];
      marks = prior;
      if (!stale && !storedOccurrence({ ...master, excludedDates: [] }, at))
        throw invalid("the series has no such day");
    } else {
      if (paired) throw invalid("only a changed occurrence names two reviewed copies");
      if (!stale && at) {
        if (!storedOccurrence(event, at)) throw invalid("the series has no such day");
        const [changed] = await tx.select({ id: calEvents.id }).from(calEvents)
          .where(and(eq(calEvents.accountId, accountId), eq(calEvents.calendarId, cal.id),
            eq(calEvents.uid, event.uid), eq(calEvents.recurrenceId, at))).limit(1);
        if (changed) throw invalid("this occurrence has its own copy to review");
      }
    }
    const tag = { attendee: identity.attendee, organizer: identity.organizer, uid: event.uid, calendarId: cal.id };
    const sameCopy = (mark: (typeof prior)[number]) => typeof mark === "object" && mark !== null &&
      mark.attendee === tag.attendee && mark.organizer === tag.organizer &&
      mark.uid === tag.uid && mark.calendarId === tag.calendarId;
    if (!stale && !prior.some((mark) => typeof mark !== "string" && sameCopy(mark) && (mark.hide === "" || mark.hide === at)))
      marks = [...prior.filter((mark) => at !== "" || !sameCopy(mark)), { hide: at, ...tag }];

  } else {
    if (cal.access === "busy" || event.heldBack || (event.status !== "cancelled" && event.myAnswer !== "declined" &&
      (!act.cancelledBy || !await cancelledByLetter(tx, accountId, act.cancelledBy, event, at, cal.mailboxId))))
      throw readOnly("only a cancelled or declined event can be removed from this account’s calendar");
    if (!stale && at && !storedOccurrence(event, at)) throw invalid("the series has no such day");
    if (!stale && !prior.includes("") && !prior.includes(at))
      marks = at ? [...prior, at] : [...prior.filter((mark) => typeof mark !== "string"), ""];
  }
  const state = stale ? "refused" : "applied";
  const refusal = stale ? "version_stale" : null;
  const made = await insertRow(tx, {
    accountId, calendarId: cal.id, eventId: stale ? event.id : target.id, op: "delete", payload: writePayloadOf(act, null, null),
    baseVersionTag: event.versionTag, idempotencyKey: key, state, refusal,
  });
  if (made === null) return (await replayed(tx, accountId, key, act))!;
  if (marks !== prior) {
    await tx.update(calEvents).set({ removedOccurrences: marks })
      .where(and(eq(calEvents.accountId, accountId), eq(calEvents.calendarId, cal.id), eq(calEvents.id, target.id)));
  }
  return {
    receipt: { id: made.id, key, state, reason: refusal },
    eventIds: [stale ? event.id : target.id], changes: [{ kind: "calendar_event", id: stale ? event.id : target.id, op: "update" }], wake: null,
  };
}

async function transferOf(
  tx: Tx, accountId: string, cal: HeldCalendar, to: HeldCalendar,
  event: NonNullable<Awaited<ReturnType<typeof holdEventCopy>>>, days: number,
  act: Extract<CalendarEventAct, { kind: "calendar_event_move" }>,
): Promise<CalendarTransfer> {
  if ((cal.provider === "google" && !event.portableCopy) || event.partial || event.heldBack || event.status !== "confirmed" ||
    event.removedOccurrences?.some((mark) => typeof mark === "string") || days || act.after ||
    to.provider === "ics" || !event.versionTag) throw readOnly("this event cannot be copied safely to that calendar");
  const organizer = event.organizer?.trim().toLowerCase() ?? null;
  const guests = await tx.select({ address: calAttendees.address, name: calAttendees.name, role: calAttendees.role })
    .from(calAttendees).where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id),
      sql`lower(trim(${calAttendees.address})) is distinct from ${organizer}`)).limit(L.invitees + 1);
  const addresses = guests.map(({ address }) => address.trim().toLowerCase()).sort();
  if (guests.length && (!organizer || !act.audience || !sameDeleteAudience({ organizer, guests: addresses }, act.audience)))
    throw readOnly("review the invitees before moving this event");
  const invitees = guests.map(({ address, name, role }) => ({
    address, name, role: role === "optional" ? "optional" as const : "required" as const,
    ...(role === "resource" && { resource: true as const }),
  }));
  if (guests.some(({ role }) => role === "chair" || role === "info"))
    throw readOnly("this event has an attendee role the destination cannot keep");
  const alarms = await tx.select({ minutesBefore: calAlarms.minutesBefore, method: calAlarms.method }).from(calAlarms)
    .where(and(eq(calAlarms.accountId, accountId), eq(calAlarms.eventId, event.id))).limit(L.alarms + 1);
  const start = timeOfStored(event.startKind, event.startLocal, event.startZone);
  const end = timeOfStored(event.endKind, event.endLocal, event.endZone) ?? implicitSeriesEnd(start, event.duration, ZONES);
  if (!start || !end || alarms.some((alarm) => alarm.method !== "notice")) throw readOnly("this event cannot be copied safely");
  const copy = checkedAct({ kind: "calendar_event_create", eventId: event.id, calendarId: to.id, event: {
    title: event.title, notes: event.notes, place: event.place, callLink: event.callLink, busy: event.busy, private: event.private,
    start: storedTimeOf(start), end: storedTimeOf(end), repeat: event.repeatRule, invitees, alarms: alarms.map((alarm) => alarm.minutesBefore),
  } });
  if (copy.kind !== "calendar_event_create" || cal.id === to.id) throw invalid("another calendar is required");
  return { source: event.providerId, fields: copy.event };
}

async function refuseWhileMoving(tx: Tx, accountId: string, eventId: string) {
  const [move] = await tx.select({ id: calWrites.id }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), eq(calWrites.eventId, eventId), eq(calWrites.state, "pending"),
    eq(calWrites.op, "move"), sql`${calWrites.payload} ? 'transfer'`,
  )).limit(1);
  if (move) throw new ServiceError("calendar_write_left", 409, "the move is still under way");
}

type ReplyAct = Extract<CalendarEventAct, { kind: "calendar_event_answer" }>;

function appliedReplyAt(payload: unknown): string | null | undefined {
  if (payload === null || typeof payload !== "object" || !("answerAt" in payload) || typeof payload.answerAt !== "string" ||
    !("answer" in payload) || (payload.answer !== "accepted" && payload.answer !== "tentative" && payload.answer !== "declined"))
    return undefined;
  return payload.answerAt === "" ? null : payload.answerAt;
}

function outlookReplyMayHaveDispatched(
  payload: CalendarWritePayload, row: { readonly attempts: number; readonly refusal: string | null },
): boolean {
  const dispatch = payload.answerDispatch;
  return dispatch
    ? dispatch.phase !== "ready"
    : payload.acceptedAnswerId !== undefined || payload.dismissedReply === true || row.refusal === "answer_unconfirmed" ||
      (row.attempts > 0 && row.refusal !== "earlier_refused");
}

function outlookReplyRows(tx: Tx, accountId: string, calendarId: string, eventId: string) {
  return tx.select(writeKeyFields()).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), eq(calWrites.calendarId, calendarId), eq(calWrites.eventId, eventId),
    eq(calWrites.op, "answer"),
    or(inArray(calWrites.state, ["pending", "refused"]),
      sql`${calWrites.payload}->>'dismissedReply' = 'true'`,
      sql`${calWrites.payload}->>'answerAt' is not null`),
  )).orderBy(desc(calWrites.createdAt), desc(calWrites.id));
}

/** A repeated Outlook choice asks about its existing dispatch. The new key follows that write. */
async function reconcileOutlookReply(
  tx: Tx, accountId: string, cal: HeldCalendar, key: string, act: ReplyAct,
  event: NonNullable<Awaited<ReturnType<typeof holdEventCopy>>>, own: ReadonlySet<string>,
): Promise<EnqueuedCalendarWrite | null> {
  if (event.heldBack || event.status === "cancelled" || event.myAnswer === null || !isAttendeeCopy(event, own, cal.access)) return null;
  const rows = await outlookReplyRows(tx, accountId, cal.id, event.id);
  const at = act.scope.kind === "occurrence" ? act.scope.at : null;
  const pending: { row: (typeof rows)[number]; prior: ReplyAct }[] = [];
  for (const row of rows) {
    const appliedAt = appliedReplyAt(row.payload);
    if (appliedAt !== undefined) {
      // A newer confirmed answer ends the earlier decision for this scope.
      if (appliedAt === null || appliedAt === at) break;
      continue;
    }
    const payload = parseWritePayload(row.payload);
    if (payload?.act.kind !== "calendar_event_answer") continue;
    const prior = payload.act;
    const priorAt = prior.scope.kind === "occurrence" ? prior.scope.at : null;
    if (row.refusal === "answer_changed") {
      if (priorAt === at) break;
      continue;
    }
    const dispatch = payload.answerDispatch;
    const unresolved = outlookReplyMayHaveDispatched(payload, row) || payload.resendsReply === true;
    if (priorAt !== at) {
      // A dispatched whole-series reply can supersede an earlier choice for this day.
      if (at !== null && priorAt === null && unresolved) break;
      continue;
    }
    if (!unresolved) {
      if (row.state === "pending" && prior.answer === act.answer) pending.push({ row, prior });
      continue;
    }
    if (prior.answer !== act.answer || (dispatch && dispatch.phase !== "ready" && dispatch.source !== event.providerId)) break;
    pending.unshift({ row, prior });
    break;
  }
  for (const { row, prior } of pending) {
    if (act.copy || prior.copy) {
      const addresses = await readOwnAddresses(tx, accountId);
      const identity = await attendeeIdentityOf(tx, accountId, cal, event, addresses);
      if (!identity || [act.copy, prior.copy].some((copy) => copy &&
        (copy.calendarId !== cal.id || copy.attendee !== identity.attendee))) return null;
    }
    const made = await insertRow(tx, {
      accountId, calendarId: cal.id, eventId: event.id, op: "answer", idempotencyKey: key, state: "applied",
      payload: { replyCheckOf: row.id, fingerprint: calendarActFingerprint(act) },
    });
    if (made === null) return (await replayed(tx, accountId, key, act))!;
    const archived = dismissedReply(row.payload);
    const payload = parseWritePayload(row.payload);
    if (payload?.resendsReply && payload.answerDispatch?.phase === "ready" && (row.state === "refused" || archived)) {
      return { receipt: { id: row.id, key, state: "refused", reason: "answer_unconfirmed" }, eventIds: [event.id], changes: [], wake: null };
    }
    const legacyAttempt = (archived || row.attempts > 0) && !payload?.answerDispatch && !payload?.acceptedAnswerId;
    const eventIds = row.state === "refused" || archived
      ? await rearmWrite(tx, accountId, row, legacyAttempt ? 1 : 0, undefined, { rearmFollowers: false, archived })
      : [event.id];
    return {
      receipt: { id: row.id, key, state: "pending", reason: null }, eventIds,
      changes: eventIds.map((id) => ({ kind: "calendar_event", id, op: "update" })),
      wake: cal.connectionId,
    };
  }
  return null;
}

async function recordOnEvent(
  tx: Tx, accountId: string, key: string, act: Exclude<CalendarEventAct, { kind: "calendar_event_create" }>,
  o: { readonly now: number; readonly proven: ProvenRepeats; readonly resendOf?: string; readonly originSession?: string; readonly fixes?: CalendarRollout; readonly capabilities?: CalendarRollout },
): Promise<EnqueuedCalendarWrite> {
  const [seen] = await tx.select({ calendarId: calEvents.calendarId }).from(calEvents)
    .where(and(eq(calEvents.id, act.eventId), eq(calEvents.accountId, accountId))).limit(1);
  if (seen === undefined) throw notFound();
  const cal = await holdCalendar(tx, accountId, seen.calendarId, o.capabilities);
  if (act.kind === "calendar_event_delete" && act.hide) {
    const [access] = await dialect(tx).forUpdate(tx.select({ role: calCalendars.access })
      .from(calCalendars).where(and(eq(calCalendars.accountId, accountId), eq(calCalendars.id, cal.id),
        eq(calCalendars.connectionId, cal.connectionId))).limit(1), { mode: "share" });
    if (!access || access.role !== "owner") throw readOnly("this calendar’s invitations cannot be hidden");
  }
  const selected = await holdEventCopy(tx, accountId, cal.id, eq(calEvents.id, act.eventId));
  if (selected === null) throw notFound();
  await refuseWhileMoving(tx, accountId, selected.id);
  if (act.kind === "calendar_event_delete" && act.localOnly)
    return recordLocalRemoval(tx, accountId, cal, key, act, selected);
  assertWritable(cal);
  if (act.kind === "calendar_event_update") checkProviderFields(cal, act.change, o, act.scope.kind, writeRowOf(selected) === "series" || act.scope.kind !== "record");
  if (act.kind === "calendar_event_delete" && act.cancellationMessage) checkProviderFields(cal, {}, o, act.scope.kind, false, act.cancellationMessage);
  if (cal.provider === "caldav" && selected.partial) throw readOnly("this calendar copy is incomplete");
  const own = await ownOrganizerAddresses(tx, accountId, cal.principal, cal.organizerAddresses);
  const selectedDay = writeRowOf(selected) === "day";
  // A changed invitation occurrence is answered through its reviewed child copy. Every provider
  // has a one-occurrence writer, so this path is not limited to Outlook retries.
  const exceptionAnswer = selectedDay && act.kind === "calendar_event_answer" && exceptionBaseOf(act.base) !== null;
  if (act.kind === "calendar_event_answer") {
    if (oauthIdentityAmbiguous(cal.provider, cal.organizerAddresses)) throw readOnly("the calendar's own attendee could not be verified");
    if (selectedDay && !exceptionAnswer) throw readOnly("this occurrence cannot be answered separately");
    if (cal.provider === "microsoft" && o.resendOf === undefined) {
      const check = await reconcileOutlookReply(tx, accountId, cal, key, act, selected, own);
      if (check) return check;
    }
  }
  const paired = exceptionBaseOf(act.base);
  const exceptionEdit = act.kind === "calendar_event_update" && act.audience && selectedDay;
  let event = selected;
  let exception: CalendarWriteException | undefined;
  const cloud = cal.provider === "google" || cal.provider === "microsoft";
  const exceptionDelete = selectedDay && act.kind === "calendar_event_delete" && !!act.audience &&
    ((cloud && paired !== null && act.scope.kind !== "record") ||
      (reviewedRemoval(o, cal.provider) && act.scope.kind === "occurrence"));
  if (exceptionEdit || exceptionAnswer || exceptionDelete) {
    const unavailable = selected.partial || selected.status === "cancelled" || selected.heldBack;
    const invited = isAttendeeCopy(selected, own, cal.access, cal.provider);
    if (unavailable || (exceptionAnswer ? !invited || selected.myAnswer === null : invited)) throw readOnly("this occurrence is view only");
    if (selected.thisAndFuture || !selected.versionTag || act.after !== undefined ||
      (act.scope.kind !== "record" && act.scope.at !== selected.recurrenceId) ||
      (act.scope.kind !== "occurrence" && paired === null)) throw invalid("this occurrence needs its reviewed series and day");
    const master = await holdEventCopy(tx, accountId, cal.id, and(eq(calEvents.uid, selected.uid), eq(calEvents.recurrenceId, "")));
    // A day that stands though its series was called off is changed by itself, in its own component.
    const ownDay = act.kind === "calendar_event_update" && act.scope.kind === "occurrence" && cal.provider === "caldav";
    if (!master || writeRowOf(master, act) !== "series" || master.partial || !master.versionTag || (master.status === "cancelled" && !ownDay) ||
      (exceptionAnswer && !sameAddress(selected.organizer, master.organizer)) ||
      (cal.provider === "caldav" && (master.providerId !== selected.providerId || master.versionTag !== selected.versionTag))) throw readOnly("this occurrence has no writable series");
    await refuseWhileMoving(tx, accountId, master.id);
    event = master;
    exception = { id: selected.id, providerId: selected.providerId, version: selected.versionTag, occurrence: selected.recurrenceId };
  } else if (paired) {
    throw invalid("only a changed occurrence names two reviewed copies");
  }

  // An attendee copy takes only the account's answer. A series is written as a whole or by the days it names.
  // The drain asks the same rule of what it sends, so what it would not send is not recorded.
  if (act.kind === "calendar_event_update" && act.personalSeries) {
    const [guest] = await tx.select({ id: calAttendees.eventId }).from(calAttendees)
      .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id))).limit(1);
    if (cal.provider !== "caldav" || writeRowOf(event) !== "series" || event.myAnswer !== null || guest || !personalSeriesOf(event.original)) {
      throw readOnly("this series is no longer a personal whole-day series");
    }
  }
  const series = writeRowOf(event, act) === "series";
  // A generated occurrence cannot replace a stored exception, even if its guests match.
  const deletingDay = cloud && act.kind === "calendar_event_delete" && act.audience && act.scope.kind === "occurrence"
    ? act.scope.at : undefined;
  const days = changedDaysOf(event, series ? await changedRows(tx, accountId, cal.id, event.uid, deletingDay) : 0);
  const seriesEdit = series && act.kind === "calendar_event_update" && act.audience !== undefined;
  if (act.kind === "calendar_event_answer" && (event.heldBack || event.status === "cancelled"))
    throw readOnly("this invitation is no longer open for an answer");
  if (act.kind === "calendar_event_answer" && act.scope.kind === "occurrence" && !exception) {
    const changed = await holdEventCopy(tx, accountId, cal.id, and(eq(calEvents.uid, event.uid), eq(calEvents.recurrenceId, act.scope.at)));
    if (changed) throw readOnly("this occurrence has its own copy to review");
  }
  if (act.kind === "calendar_event_answer" && act.copy) {
    const addresses = await readOwnAddresses(tx, accountId);
    const identity = await attendeeIdentityOf(tx, accountId, cal, selected, addresses);
    const master = selected.id === event.id ? identity : await attendeeIdentityOf(tx, accountId, cal, event, addresses);
    if (act.copy.calendarId !== cal.id || identity?.attendee !== act.copy.attendee || master?.attendee !== act.copy.attendee)
      throw readOnly("this invitation is no longer the reviewed attendee copy");
  }
  const sharedSeries = seriesEdit && cal.access === "writer" &&
    (cal.provider === "caldav" ? sharedSeriesOf(event.original, ZONES) :
      (cal.provider === "google" || cal.provider === "microsoft") && (event.calendarOrganizer || act.audience?.guests.length === 0));
  const why = writeActRefusal(event, act, days, own, cal.access, exception !== undefined, sharedSeries, cal.provider);
  if (why !== null) throw why.word === "read_only" ? readOnly(why.why) : invalid(why.why);
  const predecessor = o.originSession && act.after && act.base === localDraftBase &&
    writableDraftCalendar(cal) && writeRowOf(event) === "single" &&
    (act.kind === "calendar_event_delete" || act.kind === "calendar_event_update") &&
    act.scope.kind === "record" && !act.audience?.guests.length &&
    (act.kind === "calendar_event_delete"
      ? !act.cancellationMessage
      : !act.invitationMessageId && (act.change.repeat === undefined || act.change.repeat === null) && !act.change.invitees?.length)
    ? await draftPredecessor(tx, accountId, cal, event, act.after, o.originSession)
    : null;
  if (act.kind === "calendar_event_update" && cal.access === "writer") {
    // A local draft can wait for its own create to supply the provider version.
    if (event.partial || (!event.versionTag && !predecessor?.after))
      throw readOnly("this shared copy is incomplete");
    if ((cal.provider === "google" || cal.provider === "microsoft") && !event.calendarOrganizer) {
      const [guest] = await tx.select({ id: calAttendees.eventId }).from(calAttendees)
        .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id),
          sql`lower(trim(${calAttendees.address})) is distinct from ${event.organizer?.trim().toLowerCase() ?? null}`)).limit(1);
      if (guest) throw readOnly("Only the organizer copy supports edits on this shared calendar.");
    }
    if (cal.provider === "caldav" && event.original === null && event.organizer === null &&
        sharedCopyNeedsProtection(event, own, cal.access)) {
      const [guest] = await tx.select({ id: calAttendees.eventId }).from(calAttendees)
        .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id))).limit(1);
      if (guest) throw readOnly("this shared copy is missing its reviewed calendar data");
    }
  }
  if (!exception && seriesEdit && act.scope.kind === "following" && cal.provider !== "caldav" &&
    (days > 0 || excludedOf(event).length > 0)) {
    throw invalid("this calendar cannot carry changed or cancelled occurrences to a new series");
  }
  // A whole series' new start moves its end (UNTIL) with it, as the drain writes it: where it cannot be moved, nothing is recorded.
  const moved = act.kind === "calendar_event_update" && act.scope.kind === "record" && writeRowOf(event) === "series" ? endMovedOf(event, act.change) : undefined;
  if (moved === null) throw invalid("a series that ends on a day keeps its last day: its end cannot be moved with this start");
  // A series is written only in a shape proven where the calendar is, as the drain asks it: the series as it stands, as a change of
  // it leaves it, and as its end before a day leaves it; and a day it names is one of its own.
  const d = shapesOf(cal, o);
  const first = timeOfStored(event.startKind, event.startLocal, event.startZone);
  const rule = writeRowOf(event) === "series" && event.repeatRule !== null ? parseRRule(event.repeatRule) : null;
  const reviewedDelete = act.kind === "calendar_event_delete" && act.audience !== undefined;
  const masterPatch = seriesEdit && act.scope.kind === "record" && act.change.start === undefined && act.change.end === undefined;
  // A listed day has no rule to be proven: the writer finds it in the file and writes it beside the series.
  const listedDay = seriesEdit && act.scope.kind === "occurrence" && cal.provider === "caldav" && writeRowOf(event) === "listed";
  if (series) {
    if ((rule === null && !masterPatch && !listedDay && !(reviewedDelete && act.scope.kind === "record")) || first === null) throw invalid("the repeat is not one this calendar's server was proven to keep");
    const checkingStoredSeries = (act.kind === "calendar_event_answer" && (cloud || (cal.provider === "caldav" && act.scope.kind === "occurrence"))) ||
      (act.kind === "calendar_event_move" && act.audience !== undefined && (cloud || cal.provider === "caldav"));
    // A floating occurrence keeps its own clock and leaves the stored rule untouched.
    const floatingEdit = first.kind === "floating" && act.kind === "calendar_event_update" && act.scope.kind === "occurrence";
    if (!reviewedDelete && !masterPatch && !listedDay && !floatingEdit) assertProven(d, rule, first, seriesEdit || checkingStoredSeries);
  }
  if (act.kind === "calendar_event_update" && act.scope.kind === "record") {
    const c = act.change;
    const after = c.repeat !== undefined ? (c.repeat === null ? null : parseRRule(c.repeat)) : moved !== undefined ? parseRRule(moved) : rule;
    if (!masterPatch || c.repeat !== undefined) assertProven(d, after, c.start === undefined ? first : eventTimeOf(storedTime(c.start)), seriesEdit, c.repeat !== undefined);
  }
  if (act.kind === "calendar_event_delete" && rule !== null && first !== null &&
    !repeatDeleteScopes(d.place, rule, first, ZONES, d.now, d.proven, reviewedDelete).includes(act.scope.kind)) {
    throw invalid("this delete scope is not supported for the stored series");
  }
  const firstEnd = timeOfStored(event.endKind, event.endLocal, event.endZone) ?? implicitSeriesEnd(first, event.duration, ZONES);
  if ("scope" in act && act.scope.kind !== "record" && rule !== null && first !== null && firstEnd !== null) {
    // A day of it at a clock time that is not its own (the night the clocks go forward over that time) is named by no write, one day
    // or the days from it on, whatever today is: where it would be written is a guess. The drain refuses the same.
    if (offItsClock({ first, firstEnd, rule }, act.scope.at, ZONES)) {
      throw invalid("a day at a clock time that does not exist that night (the clocks go forward over it) is not written");
    }
    // A day it names is one of its own: one its rule names, not one it excludes. (A day's cancel of a day it does not have is done
    // as it stands, as the drain finds it done.)
    if (act.kind !== "calendar_event_delete" || act.scope.kind === "following") {
      if (isDayOf({ first, firstEnd, rule }, exception ? [] : excludedOf(event), act.scope.at, ZONES) === false) throw invalid("the series has no such day");
    }
    if (act.scope.kind === "following") {
      const at = /^\d{1,16}$/.test(act.scope.at) ? Number(act.scope.at) : Number.NaN;
      assertProven(d, Number.isSafeInteger(at) ? endedRule(rule, first, at, ZONES) : null, first, seriesEdit || reviewedDelete);
    }
  }
  let transfer: CalendarTransfer | undefined;
  if (act.kind === "calendar_event_move") {
    const to = await holdCalendar(tx, accountId, act.toCalendarId);
    if (to.id === cal.id) throw invalid("another calendar is required");
    assertWritable(to);
    const native = to.connectionId === cal.connectionId &&
      ((cal.provider === "google" && verifiedOrganizer(event.organizer, own)) ||
        (cal.provider === "caldav" && cal.nativeMove && to.nativeMove));
    if (native) {
      if (act.copyThenRemove) throw readOnly("this calendar requires the provider’s native move");
    } else {
      if (!act.copyThenRemove) throw readOnly("choose the destination again to confirm the move");
      transfer = await transferOf(tx, accountId, cal, to, event, days, act);
    }
  }
  // While a press on a day and the days after it is half carried out on this series (its first part is not done, and the series'
  // record ends exactly where it ends it), no other write may end, remove or re-shape the series: that press's own end could no
  // longer be found its own, and its days would be nowhere for good. It is tried again, or let go, first (the fourth recheck's
  // finding of a later press on an earlier day; the fifth's, of the whole series removed: that ends it too).
  const reshapes = ("scope" in act && act.scope.kind === "following")
    || (act.kind === "calendar_event_update" && act.scope.kind === "record" && (act.change.repeat !== undefined || act.change.start !== undefined))
    || act.kind === "calendar_event_move"
    || (act.kind === "calendar_event_delete" && act.scope.kind === "record");
  if (reshapes && rule !== null && first !== null && await halfCarriedOut(tx, accountId, event, rule, first)) {
    throw new ServiceError("calendar_write_left", 409, "a change of the days from a day on is half done on this series: it is tried again or let go first");
  }
  const deletion = act.kind === "calendar_event_delete" ? predecessor : null;
  const standingWrite = deletion ? { after: deletion.after, refusal: null }
    : exception
      ? { after: null, refusal: (Date.parse(paired?.[0] ?? act.base) !== ms(selected.updatedAt) ||
        (paired && Date.parse(paired[1]) !== ms(event.updatedAt))) ? "version_stale" as const : null }
      : await standing(tx, accountId, event, act, seriesEdit, cal.provider === "microsoft" && act.kind === "calendar_event_answer");
  const fresh = !series && !exception && event.versionTag && act.kind === "calendar_event_update" &&
    act.scope.kind === "record" && !act.invitationMessageId && Date.parse(act.base) === ms(event.updatedAt) &&
    (standingWrite.after === null || standingWrite.refusal === "earlier_refused")
    ? await planFreshEdit(tx, accountId, act, standingWrite.after) : null;
  const replaced = fresh?.replaced ?? [];
  const after = fresh ? null : standingWrite.after;
  let refusal = fresh ? null : standingWrite.refusal;
  // A rapid series of edits can fill every slot before the worker returns. Leave the next
  // press durable on the device until its pending predecessor frees a slot.
  await assertRoom(tx, accountId, event.id,
    act.kind === "calendar_event_update" && after !== null && refusal === null);
  if (series && act.kind === "calendar_event_update" &&
      !(event.versionTag && (exception && cal.provider !== "caldav"
        ? await confirmedSeriesEdit(tx, accountId, cal, selected, act, d) &&
          (act.scope.kind === "occurrence" || await confirmedSeriesEdit(tx, accountId, cal, event, act, d))
        : await confirmedSeriesEdit(tx, accountId, cal, event, act, d)))) {
    refusal = "version_stale";
  }
  let seriesCancellation: SeriesCancellation | undefined;
  if (!deletion && (act.kind === "calendar_event_delete" || (act.kind === "calendar_event_move" && !transfer))) {
    const guestSource = deletingDay ? selected : event;
    const deleteGuests = !event.partial && cloud
      ? await tx.select({ address: calAttendees.address, name: calAttendees.name }).from(calAttendees)
        .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, guestSource.id)))
      : undefined;
    const wholeChangedCloud = act.kind === "calendar_event_delete" && act.scope.kind === "record" &&
      series && days > 0 && act.audience && (cal.provider === "google" || cal.provider === "microsoft");
    if (wholeChangedCloud && act.kind === "calendar_event_delete" && act.audience) {
      const changed = await changedSeriesAudience(tx, accountId, { ...event, calendarId: cal.id });
      const master = cloudDeleteMembers(d.place, { ...event, deleteGuests, unchangedSeries: true }, true, { kind: "record" });
      const union = master && changed && deleteAudienceOf([...master, ...changed.members], { kind: "record" });
      if (changed && union && sameDeleteAudience(union.audience, act.audience)) {
        seriesCancellation = { overrides: changed.overrides, message: act.cancellationMessage ?? "" };
      }
    }
    if (exceptionDelete && act.kind === "calendar_event_delete") {
      const changed = await changedSeriesAudience(tx, accountId, { ...event, calendarId: cal.id });
      const day = changed?.members.find(member => String(member.at) === selected.recurrenceId);
      const reviewed = day && deleteAudienceOf([{ ...day, at: null }], act.scope);
      if (!reviewed || !act.audience || !sameDeleteAudience(reviewed.audience, act.audience)) refusal = "version_stale";
    }
    // Moves and deletes already checked their revision in standing or against both copies of an exception.
    if (!event.versionTag ||
      !(seriesCancellation || confirmedDeleteAudience(d.place, { ...event, deleteGuests,
        unchangedSeries: !!exceptionDelete || days === 0 ||
          (cal.provider === "google" && reviewedDelete && act.scope.kind === "following") ||
          (act.kind === "calendar_event_delete" && act.scope.kind === "occurrence" &&
          days === excludedOf(event).length) }, series,
        act.kind === "calendar_event_delete" ? act.scope : { kind: "record" }, act.audience, ZONES) ||
        (act.kind === "calendar_event_delete" && act.audience === undefined &&
          sharedCalDavCalendar(cal.access, cal.provider) && wholeSingleEvent(event.original)))) {
      refusal = "version_stale";
    }
  }
  if ((act.kind === "calendar_event_update" || act.kind === "calendar_event_delete") && act.scope.kind === "following") {
    return recordFollowing(tx, accountId, key, act, event, cal, { after, refusal }, d, seriesEdit, exception);
  }
  const payload: CalendarWritePayload = {
    ...writePayloadOf(act, after, null, exception),
    ...(deletion && { followDelete: true }),
    ...(predecessor && act.kind === "calendar_event_update" && { draftSession: o.originSession }),
    ...(cal.provider === "microsoft" && act.kind === "calendar_event_answer" && {
      answerDispatch: { phase: "ready" }, ...(o.resendOf !== undefined && { resendsReply: true }),
    }),
    ...(seriesCancellation && { seriesCancellation }), ...(transfer && { transfer }),
  };
  const made = await insertRow(tx, {
    accountId, calendarId: cal.id, eventId: event.id, op: OP[act.kind], payload, baseVersionTag: deletion?.after ? null : event.versionTag,
    idempotencyKey: key, state: refusal === null ? "pending" : "refused", refusal,
  });
  if (made === null) {
    if (o.resendOf !== undefined) throw new ServiceError("idempotency_replay", 409, "this key was used for another calendar act");
    return (await replayed(tx, accountId, key, act))!;
  }
  // Keep the original refusal for replays, without keeping a retryable write or its contents.
  for (const { row, old } of replaced) {
    await tx.update(calWrites).set({
      state: "applied", refusal: null, updatedAt: sql`now()`,
      payload: { fingerprint: calendarActFingerprint(old), supersededEdit: row.refusal },
    }).where(and(eq(calWrites.accountId, accountId), eq(calWrites.id, row.id)));
  }
  return {
    receipt: { id: made.id, key, state: refusal === null ? "pending" : "refused", reason: refusal },
    eventIds: exception ? [event.id, exception.id] : [event.id],
    changes: [{ kind: "calendar_event", id: event.id, op: "update" }],
    wake: refusal === null ? cal.connectionId : null,
  };
}

async function confirmedSeriesEdit(
  tx: Tx,
  accountId: string,
  cal: HeldCalendar,
  event: { readonly id: string; readonly original: string | null; readonly organizer: string | null; readonly partial: boolean },
  act: Extract<CalendarEventAct, { kind: "calendar_event_update" }>,
  d: DoorShapes,
): Promise<boolean> {
  if (event.partial) return false;
  const people = await tx.select({ address: calAttendees.address }).from(calAttendees)
    .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id)));
  const organizer = event.organizer?.trim().toLowerCase() ?? null;
  const guests = [...new Set(people.map((p) => p.address.trim().toLowerCase()).filter((address) => address !== organizer))].sort();
  if (!act.audience) return guests.length === 0 &&
    (cal.provider !== "caldav" || event.original === null ||
      confirmedDeleteAudience(d.place, event, true, act.scope, undefined, ZONES) !== null);
  if (cal.provider === "caldav" && event.original !== null) {
    return confirmedDeleteAudience(d.place, event, true, act.scope, act.audience, ZONES) !== null;
  }
  return organizer === act.audience.organizer &&
    JSON.stringify(guests) === JSON.stringify([...act.audience.guests].sort());
}

/**
 * Is a press on a day and the days after it half carried out on this series: its first part not done (owed with an attempt
 * counted, or shown refused and not for its copy, where an attempt of it may have landed unheard: the rule the retry asks too),
 * and the series' record, on another version than the press was made on, ending exactly where that press ends it?
 */
async function halfCarriedOut(
  tx: Tx, accountId: string, event: { readonly id: string; readonly versionTag: string | null },
  rule: import("@ohmail/cal-core").RRule, first: import("@ohmail/cal-core").EventTime,
): Promise<boolean> {
  if (rule.until === null) return false;
  const rows = await tx.select({ state: calWrites.state, refusal: calWrites.refusal, attempts: calWrites.attempts, payload: calWrites.payload, base: calWrites.baseVersionTag })
    .from(calWrites).where(and(eq(calWrites.accountId, accountId), eq(calWrites.eventId, event.id), or(eq(calWrites.state, "pending"), eq(calWrites.state, "refused"))));
  for (const r of rows) {
    if (r.attempts <= 0 || r.base === event.versionTag) continue;
    // Refused on its only attempt with a word that is no word for time: the provider answered it, and nothing of it landed.
    if (r.state === "refused" && !mayHaveLanded(r)) continue;
    const p = parseWritePayload(r.payload);
    if (p === null || p.part?.n !== 1 || p.act.kind !== "calendar_event_update" || p.act.scope.kind !== "following") continue;
    if (r.state === "refused" && await refusedForItsCopy(tx, accountId, r)) continue;
    const at = /^\d{1,16}$/.test(p.act.scope.at) ? Number(p.act.scope.at) : Number.NaN;
    const ended = Number.isSafeInteger(at) ? endedRule(rule, first, at, ZONES) : null;
    if (ended !== null && formatRRule(ended) === formatRRule(rule)) return true;
  }
  return false;
}

/** The series' row as a press on a day and the days after it reads it. */
interface FollowingRow {
  readonly id: string;
  readonly versionTag: string | null;
  readonly repeatRule: string | null;
  readonly excludedDates: unknown;
  /** The days the series cancels by a component of their own, read off its stored text. */
  readonly cancelled: readonly import("@ohmail/cal-core").EventTime[];
  readonly startKind: string;
  readonly startLocal: string;
  readonly startZone: string | null;
  readonly startsAt: Date;
  readonly duration: string | null;
  readonly endKind: string | null;
  readonly endLocal: string | null;
  readonly endZone: string | null;
  readonly title: string;
  readonly notes: string | null;
  readonly place: string | null;
  readonly callLink: string | null;
  readonly busy: boolean;
  readonly private: boolean;
}

const stored = (kind: string, value: string, zone: string | null): CalendarTime =>
  (zone === null ? { kind: kind as CalendarTime["kind"], value } : { kind: kind as CalendarTime["kind"], value, zone });

/** A stored time as the calendar core reads it. */
const timeOfStored = (kind: string | null, value: string | null, zone: string | null) =>
  (kind === null || value === null ? null : eventTimeOf(stored(kind, value, zone)));

/**
 * Every day a stored series excludes, as the writer reads them off its text: the days its EXDATE
 * lines name (the store's field), and the days it cancels by a component of their own (read off
 * the stored text, `storedObjectFacts`).
 */
const excludedOf = (
  row: { readonly excludedDates: unknown; readonly cancelled: readonly import("@ohmail/cal-core").EventTime[] },
): import("@ohmail/cal-core").EventTime[] => [
  ...(Array.isArray(row.excludedDates) ? row.excludedDates as import("@ohmail/cal-core").StoredTime[] : []).flatMap((t) => eventTimeOf(t) ?? []),
  ...row.cancelled,
];

/**
 * The rule a whole series' change writes where it names a new start and no repeat: the series' own,
 * its end (UNTIL) moved with the start so that its last day stays its last (`movedRule`, the drain's
 * own reckoning); `undefined` where the change moves no start; `null` where the end cannot be moved.
 */
function endMovedOf(
  row: Pick<FollowingRow, "repeatRule" | "startKind" | "startLocal" | "startZone" | "endKind" | "endLocal" | "endZone" | "duration">,
  change: Partial<CalendarEventFields>,
): string | undefined | null {
  if (change.start === undefined || change.repeat !== undefined || row.repeatRule === null) return undefined;
  const first = timeOfStored(row.startKind, row.startLocal, row.startZone);
  const firstEnd = timeOfStored(row.endKind, row.endLocal, row.endZone) ?? implicitSeriesEnd(first, row.duration, ZONES);
  const rule = parseRRule(row.repeatRule);
  const to = eventTimeOf(storedTime(change.start));
  if (first === null || firstEnd === null || rule === null || to === null) return null;
  const moved = movedRule(rule, first, firstEnd, first, to, ZONES);
  return moved === null ? null : moved === rule ? undefined : formatRRule(moved);
}

/**
 * The series a day and the days after it become: the series' own fields as the store holds them,
 * from that day (`at`, the moment it was first at) on, with the person's change over them; its
 * start, end and repeat as the drain reckons them (`continuedSeries`: a count goes on with what is
 * left of it, an end on a day moves with a new time). `null` where the days cannot be carried so: a
 * series that is neither whole days nor a clock time in a zone, a count with nothing left, or an end
 * that cannot be moved (a new start on another day than the one pressed, with no repeat named).
 */
function followingFields(row: FollowingRow, at: number, change: Partial<CalendarEventFields>, alarms: readonly number[]): CalendarEventFields | null {
  const first = timeOfStored(row.startKind, row.startLocal, row.startZone);
  const firstEnd = timeOfStored(row.endKind, row.endLocal, row.endZone) ?? implicitSeriesEnd(first, row.duration, ZONES);
  const rule = row.repeatRule === null ? null : parseRRule(row.repeatRule);
  if (first === null || firstEnd === null || rule === null) return null;
  const named = {
    ...(change.start === undefined ? {} : { start: eventTimeOf(storedTime(change.start)) ?? undefined }),
    ...(change.end === undefined ? {} : { end: eventTimeOf(storedTime(change.end)) ?? undefined }),
    ...(change.repeat === undefined || change.repeat === null ? {} : { rule: parseRRule(change.repeat) ?? undefined }),
  };
  const next = continuedSeries({ first, firstEnd, rule }, at, named, ZONES);
  if (next === null) return null;
  // The days the series excludes from that day on go with those days, moved as the writer moves them; where they cannot go (a start
  // on another day, or whole days going on at a clock time or on another day), the writer would make no series of them, and nothing
  // of the press is recorded (the writer refuses the same, from the same reckoning, before it sends anything).
  const cut = clockOf(first, at, ZONES);
  if (cut === null || carriedExclusions(cut, excludedOf(row), next.start, ZONES) === null) {
    throw invalid("the days the series excludes from that day on go with them only on that day: a new start on another day, or whole days going on at a clock time, is not taken");
  }
  return {
    title: change.title ?? row.title,
    start: storedTimeOf(next.start) as CalendarTime,
    end: storedTimeOf(next.end) as CalendarTime,
    notes: change.notes !== undefined ? change.notes : row.notes,
    place: change.place !== undefined ? change.place : row.place,
    callLink: change.callLink !== undefined ? change.callLink : row.callLink,
    busy: change.busy ?? row.busy,
    private: change.private ?? row.private,
    repeat: formatRRule(next.rule),
    invitees: [],
    alarms: change.alarms ?? [...alarms],
  };
}

/**
 * A press on a day of a series and the days after it: two rows under one press. The first (`K`)
 * ends the series before that day; the second (`K:2`, after the first) makes the series those days
 * become, under the device's `newEventId`, whose row stands in the store as the person wants it
 * until the provider names it. A removal of those days is the first alone. Refused at the door, the
 * press is the first row alone, refused, and nothing is made.
 */
async function recordFollowing(
  tx: Tx, accountId: string, key: string, act: Exclude<CalendarEventAct, { kind: "calendar_event_create" | "calendar_event_move" | "calendar_event_answer" }>,
  event: FollowingRow & { readonly uid: string; readonly organizer: string | null }, cal: HeldCalendar, standing: { readonly after: string | null; readonly refusal: CalendarWriteFault | null },
  d: DoorShapes, editing = false, exception?: CalendarWriteException,
): Promise<EnqueuedCalendarWrite> {
  if (act.scope.kind !== "following") throw invalid("a day and the days after it are named by a following scope");
  const at = /^\d{1,16}$/.test(act.scope.at) ? Number(act.scope.at) : Number.NaN;
  if (!Number.isSafeInteger(at) || at <= event.startsAt.getTime()) throw invalid("a day and the days after it are named by a moment after the series' first day");
  // The new series keeps the series' invitees as they are invited (each hears of it from the provider, as of the series' end);
  // its organizer's own line is no invitee of it: the writer keeps it as it is.
  const people = (await tx.select({ address: calAttendees.address, name: calAttendees.name, role: calAttendees.role }).from(calAttendees)
    .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, event.id))))
    .filter((p) => event.organizer === null || p.address.toLowerCase() !== event.organizer.toLowerCase());
  // The writer carries each invitee's line as the series has it, its role among it; the new series' wanted record shows a chair
  // as required, one there for information as optional, and a room or a resource as the booking it is.
  const invitees = people.map((p) => p.role === "resource"
    ? { address: p.address, name: p.name, role: "required" as const, resource: true as const }
    : { address: p.address, name: p.name, role: p.role === "optional" || p.role === "info" ? "optional" as const : "required" as const });
  const twoParts = act.kind === "calendar_event_update";
  let made: {
    readonly act: Extract<CalendarEventAct, { kind: "calendar_event_create" }>; readonly fields: CalendarEventFields; readonly named: readonly ContinuedField[];
  } | null = null;
  if (twoParts) {
    if (act.scope.kind !== "following" || key.length > L.keyChars - 2) throw new ServiceError("idempotency_key_required", 400, "a press of two parts carries a key of at most 62 characters");
    const alarms = await tx.select({ m: calAlarms.minutesBefore }).from(calAlarms).where(and(eq(calAlarms.accountId, accountId), eq(calAlarms.eventId, event.id)));
    const carried = followingFields(event, at, act.change, [...new Set(alarms.map((a) => a.m))].sort((x, y) => x - y));
    const fields = carried === null ? null : { ...carried, invitees };
    const newRepeat = act.change.repeat != null;
    const create = fields === null ? null : parseCalendarAct({
      kind: "calendar_event_create", eventId: act.scope.newEventId, calendarId: cal.id, event: fields,
      ...(newRepeat && { repeatSelected: true }),
    });
    if (fields === null || create === null || create.kind !== "calendar_event_create") throw invalid("the days from that day on cannot be carried as a series of their own");
    // The drain also checks the replacement repeat before writing either part.
    assertProven(d, fields.repeat === null ? null : parseRRule(fields.repeat), eventTimeOf(storedTime(fields.start)), editing, newRepeat);
    // The new series is made from the series' own component: of the act's fields, only the ones the person named are written anew.
    const named = CONTINUED_FIELDS.filter((f) => act.change[f] !== undefined);
    made = { act: checkedAct(create) as Extract<CalendarEventAct, { kind: "calendar_event_create" }>, fields, named };
    if (await openCount(tx, accountId, null) + 2 > L.openPerAccount) throw new ServiceError("calendar_writes_full", 409, "too many calendar writes are waiting");
  }
  const { after, refusal } = standing;
  const first = await insertRow(tx, {
    accountId, calendarId: cal.id, eventId: event.id, op: OP[act.kind], payload: writePayloadOf(act, after, twoParts ? { of: key, n: 1 } : null, exception),
    baseVersionTag: event.versionTag, idempotencyKey: key, state: refusal === null ? "pending" : "refused", refusal,
  });
  if (first === null) return (await replayed(tx, accountId, key, act))!;
  const receipt: CalendarWriteReceipt = { id: first.id, key, state: refusal === null ? "pending" : "refused", reason: refusal };
  if (made === null || refusal !== null) {
    return { receipt, eventIds: [event.id], changes: [{ kind: "calendar_event", id: event.id, op: "update" }], wake: refusal === null ? cal.connectionId : null };
  }
  const second = await insertRow(tx, {
    accountId, calendarId: cal.id, eventId: made.act.eventId, op: "create",
    payload: writePayloadOf(made.act, first.id, { of: key, n: 2, from: { eventId: event.id, at: act.scope.at, named: made.named,
      ...(act.kind === "calendar_event_update" && act.personalSeries && { personalSeries: true }),
      confirmed: true } }),
    baseVersionTag: null, idempotencyKey: `${key}:2`, state: "pending",
  });
  if (second === null) throw invalid("the second part of this press is recorded already");
  await insertWanted(tx, accountId, cal.id, made.act.eventId, second.id, made.act.event);
  return {
    receipt,
    eventIds: [event.id, made.act.eventId],
    changes: [{ kind: "calendar_event", id: event.id, op: "update" }, { kind: "calendar_event", id: made.act.eventId, op: "create" }],
    wake: cal.connectionId,
  };
}

// ── the routes' doors ────────────────────────────────────────────────────────────

async function echo(ctx: ServiceContext, write: CalendarWriteReceipt | null, eventIds: readonly string[]): Promise<CalendarWriteAnswer> {
  const built = await CALENDAR_BUILDERS.calendar_event(ctx.db, ctx.accountId, eventIds);
  const events: CalendarEventRecord[] = eventIds.flatMap((id) => built.get(id) ?? []);
  return { write, events };
}

/**
 * `POST /calendar/writes`: the act recorded under the press's key, answered with where it stands
 * and the records of the events it touched (the device's read-your-writes echo). `seq` is the
 * change recorded, including the event sequence on an applied Hide replay.
 */
/**
 * A change of an event's guests keeps the rooms and resources booked for it. An app that knows them
 * sends each one back marked; an older one sends them unmarked, or not at all (it wrote back only the
 * people it could change). A stored room the change names is a room; one it does not name stays.
 */
async function withStoredRooms(tx: Tx, accountId: string, act: CalendarEventAct): Promise<CalendarEventAct> {
  if (act.kind !== "calendar_event_update" || act.change.invitees === undefined) return act;
  const rooms = await tx.select({ address: calAttendees.address, name: calAttendees.name }).from(calAttendees)
    .where(and(eq(calAttendees.accountId, accountId), eq(calAttendees.eventId, act.eventId), eq(calAttendees.role, "resource")));
  if (rooms.length === 0) return act;
  const isRoom = new Set(rooms.map((r) => r.address.toLowerCase()));
  const named = new Set(act.change.invitees.map((p) => p.address.toLowerCase()));
  const invitees = [
    ...act.change.invitees.map((p) => (isRoom.has(p.address.toLowerCase()) ? { ...p, role: "required" as const, resource: true as const } : p)),
    ...rooms.filter((r) => !named.has(r.address.toLowerCase())).map((r) => ({ address: r.address, name: r.name, role: "required" as const, resource: true as const })),
  ];
  return { ...act, change: { ...act.change, invitees } };
}

export async function recordCalendarWrite(
  ctx: ServiceContext, key: string, body: unknown,
  o: { readonly proven?: ProvenRepeats; readonly fixes?: CalendarRollout; readonly capabilities?: CalendarRollout } = {},
): Promise<{ answer: CalendarWriteAnswer; seq: bigint | null }> {
  const act = checkedAct(body);
  await requireCalendarOn(ctx);
  const done = await withAccountTx(ctx, async (tx) => {
    const kept = await withStoredRooms(tx, ctx.accountId, act);
    const q = await enqueueCalendarWrite(tx, { key, act: kept }, {
      now: ctx.now().getTime(), proven: o.proven, fixes: o.fixes, capabilities: o.capabilities,
      originSession: ctx.sessionId ? createHash("sha256").update(ctx.sessionId).digest("hex") : undefined,
    });
    const seqs = q.changes.length > 0 ? await recordCalendarChanges(tx, ctx.accountId, q.changes) : [];
    if (seqs.length === 0 && act.kind === "calendar_event_delete" && act.hide && q.receipt.state === "applied") {
      const [write] = await tx.select({ eventId: calWrites.eventId }).from(calWrites)
        .where(and(eq(calWrites.id, q.receipt.id), eq(calWrites.accountId, ctx.accountId)));
      if (write?.eventId) {
        const [change] = await tx.select({ seq: changeLog.seq }).from(changeLog)
          .where(and(eq(changeLog.accountId, ctx.accountId), eq(changeLog.entityType, "calendar_event"),
            eq(changeLog.entityId, write.eventId))).orderBy(desc(changeLog.seq)).limit(1);
        return { q, seq: change?.seq ?? null };
      }
    }
    return { q, seq: seqs.at(-1) ?? null };
  });
  if (done.q.wake !== null) await wakeCalendarConnection(ctx, done.q.wake);
  const ids = done.q.eventIds.length > 0 ? done.q.eventIds : await eventsOfWrite(ctx, done.q.receipt.id);
  return { answer: await echo(ctx, done.q.receipt, ids), seq: done.seq };
}

async function eventsOfWrite(ctx: ServiceContext, writeId: string): Promise<string[]> {
  const [row] = await ctx.db.select({ eventId: calWrites.eventId }).from(calWrites)
    .where(and(eq(calWrites.id, writeId), eq(calWrites.accountId, ctx.accountId))).limit(1);
  return row?.eventId == null ? [] : [row.eventId];
}

interface WriteRowHeld {
  readonly id: string;
  readonly key: string;
  readonly eventId: string | null;
  readonly calendarId: string;
  readonly op: string;
  readonly provider: string;
  readonly state: string;
  readonly refusal: string | null;
  readonly attempts: number;
  readonly payload: unknown;
}

/** A write of this account under lock, its calendar's connection held first; another account's id is not found. */
async function heldWrite(tx: Tx, accountId: string, writeId: string, holdEvent = false): Promise<WriteRowHeld> {
  const [seen] = await tx.select({ calendarId: calWrites.calendarId, eventId: calWrites.eventId }).from(calWrites)
    .where(and(eq(calWrites.id, writeId), eq(calWrites.accountId, accountId))).limit(1);
  if (seen === undefined) throw notFound();
  const calendar = await holdCalendar(tx, accountId, seen.calendarId);
  // Recording on an event takes its lock before touching the queue, including a repeat of the same answer.
  if (holdEvent && seen.eventId !== null) await dialect(tx).forUpdate(tx.select({ id: calEvents.id }).from(calEvents)
    .where(and(eq(calEvents.id, seen.eventId), eq(calEvents.accountId, accountId), eq(calEvents.calendarId, calendar.id))), { mode: "update" });
  const [row] = await dialect(tx).forUpdate(tx.select({
    id: calWrites.id, key: calWrites.idempotencyKey, eventId: calWrites.eventId, calendarId: calWrites.calendarId, op: calWrites.op,
    state: calWrites.state, refusal: calWrites.refusal, attempts: calWrites.attempts, payload: calWrites.payload,
  }).from(calWrites).where(and(eq(calWrites.id, writeId), eq(calWrites.accountId, accountId))).limit(1), { mode: "update" });
  if (row === undefined) throw notFound();
  return { ...row, provider: calendar.provider };
}

/**
 * Was this write refused for the copy it was made on, itself or through
 * the write it waited for? Such a change is never sent again: its row's version is the one it was
 * refused against, or (refused at the door) one the device never held.
 */
async function refusedForItsCopy(tx: Tx, accountId: string, row: Pick<WriteRowHeld, "refusal" | "payload">): Promise<boolean> {
  let at = row;
  for (let hops = 0; hops <= L.refusedPerEvent; hops++) {
    if (at.refusal === "version_stale" || at.refusal === "answer_changed") return true;
    const after = at.refusal === "earlier_refused" ? parseWritePayload(at.payload)?.after ?? null : null;
    if (after === null) return false;
    const [prev] = await tx.select({ refusal: calWrites.refusal, payload: calWrites.payload }).from(calWrites)
      .where(and(eq(calWrites.id, after), eq(calWrites.accountId, accountId))).limit(1);
    if (prev === undefined) return false;
    at = prev;
  }
  return false;
}

/**
 * The open writes that wait for `head`, directly or through another: they were made on what it would
 * write. Of any event: the second part of a press on a day and the days after it is the new series'.
 */
async function followersOf(tx: Tx, accountId: string, head: Pick<WriteRowHeld, "id">): Promise<string[]> {
  const open = await tx.select({ id: calWrites.id, payload: calWrites.payload }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), inArray(calWrites.state, ["pending", "refused"]),
  ));
  const chain = new Set([head.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of open) {
      const after = parseWritePayload(r.payload)?.after ?? null;
      if (after !== null && chain.has(after) && !chain.has(r.id)) {
        chain.add(r.id);
        grew = true;
      }
    }
  }
  chain.delete(head.id);
  return [...chain];
}

async function rearmWrite(
  tx: Tx, accountId: string, row: Pick<WriteRowHeld, "id" | "eventId">,
  attempts = 0, payload?: CalendarWritePayload, options?: { readonly rearmFollowers: boolean; readonly archived: boolean },
): Promise<string[]> {
  const followers = options?.rearmFollowers === false ? [] : await followersOf(tx, accountId, row);
  const again = { state: "pending", refusal: null, attempts: 0, nextAttemptAt: null, updatedAt: sql`now()` } as const;
  await tx.update(calWrites).set({ ...again,
    ...(payload ? { payload } : options?.archived ? { payload: sql`${calWrites.payload} - 'dismissedReply'` } : {}), attempts,
  })
    .where(and(eq(calWrites.id, row.id), eq(calWrites.accountId, accountId)));
  const touched = new Set(row.eventId === null ? [] : [row.eventId]);
  if (followers.length > 0) {
    const back = await tx.update(calWrites).set(again).where(and(
      eq(calWrites.accountId, accountId), inArray(calWrites.id, followers), eq(calWrites.refusal, "earlier_refused"),
    )).returning({ eventId: calWrites.eventId });
    for (const r of back) if (r.eventId !== null) touched.add(r.eventId);
  }
  // Check the entire rearmed chain in this transaction, including a split's new event.
  if (await openCount(tx, accountId, null) > L.openPerAccount)
    throw new ServiceError("calendar_writes_full", 409, "too many calendar writes are waiting");
  for (const eventId of touched) {
    if (await openCount(tx, accountId, eventId) > L.openPerEvent)
      throw new ServiceError("calendar_writes_full", 409, "too many calendar writes are waiting");
  }
  return [...touched];
}

/**
 * The refusals after which an attempt of a write may have landed at the provider unheard: the words that wait for time (the
 * worker's word plan: a provider throttling, down, or never heard back), and `expired` (too old, after an attempt of that kind).
 */
const UNHEARD: readonly CalendarWriteFault[] = ["throttled", "unavailable", "timeout", "connection_failed", "host_unresolved", "unknown", "expired"];
const MAY_HAVE_LANDED: ReadonlySet<string> = new Set(UNHEARD);
/** May an attempt of this write have landed at the provider unheard: more than one claimed, or its only one refused with such a word? */
const mayHaveLanded = (row: { readonly attempts: number; readonly refusal: string | null }): boolean =>
  row.attempts > 0 && (row.attempts > 1 || (row.refusal !== null && MAY_HAVE_LANDED.has(row.refusal)));

/** Does this write wait for one (`after`) that is not done: owed or refused? */
async function waitsOnUndone(tx: Tx, accountId: string, row: Pick<WriteRowHeld, "payload">): Promise<boolean> {
  const after = parseWritePayload(row.payload)?.after ?? null;
  if (after === null) return false;
  const [prev] = await tx.select({ state: calWrites.state, payload: calWrites.payload }).from(calWrites).where(and(eq(calWrites.id, after), eq(calWrites.accountId, accountId))).limit(1);
  return prev !== undefined && (prev.state !== "applied" || supersededEdit(prev.payload) !== null);
}

async function resendOutlookReply(
  tx: Tx, accountId: string, row: WriteRowHeld, key: string, now: number,
): Promise<EnqueuedCalendarWrite> {
  if (!isWriteKey(key)) throw invalid("a reply resend requires a calendar write key");
  const unavailable = () => new ServiceError("calendar_write_left", 409, "this reply is no longer awaiting a resend");
  if (row.provider !== "microsoft" || row.op !== "answer" || row.eventId === null) throw unavailable();
  const [known] = await tx.select(writeKeyFields()).from(calWrites)
    .where(and(eq(calWrites.accountId, accountId), eq(calWrites.idempotencyKey, key))).limit(1);
  if (known) {
    if (replyResentAs(row.payload) !== known.id) {
      throw new ServiceError("idempotency_replay", 409, "this key was used for another calendar act");
    }
    return { receipt: receiptOf(key, replyOutcome(known)), eventIds: [row.eventId], changes: [], wake: null };
  }
  const payload = parseWritePayload(row.payload);
  const act = payload?.act;
  if (!payload || row.state !== "refused" || row.refusal === "answer_changed" || act?.kind !== "calendar_event_answer" ||
    (act.eventId !== row.eventId && act.eventId !== payload.exception?.id) ||
    !(payload.resendsReply || row.refusal === "answer_unconfirmed" && outlookReplyMayHaveDispatched(payload, row))) throw unavailable();
  const event = await holdEventCopy(tx, accountId, row.calendarId, eq(calEvents.id, row.eventId));
  const dispatch = payload.answerDispatch;
  if (!event || !event.versionTag || (dispatch && dispatch.phase !== "ready" && dispatch.source !== event.providerId)) throw unavailable();

  const at = act.scope.kind === "occurrence" ? act.scope.at : null;
  const current = (await outlookReplyRows(tx, accountId, row.calendarId, row.eventId)).find((candidate) => {
    const appliedAt = appliedReplyAt(candidate.payload);
    if (appliedAt !== undefined) return at === null || appliedAt === null || appliedAt === at;
    const other = parseWritePayload(candidate.payload)?.act;
    return other?.kind === "calendar_event_answer" && (at === null || other.scope.kind === "record" || other.scope.at === at);
  });
  if (current?.id !== row.id) throw unavailable();

  // Replay of this press points to its own queue row, even after a later explicit resend.
  const day = at === null ? null : await holdEventCopy(tx, accountId, row.calendarId,
    and(eq(calEvents.uid, event.uid), eq(calEvents.recurrenceId, at)));
  const { after: _after, ...choice } = act;
  const seriesBase = event.updatedAt.toISOString();
  const fresh = await recordOnEvent(tx, accountId, key, {
    ...choice, eventId: day?.id ?? event.id, base: day === null ? seriesBase : `${day.updatedAt.toISOString()}/${seriesBase}`,
  }, { now, proven: PROVEN_REPEATS, resendOf: row.id });
  await tx.update(calWrites).set({
    state: "applied", refusal: null, nextAttemptAt: null, updatedAt: sql`now()`,
    payload: { fingerprint: calendarActFingerprint(act), replyResentAs: fresh.receipt.id },
  }).where(and(eq(calWrites.id, row.id), eq(calWrites.accountId, accountId)));
  return fresh;
}

/**
 * `POST /calendar/writes/:id/retry`: a refused write is owed again, with the writes that were
 * refused only because they waited for it. A write still owed answers as it stands. A change
 * refused for the copy it was made on is not retried ("keep mine" is a new act, made on the copy
 * the store holds now), and neither is a write that waited for one. A write refused only because
 * the one it waited for was is not retried alone while that one stays refused: its version is the
 * one the store held when it was recorded, which its device may never have held. It goes again
 * with that one's retry. A series' end claimed before goes again as a later attempt (one attempt
 * counted) only where an attempt of it may have landed unheard: where it was refused with a word that
 * waits for time, or `expired`, or more than one attempt of it was claimed. Owed so, it is not let go
 * until the drain answers it. Refused with any other word on its only attempt (the provider answered
 * it, or nothing of it was sent), it goes again from its first attempt, and takes no end it finds at
 * the provider for its own.
 */
export async function retryCalendarWrite(ctx: ServiceContext, writeId: string, resendKey?: string): Promise<{ answer: CalendarWriteAnswer; seq: bigint | null }> {
  await requireCalendarOn(ctx);
  const done = await withAccountTx(ctx, async (tx) => {
    const t = bridgeTx(tx);
    const row = await heldWrite(t, ctx.accountId, writeId, resendKey !== undefined);
    if (resendKey !== undefined) {
      const fresh = await resendOutlookReply(t, ctx.accountId, row, resendKey, ctx.now().getTime());
      const seqs = fresh.changes.length > 0 ? await recordCalendarChanges(tx, ctx.accountId, fresh.changes) : [];
      return { ...fresh, seq: seqs.at(-1) ?? null };
    }
    if (row.state === "applied" || supersededReply(row.payload)) throw new ServiceError("calendar_write_left", 409, "the write is done");
    if (row.state !== "refused") return { receipt: receiptOf(row.key, row), eventIds: row.eventId === null ? [] : [row.eventId], seq: null, wake: null };
    const payload = parseWritePayload(row.payload);
    if (payload?.resendsReply && payload.answerDispatch?.phase === "ready") {
      throw new ServiceError("calendar_write_left", 409, "this reply requires an explicit resend");
    }
    if (payload?.transfer)
      throw new ServiceError("calendar_write_left", 409, "a refused move is reviewed again on the calendar");
    if (await refusedForItsCopy(t, ctx.accountId, row)) {
      throw new ServiceError("calendar_write_left", 409, "a change made on an older copy is made again as a new act");
    }
    // A write that waits for another goes again only once that one is done: retry the one it waits for (which takes it along).
    if (await waitsOnUndone(t, ctx.accountId, row)) throw new ServiceError("calendar_write_left", 409, "the write it waits for is not done");
    // A series' end that was claimed before may have landed, its answer never heard: it goes again as a later attempt, so that
    // the drain may find that end its own (the second recheck's first finding); but only where an attempt of it may have landed
    // unheard: its refusal is a word that waits for time, or `expired`, or more than one attempt of it was claimed (a row reaches
    // a second attempt only after one that ended so, or was cut: the fourth recheck's first finding). Refused with any other word on its only
    // attempt, the provider answered it and nothing of it landed: counted as one, the retry would take an end someone else made
    // since for its own, and make their days a second time (the third recheck's fourth finding). Its followers were never claimed
    // (a write is claimed only once the one it waits for is done), and go again from their first.
    const act = payload?.act;
    const landed = mayHaveLanded(row);
    const claimedEnd = row.attempts > 0 && act !== undefined && "scope" in act && act.scope.kind === "following"
      && landed;
    const cancellation = landed && payload?.act.kind === "calendar_event_delete"
      ? { ...payload, cancellationAttempted: true as const } : undefined;
    // A pre-upgrade Outlook reply without a dispatch record may already have reached Graph.
    const unrecordedAnswer = row.provider === "microsoft" && row.attempts > 0 &&
      act?.kind === "calendar_event_answer" && !payload?.answerDispatch && !payload?.acceptedAnswerId;
    const touched = await rearmWrite(t, ctx.accountId, row, claimedEnd || unrecordedAnswer ? 1 : 0, cancellation);
    const [cal] = await t.select({ connectionId: calCalendars.connectionId }).from(calCalendars)
      .where(and(eq(calCalendars.id, row.calendarId), eq(calCalendars.accountId, ctx.accountId))).limit(1);
    const seqs = touched.length === 0 ? [] : await recordCalendarChanges(tx, ctx.accountId, touched.map((id) => ({ kind: "calendar_event" as const, id, op: "update" as const })));
    return {
      receipt: { id: row.id, key: row.key, state: "pending" as const, reason: null }, eventIds: touched, seq: seqs.at(-1) ?? null,
      wake: cal?.connectionId ?? null,
    };
  });
  if (done.wake !== null) await wakeCalendarConnection(ctx, done.wake);
  return { answer: await echo(ctx, done.receipt, done.eventIds), seq: done.seq };
}

/**
 * `DELETE /calendar/writes/:id`: a refused write, or one not tried yet, let go with the writes that
 * wait for it. A new event's write takes the event with it. A write under way or done is not let go.
 */
export async function dismissCalendarWrite(ctx: ServiceContext, writeId: string): Promise<{ answer: CalendarWriteAnswer; seq: bigint | null }> {
  await requireCalendarOn(ctx);
  const done = await withAccountTx(ctx, async (tx) => {
    const t = bridgeTx(tx);
    const row = await heldWrite(t, ctx.accountId, writeId);
    if (row.state === "applied" && row.payload && typeof row.payload === "object" && "dismissedRefusal" in row.payload) {
      await t.update(calWrites).set({ payload: sql`${calWrites.payload} - 'dismissedRefusal'` })
        .where(and(eq(calWrites.accountId, ctx.accountId), eq(calWrites.id, row.id)));
      const seqs = row.eventId ? await recordCalendarChanges(tx, ctx.accountId, [{ kind: "calendar_event", id: row.eventId, op: "update" }]) : [];
      return { eventId: row.eventId, seq: seqs.at(-1) ?? null };
    }
    if (!(row.state === "refused" || (row.state === "pending" && row.attempts === 0))) {
      throw new ServiceError("calendar_write_left", 409, "the write is under way or done");
    }
    // The second part of a press goes alone only once the first is done (the half-done state); before, the first is let go, with it.
    if (parseWritePayload(row.payload)?.part?.n === 2 && await waitsOnUndone(t, ctx.accountId, row)) {
      throw new ServiceError("calendar_write_left", 409, "the press's first part is not done: it is let go, with this one");
    }
    const followers = await followersOf(t, ctx.accountId, row);
    const going = [row.id, ...followers];
    const changes: CalendarChange[] = [];
    let gone = false;
    // A new event a write let go stood in for, never at the provider (the write's own, or the second part's of a press
    // on a day and the days after it): it goes with every write of it.
    const made = await t.select({ id: calWrites.id, eventId: calWrites.eventId }).from(calWrites)
      .where(and(eq(calWrites.accountId, ctx.accountId), inArray(calWrites.id, going), eq(calWrites.op, "create")));
    for (const m of made) {
      if (m.eventId === null) continue;
      const [event] = await t.select({ providerId: calEvents.providerId }).from(calEvents)
        .where(and(eq(calEvents.id, m.eventId), eq(calEvents.accountId, ctx.accountId))).limit(1);
      if (event === undefined || event.providerId !== `pending:${m.id}`) continue;
      await t.delete(calWrites).where(and(eq(calWrites.accountId, ctx.accountId), eq(calWrites.eventId, m.eventId), inArray(calWrites.state, ["pending", "refused"])));
      await t.delete(calAttendees).where(and(eq(calAttendees.accountId, ctx.accountId), eq(calAttendees.eventId, m.eventId)));
      await t.delete(calAlarms).where(and(eq(calAlarms.accountId, ctx.accountId), eq(calAlarms.eventId, m.eventId)));
      await t.delete(calEvents).where(and(eq(calEvents.id, m.eventId), eq(calEvents.accountId, ctx.accountId)));
      changes.push({ kind: "calendar_event", id: m.eventId, op: "delete" });
      if (m.id === row.id) gone = true;
    }
    if (!gone) {
      const payload = parseWritePayload(row.payload);
      const keepReply = row.provider === "microsoft" && payload?.act.kind === "calendar_event_answer" &&
        (outlookReplyMayHaveDispatched(payload, row) || payload.resendsReply);
      if (keepReply) {
        await t.update(calWrites).set({
          state: "applied", refusal: null, nextAttemptAt: null, updatedAt: sql`now()`,
          payload: sql`jsonb_set(${calWrites.payload}, '{dismissedReply}', 'true'::jsonb)`,
        }).where(and(eq(calWrites.accountId, ctx.accountId), eq(calWrites.id, row.id)));
      }
      const removed = keepReply ? followers : going;
      if (removed.length > 0) await t.delete(calWrites).where(and(eq(calWrites.accountId, ctx.accountId), inArray(calWrites.id, removed)));
      if (row.eventId !== null) changes.push({ kind: "calendar_event", id: row.eventId, op: "update" });
    }
    const seqs = changes.length > 0 ? await recordCalendarChanges(tx, ctx.accountId, changes) : [];
    return { eventId: gone ? null : row.eventId, seq: seqs.at(-1) ?? null };
  });
  return { answer: await echo(ctx, null, done.eventId === null ? [] : [done.eventId]), seq: done.seq };
}
