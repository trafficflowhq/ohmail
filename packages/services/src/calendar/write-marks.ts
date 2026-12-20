/**
 * THE WRITES AN EVENT'S RECORD CARRIES: every `cal_writes` row of the event that is still owed to
 * the provider, or that it refused, oldest first. The record itself stays the provider's copy; what
 * a person wants and the provider has not taken rides beside it, and leaves it when it is taken.
 *
 * A request may also ask for the status facts of each change ({@link writeFactsOf}): the retry clock
 * on a mark, and the provider's settlement of the record. They are read in the marks' own statement,
 * so an asking page sends no statement more; a page that does not ask sends the statement it always
 * sent ({@link writeMarksOf}), text and columns.
 */
import { and, eq, gt, gte, inArray, or, sql } from "drizzle-orm";
import { calEvents, calWrites } from "@trafficflow/db/mail";
import { CALENDAR_WRITE_LIMITS, asCalendarWriteFault, parseWritePayload } from "@trafficflow/db/calendar";
import type { CalendarWriteMark } from "@ohmail/wire";
import type { Db } from "../context.js";

/** How long after a provider's settlement the record still says so: a settlement older than this is not read. */
export const LAST_APPLIED_SHOWN_MS = 86_400_000;

/** The provider's settlement of an event's record: the change's key, and the stamp it and the record share. */
export interface LastApplied {
  readonly key: string;
  readonly at: string;
}

interface MarkRow {
  readonly id: string;
  readonly eventId: string | null;
  readonly key: string;
  readonly state: string;
  readonly refusal: string | null;
  readonly payload: unknown;
  readonly createdAt: Date;
  readonly attempts?: number;
  readonly nextAttemptAt?: Date | null;
}

/** The columns every reader of an event's writes takes, each write ranked among its event's. */
const rankedColumns = () => ({
  id: calWrites.id, eventId: calWrites.eventId, key: calWrites.idempotencyKey, state: calWrites.state,
  refusal: calWrites.refusal, payload: calWrites.payload, createdAt: calWrites.createdAt,
  rank: sql<number>`row_number() over (partition by ${calWrites.eventId}, ${calWrites.state}
      order by ${calWrites.createdAt} desc, ${calWrites.id} desc)`.as("state_rank"),
  latest: sql<number>`row_number() over (partition by ${calWrites.eventId}
      order by ${calWrites.createdAt} desc, ${calWrites.id} desc)`.as("latest"),
});

/** The writes of these events that still stand for something: a reply's write that a later answer replaced does not. */
const ofTheseEvents = (accountId: string, eventIds: readonly string[]) => and(
  eq(calWrites.accountId, accountId), inArray(calWrites.eventId, [...eventIds]),
  sql`coalesce(${calWrites.payload}->>'replySuperseded', 'false') <> 'true'`,
);

/**
 * The event's writes, ranked. An older worker can leave extra refusals. Bound these on read too,
 * independently of all pending marks. If the event lost its last refusal
 * to the account limit, show a dismissible expiry until the next write.
 */
function rankedWrites(db: Db, accountId: string, eventIds: readonly string[]) {
  return db.select(rankedColumns()).from(calWrites).where(ofTheseEvents(accountId, eventIds)).as("ranked");
}

/** The same writes with what the status facts need: each write's retry clock and its last stamp. */
function rankedFacts(db: Db, accountId: string, eventIds: readonly string[]) {
  return db.select({
    ...rankedColumns(), attempts: calWrites.attempts, nextAttemptAt: calWrites.nextAttemptAt, updatedAt: calWrites.updatedAt,
  }).from(calWrites).where(ofTheseEvents(accountId, eventIds)).as("ranked");
}

/** The rows a record shows as marks: every owed write, the newest refusals, and a let-go refusal until the next write. */
const shownAsMarks = (ranked: Pick<ReturnType<typeof rankedWrites>, "state" | "rank" | "latest" | "payload">) => or(
  and(inArray(ranked.state, ["pending", "refused"]),
    or(eq(ranked.state, "pending"), sql`${ranked.rank} <= ${CALENDAR_WRITE_LIMITS.refusedPerEvent}`)),
  and(eq(ranked.state, "applied"), eq(ranked.latest, 1), sql`${ranked.payload}->>'dismissedRefusal' = 'true'`),
);

