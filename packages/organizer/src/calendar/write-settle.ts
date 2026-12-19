/**
 * WHERE A WRITE ENDS: one transaction for what the provider answered and for the row's own state.
 * The provider's object comes in through the reading's own planner and apply, so the store and the
 * provider meet through one mapper; the row is closed in the same transaction, by its id, its
 * account and the attempt that claimed it, and a close that finds no such row is a fault, never a
 * quiet nothing.
 */
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { ChangeItem, ProviderWord } from "@ohmail/cal-providers";
import {
  calCalendars,
  calEvents,
  calWrites,
  recordCalendarChanges,
  type CalendarChange,
  type LedgerTx,
  type Tx,
} from "@trafficflow/db";
import { calendarActFingerprint, limitCalendarRefusals, parseWritePayload } from "@trafficflow/db/calendar";
import {
  ObjectRefused,
  StaleOutlookReply,
  applyChunk,
  applyChunks,
  chunksOf,
  objectWrite,
  planItems,
  type ApplyContext,
  type Work,
} from "./apply.js";
import { inConnection, type ConnectionDb, type ConnectionKey } from "./connection.js";
import { rowsOfObject, type MapContext, type Upsert } from "./map.js";
import type { MoveRefusal } from "./personal-transfer.js";
import { holdConnectionUntil, setConnectionState } from "./state.js";
import type { CalendarWriteWait } from "./types.js";
import type { WriteWord } from "./write-request.js";

/** A write as its claim found it: what closing it needs. */
export interface ClaimedWrite {
  readonly id: string;
  readonly attempts: number;
  readonly op: string;
  readonly calendarId: string;
  readonly calendarProviderId: string;
  readonly calendarAccess?: string;
  readonly createdAt?: Date;
  readonly eventId: string | null;
  readonly baseVersionTag: string | null;
  /** The stored event is still the one the write stood in for (a new event not yet named by the provider). */
  readonly provisional: boolean;
  readonly series?: boolean;
  readonly copied?: boolean;
  readonly toCalendarId: string | null;
  /** The press fingerprint and optional series end retained after settlement. */
  readonly kept: Readonly<Record<string, string>>;
  readonly draftSession?: string;
  readonly edit?: { editBase: string; editOccurrence?: string };
  /** A provider observation can close a pending reply or an unchanged unconfirmed receipt. */
  readonly observedReply?: { readonly state: "pending" | "refused"; readonly revision: string };
}

export interface SettleContext {
  readonly db: ConnectionDb;
  readonly key: ConnectionKey;
  readonly word: ProviderWord;
  readonly map: MapContext;
}

/** The closing statement's guard: this row, this account, the attempt that claimed it, still owed. */
export const claimed = (w: ClaimedWrite, accountId: string) =>
  and(
    eq(calWrites.id, w.id),
    eq(calWrites.accountId, accountId),
    eq(calWrites.attempts, w.attempts),
    eq(calWrites.state, w.observedReply?.state ?? "pending"),
    w.observedReply && sql`${calWrites}.xmin::text = ${w.observedReply.revision}`,
  );

class ReplyChanged extends Error {
  override readonly name = "ReplyChanged";
}

/** Exactly one row, or a fault of this program (a statement no policy admits changes no row, and says nothing). */
function one(rows: readonly unknown[], what: string): void {
  if (rows.length !== 1) throw new Error(`a calendar write's ${what} changed ${rows.length} rows, not one`);
}

/**
 * The writes that wait for `head`, directly or through another: they were made on what it would
 * write. Of any event: the second part of a press on a day and the days after it is the new
 * series', and waits for the first, the old series' end.
 */
