/**
 * THE WRITES AN EVENT'S RECORD CARRIES: every `cal_writes` row of the event that is still owed to
 * the provider, or that it refused, oldest first. The record itself stays the provider's copy; what
 * a person wants and the provider has not taken rides beside it, and leaves it when it is taken.
 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { calWrites } from "@trafficflow/db/mail";
import { CALENDAR_WRITE_LIMITS, asCalendarWriteFault, parseWritePayload } from "@trafficflow/db/calendar";
import type { CalendarWriteMark } from "@ohmail/wire";
import type { Db } from "../context.js";

/** The marks of each of these events, oldest first; an event with none is not in the map. */
export async function writeMarksOf(db: Db, accountId: string, eventIds: readonly string[]): Promise<Map<string, CalendarWriteMark[]>> {
  const out = new Map<string, CalendarWriteMark[]>();
  if (eventIds.length === 0) return out;
  // An older worker can leave extra refusals. Bound these on read too,
  // independently of all pending marks. If the event lost its last refusal
  // to the account limit, show a dismissible expiry until the next write.
  const ranked = db.select({
    id: calWrites.id, eventId: calWrites.eventId, key: calWrites.idempotencyKey, state: calWrites.state,
    refusal: calWrites.refusal, payload: calWrites.payload, createdAt: calWrites.createdAt,
    rank: sql<number>`row_number() over (partition by ${calWrites.eventId}, ${calWrites.state}
      order by ${calWrites.createdAt} desc, ${calWrites.id} desc)`.as("state_rank"),
    latest: sql<number>`row_number() over (partition by ${calWrites.eventId}
      order by ${calWrites.createdAt} desc, ${calWrites.id} desc)`.as("latest"),
  }).from(calWrites).where(and(
    eq(calWrites.accountId, accountId), inArray(calWrites.eventId, [...eventIds]),
    sql`coalesce(${calWrites.payload}->>'replySuperseded', 'false') <> 'true'`,
  )).as("ranked");
  const rows = await db.select().from(ranked).where(or(
    and(inArray(ranked.state, ["pending", "refused"]),
      or(eq(ranked.state, "pending"), sql`${ranked.rank} <= ${CALENDAR_WRITE_LIMITS.refusedPerEvent}`)),
    and(eq(ranked.state, "applied"), eq(ranked.latest, 1), sql`${ranked.payload}->>'dismissedRefusal' = 'true'`),
  ));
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