function marksFrom(rows: readonly MarkRow[]): Map<string, CalendarWriteMark[]> {
  const out = new Map<string, CalendarWriteMark[]>();
  const ordered = rows.map((r) => ({ r, payload: parseWritePayload(r.payload) })).sort((a, b) =>
    a.r.createdAt.getTime() - b.r.createdAt.getTime()
    || (a.payload?.part?.n ?? 1) - (b.payload?.part?.n ?? 1)
    || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0));
  for (const { r, payload } of ordered) {
    if (r.eventId === null) continue;
    const list = out.get(r.eventId) ?? [];
    const dispatch = payload?.answerDispatch;
    const replyUnconfirmed = r.refusal !== "answer_changed" && payload?.act.kind === "calendar_event_answer" &&
      (r.refusal === "answer_unconfirmed" || payload.resendsReply || payload.acceptedAnswerId !== undefined ||
        (dispatch !== undefined && dispatch.phase !== "ready"));
    list.push({
      id: r.id,
      ...(r.attempts !== undefined && { attempts: r.attempts }),
      ...(r.nextAttemptAt && { nextAttemptAt: r.nextAttemptAt.toISOString() }),
      key: r.key,
      state: r.state === "pending" ? "pending" : "refused",
      reason: r.state === "applied" ? "expired" : r.refusal === null ? null : r.refusal !== "answer_changed" && payload?.resendsReply ? "answer_unconfirmed" : asCalendarWriteFault(r.refusal),
      act: payload?.transfer && payload.act.kind === "calendar_event_move" ? { ...payload.act, copyThenRemove: true } : payload?.act ?? null,
      part: payload?.part?.n ?? null,
      at: r.createdAt.toISOString(),
      ...(replyUnconfirmed && { replyUnconfirmed: true }),
    });
    out.set(r.eventId, list);
  }
  return out;
}

/** The marks of each of these events, oldest first; an event with none is not in the map. */
export async function writeMarksOf(db: Db, accountId: string, eventIds: readonly string[]): Promise<Map<string, CalendarWriteMark[]>> {
  if (eventIds.length === 0) return new Map();
  const ranked = rankedWrites(db, accountId, eventIds);
  // scoped-by: rankedWrites selects only these events for accountId.
  return marksFrom(await db.select().from(ranked).where(shownAsMarks(ranked)));
}

/** A settled write is the provider's word on the record only where it carried a change of the event's own. */
function settlesTheRecord(payload: unknown): boolean {
  return payload !== null && typeof payload === "object" &&
    (("hosted" in payload && payload.hosted === true) || ("fingerprint" in payload && typeof payload.fingerprint === "string")) &&
    !("supersededEdit" in payload) && !("replySuperseded" in payload) && !("dismissedReply" in payload) &&
    !("dismissedRefusal" in payload) && !("replyCheckOf" in payload) && !("act" in payload);
}

/**
 * The marks with their retry clocks, and each event's settlement by its provider, for a request that
 * asks for the status facts. One statement, the marks' own: beside the rows a record shows as marks it
 * reads the writes that can still say something of the record, which are those the provider took inside
 * {@link LAST_APPLIED_SHOWN_MS} and whose settlement stamped the event as it stands (only a provider
 * settlement stamps both rows together). A press of two parts is settled only when neither part is owed
 * or refused; its second part can belong to another event, even one outside this page.
 */
export async function writeFactsOf(db: Db, accountId: string, eventIds: readonly string[]): Promise<{
  readonly marks: Map<string, CalendarWriteMark[]>;
  readonly applied: Map<string, LastApplied>;
}> {
  const applied = new Map<string, LastApplied>();
  if (eventIds.length === 0) return { marks: new Map(), applied };
  const ranked = rankedFacts(db, accountId, eventIds);
  const mark = shownAsMarks(ranked)!;
  const settled = and(
    eq(ranked.state, "applied"), gt(ranked.attempts, 0),
    gte(ranked.updatedAt, new Date(Date.now() - LAST_APPLIED_SHOWN_MS)),
    sql`exists (select 1 from ${calEvents}
      where ${calEvents.accountId} = ${accountId} and ${calEvents.id} = ${ranked.eventId}
        and ${calEvents.updatedAt} = ${ranked.updatedAt})`,
    sql`not exists (select 1 from cal_writes as part
      where part.account_id = ${accountId}
        and part.idempotency_key = ${ranked.key} || ':2'
        and part.state in ('pending', 'refused'))`,
  )!;
  // scoped-by: rankedFacts selects only these events for accountId.
  const rows = await db.select({
    id: ranked.id, eventId: ranked.eventId, key: ranked.key, state: ranked.state, refusal: ranked.refusal,
    payload: ranked.payload, createdAt: ranked.createdAt, attempts: ranked.attempts, nextAttemptAt: ranked.nextAttemptAt,
    updatedAt: ranked.updatedAt, mark: sql<boolean>`(${mark})`.as("is_mark"),
  }).from(ranked).where(or(mark, settled));
  // A row that is no mark came for the settlement's sake alone; a mark is never one (it is owed, refused or let go).
  const newestFirst = rows.filter((r) => !r.mark && r.eventId !== null && settlesTheRecord(r.payload))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  for (const r of newestFirst) {
    if (!applied.has(r.eventId!)) applied.set(r.eventId!, { key: r.key, at: r.updatedAt.toISOString() });
  }
  return { marks: marksFrom(rows.filter((r) => r.mark)), applied };
}