async function followersOf(
  tx: Tx,
  accountId: string,
  w: ClaimedWrite,
  keepNewAnswer: boolean,
): Promise<string[]> {
  const open = await tx
    .select({ id: calWrites.id, payload: calWrites.payload })
    .from(calWrites)
    .where(and(eq(calWrites.accountId, accountId), eq(calWrites.state, "pending")));
  const chain = new Set([w.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const r of open) {
      const payload = parseWritePayload(r.payload);
      const after = payload?.after ?? null;
      if (
        keepNewAnswer &&
        after === w.id &&
        payload?.act.kind === "calendar_event_answer" &&
        payload.act.eventId === w.eventId
      ) {
        const at = payload.act.scope.kind === "occurrence" ? payload.act.scope.at : "";
        if (payload.act.answer !== w.kept.answer || at !== w.kept.answerAt) continue;
      }
      if (after !== null && chain.has(after) && !chain.has(r.id)) {
        chain.add(r.id);
        grew = true;
      }
    }
  }
  chain.delete(w.id);
  return [...chain];
}

const eventChange = (changes: CalendarChange[], eventId: string | null): void => {
  if (eventId !== null && !changes.some((c) => c.id === eventId))
    changes.push({ kind: "calendar_event", id: eventId, op: "update" });
};

/**
 * A row refused with its word, and the rows that waited for it refused with it, in the caller's
 * transaction: one change for each event whose mark changed, the head's and its followers' (the
 * second half of a press is the new series' record's).
 */
export async function refuseInTx(
  tx: Tx,
  accountId: string,
  w: ClaimedWrite,
  word: WriteWord | MoveRefusal | "expired" | "earlier_refused" | "answer_unconfirmed" | "answer_changed",
  changes: CalendarChange[],
): Promise<void> {
  const held = await tx
    .update(calWrites)
    .set({ state: "refused", refusal: word, nextAttemptAt: null, updatedAt: sql`now()` })
    .where(claimed(w, accountId))
    .returning({ id: calWrites.id });
  if (w.observedReply && held.length === 0) throw new ReplyChanged();
  one(held, "refusal");
  const followers = await followersOf(
    tx,
    accountId,
    w,
    (word === "answer_unconfirmed" || word === "answer_not_kept" || word === "answer_unverified") &&
      w.kept.answer !== undefined,
  );
  eventChange(changes, w.eventId);
  if (followers.length > 0) {
    const refused = await tx
      .update(calWrites)
      .set({ state: "refused", refusal: "earlier_refused", nextAttemptAt: null, updatedAt: sql`now()` })
      .where(
        and(
          eq(calWrites.accountId, accountId),
          inArray(calWrites.id, followers),
          eq(calWrites.state, "pending"),
        ),
      )
      .returning({ eventId: calWrites.eventId });
    for (const r of refused) eventChange(changes, r.eventId);
  }
  await limitCalendarRefusals(tx, accountId, changes);
}

/**
 * The provider refused the write for what it is (or the queue's own age, `expired`, where a series'
 * end too old to send was looked at and not found its own): the row is refused with its word, and so
 * is what waited for it. A version the provider moved past makes the calendar due, so its copy is
 * read again.
 */
export async function settleRefused(
  ctx: SettleContext,
  w: ClaimedWrite,
  word: WriteWord | MoveRefusal | "expired",
): Promise<"gone" | void> {
  const done = await inConnection(ctx.db, ctx.key, async ({ tx }) => {
    const changes: CalendarChange[] = [];
    await refuseInTx(tx, ctx.key.accountId, w, word, changes);
    if (word === "version_stale") {
      await tx
        .update(calCalendars)
        .set({ nextPollAt: sql`now()` })
        .where(and(eq(calCalendars.id, w.calendarId), eq(calCalendars.accountId, ctx.key.accountId)));
    } else if (ctx.word === "caldav" && w.op === "create" && word === "invitees_unsupported") {
      const [calendar] = await tx
        .update(calCalendars)
        .set({ autoSchedule: false, updatedAt: sql`now()` })
        .where(
          and(
            eq(calCalendars.id, w.calendarId),
            eq(calCalendars.accountId, ctx.key.accountId),
            eq(calCalendars.autoSchedule, true),
          ),
        )
        .returning({ id: calCalendars.id });
      if (calendar) changes.push({ kind: "calendar", id: calendar.id, op: "update" });
    }
    await recordCalendarChanges(tx as unknown as LedgerTx, ctx.key.accountId, changes);
  });
  return done === "gone" ? "gone" : undefined;
}

/** The write waits until the next attempt. */
export async function settleLater(
  ctx: SettleContext,
  w: ClaimedWrite,
  waitMs: number,
  connectionWait: CalendarWriteWait | null = null,
): Promise<Date | "gone"> {
  const done = await inConnection(
    ctx.db,
    ctx.key,
    async ({ tx, held }) => {
      const [row] = await tx
        .update(calWrites)
        .set({
          nextAttemptAt: sql`now() + make_interval(secs => ${Math.ceil(waitMs / 1000)})`,
          updatedAt: sql`now()`,
        })
        .where(claimed(w, ctx.key.accountId))
        .returning({ at: calWrites.nextAttemptAt });
      one(row === undefined ? [] : [row], "wait");
      // Fence a concurrent drain or a restart before the sync pass settles the connection.
      if (connectionWait) {
        await holdConnectionUntil(tx, ctx.key, row!.at!);
        await setConnectionState(tx, ctx.key, held, {
          status: held.status,
          errorCode: connectionWait.word,
          synced: false,
        });
      }
      return row!.at!;
    },
    connectionWait ? { lock: "no key update" } : {},
  );
  return done;
}

/**
 * The attempt was not the write's: it is given back, and the write is owed at once again. A word
 * that waits for the person gives it back whole, a series' end's too: the provider answered before
 * it acted, and nothing landed (kept, the next try would take an end another program made since
 * for its own: the sixth recheck's finding). Only an attempt cut as the turn ended (`cut`: the
 * worker's stop, the turn's own time), of any write, is never given back to zero: the request it was
 * claimed for may have been carried out as the turn ended, so the write is not let go while it is
 * owed so (the fourth recheck's finding of a day's cancel so cut), and a series' end finds its own
 * end at the provider only with an attempt counted. One attempt is given back, never more: an
 * earlier one that ended unheard stays counted.
 */
export async function settleGivenBack(
  ctx: SettleContext,
  w: ClaimedWrite,
  cut = false,
): Promise<"gone" | void> {
  const back = cut ? sql`greatest(${calWrites.attempts} - 1, 1)` : sql`${calWrites.attempts} - 1`;
  const done = await inConnection(ctx.db, ctx.key, async ({ tx }) => {
    one(
      await tx
        .update(calWrites)
        .set({ attempts: back, nextAttemptAt: null, updatedAt: sql`now()` })
        .where(claimed(w, ctx.key.accountId))
        .returning({ id: calWrites.id }),
      "give-back",
    );
  });
  return done === "gone" ? "gone" : undefined;
}

/** The provider's version of the object as its answer names it, for the writes that wait behind this one. */
function versionIn(items: readonly ChangeItem[], providerId: string | null): string | null {
  const ups = items.filter((i): i is Upsert => i.kind === "upsert");
  const own =
    providerId === null
      ? ups.find((u) => u.event.recurrenceId === null)
      : ups.find((u) => u.id === providerId && u.event.recurrenceId === null);
  return own === undefined || own.version === "" ? null : own.version;
}

/** A confirmed newer Outlook choice supersedes old receipts for the same scope. */
async function archiveOutlookReplies(tx: Tx, accountId: string, w: ClaimedWrite) {
  const at = w.kept.answerAt;
  if (w.eventId === null || at === undefined) return;
  const prior = await tx
    .select({ id: calWrites.id, payload: calWrites.payload, refusal: calWrites.refusal })
    .from(calWrites)
    .where(
      and(
        eq(calWrites.accountId, accountId),
        eq(calWrites.calendarId, w.calendarId),
        eq(calWrites.eventId, w.eventId),
        eq(calWrites.op, "answer"),
        sql`(${calWrites.createdAt}, ${calWrites.id}) < (select confirmed.created_at, confirmed.id
      from ${calWrites} confirmed where confirmed.id = ${w.id} and confirmed.account_id = ${accountId})`,
        or(
          at === "" ? eq(calWrites.state, "pending") : undefined,
          and(
            inArray(calWrites.state, ["pending", "refused"]),
            or(
              eq(calWrites.refusal, "answer_unconfirmed"),
              sql`${calWrites.payload} #>> '{answerDispatch,phase}' in ('sending', 'accepted')`,
              sql`${calWrites.payload} ->> 'acceptedAnswerId' is not null`,
              sql`${calWrites.payload} ->> 'resendsReply' = 'true'`,
            ),
          ),
          sql`${calWrites.payload} ->> 'dismissedReply' = 'true'`,
        ),
      ),
    );
  for (const row of prior) {
    const payload = parseWritePayload(row.payload);
    if (payload?.act.kind !== "calendar_event_answer") continue;
    const { act } = payload;
    if (at !== "" && (act.scope.kind !== "occurrence" || act.scope.at !== at)) continue;
    await tx
      .update(calWrites)
      .set({
        state: "refused",
        refusal: payload.resendsReply ? "answer_unconfirmed" : (row.refusal ?? "answer_unconfirmed"),
        payload: { fingerprint: calendarActFingerprint(act), replySuperseded: true },
        nextAttemptAt: null,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(calWrites.accountId, accountId),
          eq(calWrites.id, row.id),
          sql`${calWrites.payload} = ${JSON.stringify(row.payload)}::jsonb`,
        ),
      );
  }
}

/**
 * The provider took the write: its answer goes into the store through the reading's planner, the
 * row is closed with its compact receipt (`kept`), and the event's row is stamped in the same
 * transaction (one `now()` for both, which the door's `after` rule reads). Only where the write's
 * own request made it so (`written`: its 2xx, and at CalDAV its own tag) do the writes that waited
 * on the old version take the new one: a write found done answers a copy that may be someone
 * else's newer one, and what waited behind it keeps its version and is refused for it. A
 * cancellation keeps the version whose audience it was confirmed against. A guest-free deletion
 * can follow its session's confirmed write and checks the new copy again before sending.
 */
export async function settleApplied(
  ctx: SettleContext,
  w: ClaimedWrite,
  items: readonly ChangeItem[],
  targetProviderId: string | null,
  written: boolean,
  answerChanged = false,
): Promise<{ readonly changed: number; readonly unkept: number } | "gone" | "stale_reply"> {
  const apply: ApplyContext = {
    db: ctx.db,
    key: ctx.key,
    calendar: { id: w.calendarId, providerId: w.calendarProviderId },
    zones: ctx.map.zones,
    unite: ctx.word === "google" || ctx.word === "microsoft",
    shown: null,
    halted: () => false,
    ...(ctx.word === "microsoft" && { outlook: w.observedReply ? "confirmation" : "mirror" }),
    ...(ctx.word === "google" && { googleSnapshot: null }),
  };
  let works: readonly Work[] = [];
  let unkept = 0;
  let named = targetProviderId;
  if (w.op === "move" && !w.copied) {
    // The provider moved the object: both calendars are read at once, and the readings carry it across.
  } else if (w.provisional && w.eventId !== null) {
    const ups = items.filter((i): i is Upsert => i.kind === "upsert");
    const id = ups[0]?.id ?? null;
    const uid = ups.find((u) => u.event.recurrenceId === null)?.event.uid ?? ups[0]?.event.uid ?? null;
    if (id !== null && uid !== null) {
      named = id;
      const mapped = rowsOfObject(
        ups.filter((u) => u.id === id),
        ctx.map,
      );
      works = [
        { kind: "repoint", eventId: w.eventId, providerId: id, uid, changes: 2 },
        ...(mapped.ok ? [objectWrite(id, mapped.rows, [], apply.unite)] : []),
      ];
      if (!mapped.ok) unkept += 1;
    }
  } else {
    const plan = await planItems(apply, items, ctx.map);
    if (plan === "gone") return "gone";
    works = plan.works;
    unkept += plan.unkept;
  }
  const version = versionIn(items, named);
  const draftSession = written && version !== null ? w.draftSession : undefined;
  const close = async (tx: Tx, changes: CalendarChange[]): Promise<void> => {
    if (answerChanged) {
      await refuseInTx(tx, ctx.key.accountId, w, "answer_changed", changes);
      return;
    }
    const closed = await tx
      .update(calWrites)
      .set({
        state: "applied",
        refusal: null,
        nextAttemptAt: null,
        updatedAt: sql`now()`,
        payload: {
          ...w.kept,
          ...(draftSession && { draftSession, draftVersion: version }),
          // Finding the requested value already at the provider does not prove who changed it.
          ...(written && version && !unkept && w.edit && { ...w.edit, editVersion: version }),
        },
      })
      .where(claimed(w, ctx.key.accountId))
      .returning({ id: calWrites.id });
    if (w.observedReply && closed.length === 0) throw new ReplyChanged();
    one(closed, "close");
    if (ctx.word === "microsoft" && w.op === "answer") await archiveOutlookReplies(tx, ctx.key.accountId, w);
    if (w.eventId === null) return;
    if (version !== null && written) {
      await tx
        .update(calWrites)
        .set({ baseVersionTag: version, updatedAt: sql`now()` })
        .where(
          and(
            eq(calWrites.accountId, ctx.key.accountId),
            eq(calWrites.eventId, w.eventId),
            eq(calWrites.state, "pending"),
            ne(calWrites.op, "delete"),
            sql`${calWrites.id} <> ${w.id}`,
            sql`(${calWrites.payload}->'act'->>'personalSeries') is null`,
            ...(w.series ? [sql`(${calWrites.payload}->'act'->'audience') is null`] : []),
            sql`${calWrites.baseVersionTag} is not distinct from ${w.provisional ? null : w.baseVersionTag}`,
          ),
        );
    }
    if (draftSession) {
      await tx
        .update(calWrites)
        .set({ baseVersionTag: version })
        .where(
          and(
            eq(calWrites.accountId, ctx.key.accountId),
            eq(calWrites.calendarId, w.calendarId),
            eq(calWrites.eventId, w.eventId),
            eq(calWrites.state, "pending"),
            eq(calWrites.op, "delete"),
            sql`${calWrites.payload}->'followDelete' = 'true'::jsonb`,
            sql`${calWrites.payload}->>'after' = ${w.id}`,
          ),
        );
    }
    const stamped = await tx
      .update(calEvents)
      .set({ updatedAt: sql`now()` })
      .where(and(eq(calEvents.id, w.eventId), eq(calEvents.accountId, ctx.key.accountId)))
      .returning({ id: calEvents.id });
    if (stamped.length > 0) eventChange(changes, w.eventId);
    if (w.op === "move") {
      await tx
        .update(calCalendars)
        .set({ nextPollAt: sql`now()` })
        .where(
          and(
            eq(calCalendars.accountId, ctx.key.accountId),
            inArray(calCalendars.id, [w.calendarId, ...(w.toCalendarId === null ? [] : [w.toCalendarId])]),
          ),
        );
    }
  };
  // An object past one transaction's bound is written in parts first; the close rides the last part.
  const chunks = chunksOf(works);
  const head = chunks.slice(0, -1);
  if (head.length > 0) {
    const done = await applyChunks(apply, head);
    if (!done.ok) return "gone";
  }
  try {
    const done = await applyChunk(apply, chunks.at(-1) ?? [], close);
    if (!done.ok) return "gone";
    return { changed: done.changed, unkept };
  } catch (err) {
    if (err instanceof StaleOutlookReply) return err.older ? "stale_reply" : "gone";
    if (err instanceof ReplyChanged) return "gone";
    if (!(err instanceof ObjectRefused)) throw err;
    // The provider holds the write and the store cannot hold its answer: the write is done all the same.
    try {
      unkept += 1;
      const done = await applyChunk(apply, [], close);
      if (!done.ok) return "gone";
      return { changed: done.changed, unkept };
    } catch (err) {
      if (err instanceof ReplyChanged) return "gone";
      throw err;
    }
  }
}
