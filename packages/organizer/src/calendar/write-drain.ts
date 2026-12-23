/**
 * THE DRAIN OF THE WRITES OWED TO A PROVIDER: one connection's, inside its turn, on the turn's own
 * bound handle and sign-in, before the reading that would otherwise undo them.
 *
 * Owed writes go in order. An Outlook occurrence awaiting confirmation holds its own occurrence.
 * A newer answer for the series and unrelated writes can proceed. Each is claimed in a short transaction (one more
 * attempt, a lease), sent with no transaction open, and settled in one transaction with what the
 * provider answered. Every name a provider gets for a new object is made from the row's own id, so
 * a write sent again after a lost answer names the same object, and the provider's own guard makes
 * it one.
 *
 * A sign-in problem gives the attempt back. A local retry holds just its chain, while a provider
 * wait holds the connection. A permanent failure refuses the row, and the rows that waited
 * for it, at once. Nothing a provider answered is ever thrown: the drain answers when the
 * connection is next due, and never an invalid time.
 */
import { and, asc, eq, inArray, isNull, notInArray, or, sql, type SQLWrapper } from "drizzle-orm";
import { providerEnabled, type CalendarRollout, type ZoneSource } from "@ohmail/cal-core";
import {
  asWriteRefusal,
  proofPlaceOf,
  storedObjectFacts,
  type AnswerDispatch,
  type Clock,
  type ProofPlace,
  type ProviderWord,
  type ProvenRepeats,
  type SeriesContinuation,
  type WriteAnswer,
  type WriteTarget,
} from "@ohmail/cal-providers";
import { confirmedDeleteAudience } from "@ohmail/cal-providers/series";
import type { Logger } from "@trafficflow/core";
import {
  calAttendees,
  calCalendars,
  calEvents,
  calWrites,
  recordCalendarChanges,
  type CalendarChange,
  type LedgerTx,
  type Tx,
} from "@trafficflow/db";
import {
  appliedPayloadOf,
  calendarOriginalOf,
  connectedAttendee,
  changedDaysOf,
  endedDayOf,
  exceptionBaseOf,
  oauthIdentityAmbiguous,
  organizerPrincipalAddress,
  ownOrganizerAddresses,
  parseWritePayload,
  isAttendeeCopy,
  sharedCalDavCalendar,
  sharedCopyNeedsProtection,
  writeRowOf,
  type CalendarWritePayload,
  type CalendarTransferProgress,
} from "@trafficflow/db/calendar";
import { dialect } from "@trafficflow/db/dialect";
import { restoreCalendarWriteAccess } from "./calendars.js";
import { inConnection } from "./connection.js";
import { timeOfKey } from "./map.js";
import { calendarEnabledAt } from "./state.js";
import type { CalendarWriteDrain, CalendarWriteDrainInput, CalendarWriteWait } from "./types.js";
import { TURN_MS, WORD_PLAN, type CalendarSyncFault } from "./words.js";
import {
  REPLY,
  pressShaped,
  secondPartHolds,
  secondPartIsThePress,
  writeCallOf,
  type StoredEvent,
  type WriteWord,
} from "./write-request.js";
import { moveRefusal, retryTransfer, transferPersonalEvent } from "./personal-transfer.js";
import {
  claimed,
  refuseInTx,
  settleApplied,
  settleGivenBack,
  settleLater,
  settleRefused,
  type ClaimedWrite,
  type SettleContext,
} from "./write-settle.js";

/** A claim's lease: a write claimed and never settled (a crash) is owed again after this. */
export const WRITE_LEASE_MS = 120_000;
/** Attempts a write is given; past them it is refused with its last word. */
export const WRITE_MAX_ATTEMPTS = 8;
/**
 * A write older than this is never sent late: it is refused, `expired` (but a press's second part whose first is done; and a series'
 * end or Outlook reply that may have been sent is checked at the provider and closed if confirmed).
 */
export const WRITE_MAX_AGE_MS = 72 * 3_600_000;
/** A write that waits for time waits at least this, doubling, and at most the ceiling. */
export const WRITE_RETRY_FLOOR_MS = 60_000;
export const WRITE_RETRY_CEILING_MS = 3_600_000;
const ANSWER_READBACK_MS = 5_000;
/** An applied row is kept this long for its key, then pruned, at most `WRITE_PRUNE_PER_TURN` a turn. */
export const WRITE_APPLIED_KEPT_MS = 7 * 24 * 3_600_000;
export const WRITE_PRUNE_PER_TURN = 200;
/** Expired heads one claim refuses before it gives up for the turn. */
const EXPIRED_PER_CLAIM = 20;

export interface WriteDrainDeps {
  readonly clock: Clock;
  readonly zones: ZoneSource;
  readonly log: Logger;
  /** The drain's own bound: no further write starts once it is spent (`TURN_MS` where not said). */
  readonly turnMs?: number;
  /** The repeats proven at each place a proof was run (the providers' own table where not said). */
  readonly proven?: ProvenRepeats;
  /**
   * Measure how long the first write a drain claims was owed, and say it on the drain's line (`lagMs`), also
   * for a claim that settled nothing. Only the save lane's switch asks for it: not said, the line is said when
   * and as it always was.
   */
  readonly lag?: boolean;
  readonly fixes?: CalendarRollout;
}

/** The doubling wait of a write's `attempts`-th try, inside the floor and the ceiling, never below the provider's wish. */
export function writeWait(attempts: number, retryAfterMs: number | null): number {
  const n = Math.max(1, Math.min(attempts, 30));
  return Math.max(retryAfterMs ?? 0, Math.min(WRITE_RETRY_CEILING_MS, WRITE_RETRY_FLOOR_MS * 2 ** (n - 1)));
}

/** What a write's call came to: the writer's answer, or the queue's own refusal of an act no call can be made of. */
type Outcome =
  | WriteAnswer
  | ReturnType<typeof moveRefusal>
  | typeof retryTransfer
  | {
      readonly ok: false;
      readonly reason: "content_refused" | "not_available_yet";
      readonly retryAfterMs: null;
    };

/** The second part of a press, as the first part's claim reads it: its row, and what it asks. */
interface Second {
  readonly id: string;
  readonly payload: CalendarWritePayload;
  readonly createdAt: Date;
  readonly createdVersion: string | null;
}

type Claim =
  | {
      readonly kind: "claimed";
      readonly write: ClaimedWrite & { readonly calendarAccess: string };
      readonly payload: CalendarWritePayload;
      readonly event: StoredEvent | null;
      readonly to: { readonly providerId: string; readonly needsGrant: boolean } | null;
      readonly organizer: string | null;
      readonly principal: string | null;
      /** Whose an event is: the account's mailboxes by the one own set, and the connection's principal; the door asks the same. */
      readonly owners: ReadonlySet<string>;
      /** Where the connection's series are proven: its provider's word, a CalDAV server's own host. */
      readonly place: ProofPlace | null;
      /** The second part of this write's press, where it is the first of two: sent only after it, and only if it can be sent. */
      readonly second: Second | "unreadable" | null;
      /** The series a press's second part comes from, as the store holds it (`null`: gone from the store); `undefined` for any other write. */
      readonly source: StoredEvent | null | undefined;
      readonly exception: WriteTarget["exception"] | "stale";
      /** A series' end found at the provider may be this write's own: an earlier attempt of it was claimed, and no other write may have made it. */
      readonly mayBeDone: boolean;
      /** A series' end claimed before and too old to send: looked at at the provider, never sent. */
      readonly late: boolean;
      readonly finalMove: boolean;
      /** The write's own key; for a press's second part the key of the row it waits for, and the day that row, done, ended the series at. */
      readonly key: string;
      readonly firstKey: string | null;
      readonly firstEnded: string | null;
    }
  | { readonly kind: "wait"; readonly at: Date }
  | {
      readonly kind: "check_access";
      readonly calendarId: string;
      readonly providerId: string;
      readonly principal: string | null;
    }
  | { readonly kind: "none" | "off" | "busy" | "gone" };

interface Tally {
  lagMs?: number;
  applied: number;
  refused: number;
  expired: number;
  orphaned: number;
  unkept: number;
  reason: string | null;
  retryEvent?: string;
  /** A provider wait or a connection outage ends the turn. */
  wait: CalendarWriteWait | null;
}

/** The drain for a worker's calendar turns, made once from what it reads and nothing else. */
export const calendarWriteDrain =
  (deps: WriteDrainDeps): CalendarWriteDrain =>
  (input) =>
    drain(deps, input);

/** A time a turn can be due at, or none: never an invalid one, never more than an hour on. */
function dueAt(ms: number | null, now: number): Date | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return new Date(Math.min(Math.max(ms, now), now + WRITE_RETRY_CEILING_MS));
}

async function drain(deps: WriteDrainDeps, input: CalendarWriteDrainInput): ReturnType<CalendarWriteDrain> {
  const started = deps.clock.now();
  const bound = input.turnMs ?? deps.turnMs ?? TURN_MS;
  const word = input.provider.reader.provider;
  const tally: Tally = {
    applied: 0,
    refused: 0,
    expired: 0,
    orphaned: 0,
    unkept: 0,
    reason: null,
    wait: null,
  };
  const reader = input.provider.reader;
  const checkedAccess = new Set<string>();
  const awaitingRead = new Set<string>();
  let accessChanges = 0;
  let next: number | null = null;
  let more = false;
  for (;;) {
    if (input.signal.aborted) break;
    const used = deps.clock.now() - started;
    if (used >= bound) {
      // A protected save goes behind the other accounts immediately.
      // An ordinary turn keeps the pause for the time it just spent.
      more = true;
      next = Math.min(next ?? Infinity, deps.clock.now() + (input.turnMs === undefined ? used : 0));
      break;
    }
    let claim = await claimNext(deps, input, tally, checkedAccess, awaitingRead);
    if (claim.kind === "check_access") {
      checkedAccess.add(claim.calendarId);
      const access = await reader.readWriteAccess?.(
        input.connection,
        { id: claim.providerId },
        claim.principal,
        input.signal,
      );
      if (input.signal.aborted) break;
      if (access === "owner" || access === "writer") {
        const changed = await restoreCalendarWriteAccess(
          input.db,
          input.key,
          claim.calendarId,
          claim.providerId,
          access,
        );
        if (changed === "gone") break;
        accessChanges += changed;
      }
      continue;
    }
    if (claim.kind === "wait") {
      next = Math.min(next ?? Infinity, claim.at.getTime());
      break;
    }
    if (claim.kind !== "claimed") break;
    const freshAccess =
      claim.write.calendarAccess === "reader" &&
      reader.readWriteAccess &&
      input.provider.writer &&
      claim.payload.act.kind === "calendar_event_create"
        ? await reader.readWriteAccess(
            input.connection,
            { id: claim.write.calendarProviderId },
            claim.principal,
            input.signal,
          )
        : undefined;
    if (freshAccess) {
      const { calendarId, calendarProviderId } = claim.write;
      if (freshAccess !== "reader") {
        const changed = await restoreCalendarWriteAccess(
          input.db,
          input.key,
          calendarId,
          calendarProviderId,
          freshAccess,
        );
        if (changed === "gone") break;
        accessChanges += changed;
      }
      claim = { ...claim, write: { ...claim.write, calendarAccess: freshAccess } };
    }
    const answer =
      freshAccess === null || input.signal.aborted
        ? accessReadFailure(input.signal)
        : await carryOut(deps, input, word, claim);
    const ctx: SettleContext = {
      db: input.db,
      key: input.key,
      word,
      map: {
        zones: deps.zones,
        ownAddresses: claim.owners,
        principal: claim.principal,
        ownCalendar: claim.write.calendarAccess === "owner",
        sharedWritableCalendar: claim.write.calendarAccess === "writer",
      },
    };
    const step = await settle(ctx, claim, answer, tally, input.signal.aborted);
    if (step === "stop") break;
    if (typeof step === "number") {
      if (tally.wait) {
        next = step;
        break;
      }
      next = Math.min(next ?? Infinity, step);
    }
    // Read back a new Outlook reply or an exhausted attempt before a later
    // write can supersede it. Both halves of a split depend on that read.
    if (
      step === "read" ||
      (typeof step === "number" && word === "microsoft" && claim.write.op === "answer")
    ) {
      if (claim.write.eventId) awaitingRead.add(claim.write.eventId);
      const source = claim.payload.part?.from?.eventId;
      if (source) awaitingRead.add(source);
    }
  }
  await prune(input);
  if (tally.lagMs !== undefined || tally.applied + tally.refused + tally.expired + tally.orphaned > 0) {
    deps.log.info("calendar_writes", {
      accountId: input.key.accountId,
      kind: word,
      ...(tally.lagMs !== undefined && { lagMs: tally.lagMs }),
      applied: tally.applied,
      refused: tally.refused,
      expired: tally.expired,
      count: tally.orphaned,
      more,
      ...(tally.reason === null ? {} : { reason: tally.reason }),
    });
  }
  if (tally.unkept > 0)
    deps.log.warn("calendar_objects_refused", {
      accountId: input.key.accountId,
      kind: word,
      count: tally.unkept,
    });
  return {
    nextAttemptAt: dueAt(next, deps.clock.now()),
    ...(tally.wait === null ? {} : { wait: tally.wait }),
    ...(accessChanges > 0 && { accessChanges }),
  };
}

function observingOutlookReply(op: SQLWrapper, payload: SQLWrapper) {
  return sql`(${op} = 'answer' and ${payload} #>> '{answerDispatch,phase}' in ('sending', 'accepted')
    and ${payload} #>> '{answerDispatch,removed}' is distinct from 'true') is true`;
}

/** A split holds both the new event and the source until the continuation is safe.
 * Outlook replies awaiting confirmation have their own scope rules below. */
function chainHead(outlook: boolean) {
  const ordinary = outlook
    ? sql`and not (${observingOutlookReply(sql`prior.op`, sql`prior.payload`)})
    and (prior.op = 'answer' and ${calWrites.op} = 'answer'
      and coalesce(prior.next_attempt_at <= now(), true)) is not true`
    : sql``;
  return sql`not exists (
    select 1 from ${calWrites} as prior
    where prior.account_id = ${calWrites.accountId} and prior.state = 'pending'
      and (prior.created_at, coalesce((prior.payload->'part'->>'n')::int, 1), prior.id)
        < (${calWrites.createdAt}, coalesce((${calWrites.payload}->'part'->>'n')::int, 1), ${calWrites.id})
      and (prior.event_id = ${calWrites.eventId}
        or prior.payload #>> '{part,from,eventId}' = ${calWrites.eventId}::text
        or prior.id::text = ${calWrites.payload}->>'after')
      ${ordinary}
  )`;
}

/**
 * The oldest runnable write of this connection, claimed: one more attempt and a lease, in one short
 * transaction that reads the account's switch again. A head too old or tried too often is refused
 * `expired` and the next one is looked at; a sleeping head holds only its event.
 */
async function claimNext(
  deps: WriteDrainDeps,
  input: CalendarWriteDrainInput,
  tally: Tally,
  checkedAccess: ReadonlySet<string>,
  awaitingRead: ReadonlySet<string>,
): Promise<Claim> {
  const { key } = input;
  const done = await inConnection(input.db, input.key, async ({ tx, held }): Promise<Claim> => {
    if (
      oauthIdentityAmbiguous(held.provider, held.organizerAddresses) ||
      (await calendarEnabledAt(tx, key.accountId)) === null
    )
      return { kind: "off" };
    if (held.errorCode && held.nextPollAt && held.nextPollAt.getTime() > deps.clock.now())
      return { kind: "wait", at: held.nextPollAt };
    const provider = input.provider.reader.provider;
    const waiting = sql<boolean>`coalesce(${calWrites.nextAttemptAt} > now(), false)`;
    // Live Outlook replies settle on the read. Due orphans still need the orphan check.
    const observing = sql`(${observingOutlookReply(calWrites.op, calWrites.payload)}) and exists (
      select 1 from ${calEvents}
      where ${calEvents.id} = ${calWrites.eventId} and ${calEvents.accountId} = ${calWrites.accountId}
        and ${calEvents.calendarId} = ${calWrites.calendarId}
    )`;
    for (let i = 0; i < EXPIRED_PER_CLAIM; i++) {
      const [head] = await tx
        .select({
          id: calWrites.id,
          key: calWrites.idempotencyKey,
          attempts: calWrites.attempts,
          op: calWrites.op,
          calendarId: calWrites.calendarId,
          calendarProviderId: calCalendars.providerId,
          calendarAccess: calCalendars.access,
          calendarNativeMove: calCalendars.nativeMove,
          eventId: calWrites.eventId,
          baseVersionTag: calWrites.baseVersionTag,
          payload: calWrites.payload,
          nextAttemptAt: calWrites.nextAttemptAt,
          createdAt: calWrites.createdAt,
          waiting,
          aged: sql<boolean>`${calWrites.createdAt} < now() - make_interval(secs => ${WRITE_MAX_AGE_MS / 1000})`,
          spent: sql<boolean>`${calWrites.attempts} >= ${WRITE_MAX_ATTEMPTS}`,
        })
        .from(calWrites)
        .innerJoin(
          calCalendars,
          and(eq(calCalendars.id, calWrites.calendarId), eq(calCalendars.accountId, calWrites.accountId)),
        )
        .where(
          and(
            eq(calWrites.accountId, key.accountId),
            eq(calCalendars.connectionId, key.id),
            eq(calWrites.state, "pending"),
            awaitingRead.size
              ? or(isNull(calWrites.eventId), notInArray(calWrites.eventId, [...awaitingRead]))
              : undefined,
            chainHead(provider === "microsoft"),
            provider === "microsoft"
              ? sql`not (${observingOutlookReply(calWrites.op, calWrites.payload)} and (
            ${calWrites.payload} #>> '{act,scope,kind}' = 'occurrence' or exists (
              select 1 from ${calWrites} as later
              where later.account_id = ${calWrites.accountId} and later.calendar_id = ${calWrites.calendarId}
                and later.event_id = ${calWrites.eventId} and later.state = 'pending' and later.op = 'answer'
                and later.payload #>> '{act,scope,kind}' = 'record'
                and coalesce(later.payload #>> '{answerDispatch,phase}', 'ready') = 'ready'
                and coalesce(later.next_attempt_at <= now(), true)
                and (later.created_at, later.id) > (${calWrites.createdAt}, ${calWrites.id})
            )
          ) is true) and not exists (
            select 1 from ${calWrites} as earlier
            where earlier.account_id = ${calWrites.accountId} and earlier.calendar_id = ${calWrites.calendarId}
              and earlier.event_id = ${calWrites.eventId} and earlier.state = 'pending'
              and (earlier.created_at, earlier.id) < (${calWrites.createdAt}, ${calWrites.id})
              and (earlier.op = 'answer' and ${calWrites.op} = 'answer' and
                ${calWrites.payload} #>> '{act,scope,kind}' = 'record') is not true
              and (
                (${observingOutlookReply(sql`earlier.op`, sql`earlier.payload`)}
                  and earlier.payload #>> '{act,scope,kind}' = 'occurrence'
                  and earlier.payload #>> '{act,scope,at}' = ${calWrites.payload} #>> '{act,scope,at}')
                or (earlier.id::text = ${calWrites.payload} ->> 'after'
                  and (earlier.payload #>> '{act,scope,kind}' is distinct from 'occurrence'
                    or ${calWrites.payload} #>> '{act,scope,kind}' is distinct from 'occurrence'
                    or earlier.payload #>> '{act,scope,at}' = ${calWrites.payload} #>> '{act,scope,at}'))
              )
          )`
              : undefined,
          ),
        )
        .orderBy(
          ...(provider === "microsoft" ? [asc(observing)] : []),
          asc(waiting),
          asc(sql`case when ${waiting} then ${calWrites.nextAttemptAt} end`),
          asc(calWrites.createdAt),
          asc(sql`coalesce((${calWrites.payload}->'part'->>'n')::int, 1)`),
          asc(calWrites.id),
        )
        .limit(1);
      if (head === undefined) return { kind: "none" };
      let payload = parseWritePayload(head.payload);
      const reply = sentAnswer(payload);
      if (head.waiting) return { kind: "wait", at: head.nextAttemptAt! };
      // Held by another drain this moment: the queue is someone else's for now, and its order is kept.
      const [locked] = await dialect(tx).skipLocked(
        tx
          .select({ id: calWrites.id })
          .from(calWrites)
          .where(
            and(
              eq(calWrites.id, head.id),
              eq(calWrites.accountId, key.accountId),
              eq(calWrites.state, "pending"),
              eq(calWrites.attempts, head.attempts),
            ),
          ),
        { mode: "update" },
      );
      if (locked === undefined) return { kind: "busy" };
      // The second part of a press goes only after its first is done: a first refused takes it along (a row recorded otherwise).
      const [first] =
        payload?.part?.n === 2 && payload.after !== null
          ? await tx
              .select({ state: calWrites.state, key: calWrites.idempotencyKey, payload: calWrites.payload })
              .from(calWrites)
              .where(and(eq(calWrites.id, payload.after), eq(calWrites.accountId, key.accountId)))
              .limit(1)
          : [];
      const write: ClaimedWrite = {
        id: head.id,
        attempts: head.attempts,
        op: head.op,
        calendarId: head.calendarId,
        calendarProviderId: head.calendarProviderId,
        eventId: head.eventId,
        baseVersionTag: head.baseVersionTag,
        provisional: false,
        copied: payload?.transfer !== undefined,
        toCalendarId: payload?.act.kind === "calendar_event_move" ? payload.act.toCalendarId : null,
        kept: appliedPayloadOf(payload?.act ?? null),
        draftSession: payload?.draftSession,
      };
      // A press's second part whose first is done is the repair of a press half carried out (the series ends at the provider, and
      // the days after it are nowhere else): it is never too old to make. Every other write is never sent late.
      const halfDone =
        payload?.part?.n === 2 &&
        payload.after !== null &&
        (first === undefined || first.state === "applied");
      // A series' end claimed before and too old now is not sent, and is not refused before it is looked at at the provider: its
      // attempt may have landed unheard. It is claimed to be looked at (`late`): the writer reads the member and sends nothing. Found
      // ended exactly where the press ends it, on another version than the press was made on, and the end maybe its own, the row is
      // closed as applied with its day kept: its second part is then the repair of a press half carried out. Otherwise it expires;
      // a read that fails waits as any attempt does; nothing goes late (the third recheck's third finding; the fourth recheck's, of
      // an end that lands as the turn is cut, then the queue's age).
      const endDay =
        payload !== null && "scope" in payload.act && payload.act.scope.kind === "following"
          ? payload.act.scope.at
          : null;
      const late = !head.spent && head.aged && endDay !== null && head.attempts > 0 && head.eventId !== null;
      const legacyAttempt =
        provider === "microsoft" &&
        payload?.act.kind === "calendar_event_answer" &&
        payload.answerDispatch === undefined &&
        head.attempts > 0;
      const dispatched = payload?.acceptedAnswerId || reply || legacyAttempt;
      const expired = head.spent || (head.aged && !halfDone && !late && !dispatched);
      const finalMove = expired && !!payload?.transfer?.progress;
      if ((expired && !finalMove) || payload === null || (first !== undefined && first.state !== "applied")) {
        const changes: CalendarChange[] = [];
        const word =
          payload === null
            ? "content_refused"
            : expired
              ? dispatched
                ? "answer_unconfirmed"
                : "expired"
              : "earlier_refused";
        await refuseInTx(tx, key.accountId, write, word, changes);
        await recordCalendarChanges(tx as unknown as LedgerTx, key.accountId, changes);
        if (word === "expired") tally.expired += 1;
        else tally.refused += 1;
        continue;
      }
      const readDeleteGuests =
        payload.act.kind === "calendar_event_update" ||
        ((payload.act.kind === "calendar_event_delete" || payload.act.kind === "calendar_event_move") &&
          (provider === "google" || provider === "microsoft"));
      const deletingDay =
        (provider === "google" || provider === "microsoft") &&
        payload.act.kind === "calendar_event_delete" &&
        payload.act.audience &&
        payload.act.scope.kind === "occurrence"
          ? { at: payload.act.scope.at, eventId: payload.act.eventId }
          : undefined;
      const event =
        head.eventId === null
          ? undefined
          : await storedEventOf(
              tx,
              key.accountId,
              head.calendarId,
              head.eventId,
              readDeleteGuests,
              deletingDay,
            );
      // A series' row can leave the mirror before the final read of its acknowledged decline.
      const removedMaster =
        provider === "microsoft" &&
        payload.act.kind === "calendar_event_answer" &&
        payload.act.answer === "declined" &&
        payload.act.scope.kind === "record" &&
        reply?.phase === "accepted" &&
        reply.id === reply.source;
      if (event === undefined && head.op !== "create" && !payload.transfer?.progress && !removedMaster) {
        // Its event is gone from the store: a removal is done; anything else has nothing left to change. And so has a removal of
        // days that a press of the queue gave a series of their own since it was recorded (the days from a day on; one day, where a
        // press ended the series at or before it): they stand in that series, and the removal is not shown done.
        const days =
          payload.act.kind === "calendar_event_delete" && payload.act.scope.kind !== "record"
            ? payload.act.scope
            : null;
        const movedOn =
          days !== null &&
          head.eventId !== null &&
          (await endedSince(
            tx,
            key.accountId,
            { id: head.id, eventId: head.eventId, createdAt: head.createdAt },
            days.kind === "occurrence" ? { day: days.at } : {},
          ));
        if (head.op === "delete" && !movedOn) {
          await tx
            .update(calWrites)
            .set({ state: "applied", payload: write.kept, nextAttemptAt: null, updatedAt: sql`now()` })
            .where(and(eq(calWrites.id, head.id), eq(calWrites.accountId, key.accountId)));
          tally.applied += 1;
        } else {
          await tx
            .delete(calWrites)
            .where(and(eq(calWrites.id, head.id), eq(calWrites.accountId, key.accountId)));
          tally.orphaned += 1;
        }
        continue;
      }
      // Confirmation follows the read, but a due orphan above must release the queue.
      if (provider === "microsoft" && reply && !reply.removed) return { kind: "none" };
      // The letting go of the days from a day on, recorded before a press of the queue gave days of this series a series of their own,
      // names days that are no longer this series': it is not sent, and not done as it stands either: refused for its copy, it is
      // made again on what the calendar shows (the fourth recheck's finding of a removal shown done while its days stand). And so
      // is a new repeat for the whole series recorded before a write of the queue ended it at a day (a press, or those days let
      // go): it was made on the series whole, and written onto the ended one it would give it those days back, twice where a
      // press made them a series of their own.
      if (
        head.eventId !== null &&
        ((payload.act.kind === "calendar_event_delete" &&
          payload.act.scope.kind === "following" &&
          (await endedSince(tx, key.accountId, {
            id: head.id,
            eventId: head.eventId,
            createdAt: head.createdAt,
          }))) ||
          (payload.act.kind === "calendar_event_update" &&
            payload.act.scope.kind === "record" &&
            payload.act.change.repeat !== undefined &&
            (await endedSince(
              tx,
              key.accountId,
              { id: head.id, eventId: head.eventId, createdAt: head.createdAt },
              { lettingGo: true },
            ))))
      ) {
        const changes: CalendarChange[] = [];
        await refuseInTx(tx, key.accountId, write, "version_stale", changes);
        await recordCalendarChanges(tx as unknown as LedgerTx, key.accountId, changes);
        tally.refused += 1;
        continue;
      }
      // The whole series removed while the second part of a press made from it stands refused: that press's days are made a series
      // of their own from this series' record, which the removal would take with it (and, where the press's first part is the one
      // refused, whatever its word, its days themselves): they would be nowhere for good. Refused with it, nothing sent: the press is
      // tried again or let go first, then the removal's retry goes (the fifth recheck's finding; the same behind a press refused whole).
      if (
        payload.act.kind === "calendar_event_delete" &&
        payload.act.scope.kind === "record" &&
        head.eventId !== null &&
        (await secondPartRefused(tx, key.accountId, head.eventId))
      ) {
        const changes: CalendarChange[] = [];
        await refuseInTx(tx, key.accountId, write, "earlier_refused", changes);
        await recordCalendarChanges(tx as unknown as LedgerTx, key.accountId, changes);
        tally.refused += 1;
        continue;
      }
      // Take a fresh grant before claiming an edit that the saved read-only grant would refuse.
      if (
        head.calendarAccess === "reader" &&
        !late &&
        payload.act.kind === "calendar_event_update" &&
        input.provider.reader.readWriteAccess &&
        input.provider.writer !== null &&
        !checkedAccess.has(head.calendarId)
      ) {
        return {
          kind: "check_access",
          calendarId: head.calendarId,
          providerId: head.calendarProviderId,
          principal: held.principal,
        };
      }
      const prepared =
        provider === "microsoft" &&
        payload.act.kind === "calendar_event_answer" &&
        ((payload.acceptedAnswerId !== undefined && event !== undefined) ||
          (head.attempts === 0 && !payload.answerDispatch));
      if (prepared) {
        const { acceptedAnswerId, ...rest } = payload;
        payload = {
          ...rest,
          answerDispatch:
            acceptedAnswerId && event
              ? { phase: "accepted", id: acceptedAnswerId, source: event.providerId }
              : { phase: "ready" },
        };
      }
      const [claimedRow] = await tx
        .update(calWrites)
        .set({
          ...(prepared && { payload }),
          attempts: sql`${calWrites.attempts} + 1`,
          nextAttemptAt: sql`now() + make_interval(secs => ${WRITE_LEASE_MS / 1000})`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(calWrites.id, head.id),
            eq(calWrites.accountId, key.accountId),
            eq(calWrites.attempts, head.attempts),
            eq(calWrites.state, "pending"),
          ),
        )
        .returning({ attempts: calWrites.attempts });
      if (claimedRow === undefined) return { kind: "busy" };
      const attendeeAddresses = await ownOrganizerAddresses(tx, key.accountId, held.principal);
      const schedulingAddresses = held.organizerAddresses ?? [];
      const owners = new Set([...attendeeAddresses, ...schedulingAddresses]);
      const exception =
        payload.exception === undefined
          ? undefined
          : await reviewedExceptionOf(
              tx,
              key.accountId,
              head.calendarId,
              payload,
              event,
              owners,
              head.calendarAccess,
              head.attempts === 0 && !payload.exception.masterReceipt,
              input.provider.reader.provider,
            );
      let ownInvitee: string | null = null;
      let answerGuests: StoredEvent["answerGuests"];
      if (event !== undefined && payload.act.kind === "calendar_event_answer") {
        const people = await tx
          .select({ address: calAttendees.address, role: calAttendees.role, name: calAttendees.name })
          .from(calAttendees)
          .where(and(eq(calAttendees.accountId, key.accountId), eq(calAttendees.eventId, head.eventId!)));
        answerGuests = people;
        const attendee = connectedAttendee(
          people
            .filter(({ role }) => role === "required" || role === "optional")
            .map(({ address }) => address),
          held.principal,
          attendeeAddresses,
          input.provider.reader.provider === "caldav" ? schedulingAddresses : [],
        );
        const copy = payload.act.copy;
        ownInvitee =
          copy &&
          (copy.calendarId !== head.calendarId ||
            head.calendarAccess !== "owner" ||
            copy.attendee !== attendee)
            ? null
            : attendee;
      }
      let to: Extract<Claim, { kind: "claimed" }>["to"] = null;
      if (
        write.toCalendarId !== null &&
        payload.act.kind === "calendar_event_move" &&
        payload.act.toCalendarId === write.toCalendarId &&
        !payload.transfer
      ) {
        const [dest] = await tx
          .select({
            providerId: calCalendars.providerId,
            access: calCalendars.access,
            nativeMove: calCalendars.nativeMove,
          })
          .from(calCalendars)
          .where(
            and(
              eq(calCalendars.id, write.toCalendarId),
              eq(calCalendars.accountId, key.accountId),
              eq(calCalendars.connectionId, key.id),
            ),
          )
          .limit(1);
        // The write door checked MOVE at both ends. A read-only listing doesn't check the
        // destination capability, so let a fresh grant and the provider decide in that case.
        const needsGrant = dest?.access === "reader" && input.provider.reader.readWriteAccess !== undefined;
        if (
          dest &&
          (dest.access === "owner" || dest.access === "writer" || needsGrant) &&
          (input.provider.writer?.provider === "google" ||
            (input.provider.writer?.provider === "caldav" &&
              head.calendarNativeMove &&
              (dest.nativeMove || needsGrant)))
        ) {
          to = { providerId: dest.providerId, needsGrant };
        }
      }
      let organizer: string | null;
      if (input.provider.reader.provider === "caldav") {
        const existing =
          payload.act.kind === "calendar_event_update" ? event?.organizer?.trim().toLowerCase() : null;
        organizer = existing
          ? schedulingAddresses.includes(existing)
            ? existing
            : null
          : (schedulingAddresses.find((address) => attendeeAddresses.has(address)) ??
            schedulingAddresses[0] ??
            null);
      } else {
        organizer = organizerPrincipalAddress(held.principal) ?? [...attendeeAddresses][0] ?? null;
      }
      // The first of a press's two parts is sent only where its second could be sent after it: else neither is.
      let second: Second | "unreadable" | null = null;
      if (payload.part?.n === 1) {
        const [next] = await tx
          .select({
            id: calWrites.id,
            payload: calWrites.payload,
            createdAt: calWrites.createdAt,
            createdVersion: calWrites.baseVersionTag,
          })
          .from(calWrites)
          .where(
            and(
              eq(calWrites.accountId, key.accountId),
              eq(calWrites.idempotencyKey, `${payload.part.of}:2`),
              eq(calWrites.state, "pending"),
            ),
          )
          .limit(1);
        const read = next === undefined ? null : parseWritePayload(next.payload);
        second =
          next === undefined
            ? null
            : read === null
              ? "unreadable"
              : {
                  id: next.id,
                  payload: read,
                  createdAt: next.createdAt,
                  createdVersion: next.createdVersion,
                };
      }
      // The second part of a press on a day and the days after it is made from the series it comes from, as the store holds it.
      const from = payload.part?.n === 2 ? payload.part.from : undefined;
      const source =
        from === undefined
          ? undefined
          : ((await storedEventOf(tx, key.accountId, head.calendarId, from.eventId)) ?? null);
      // A series' end found at the provider is this write's own only where an earlier attempt of it may have made it (it was
      // claimed before) and no other write may have: never on a write's first attempt.
      const act = payload.act;
      const endsAt = "scope" in act && act.scope.kind === "following" ? act.scope.at : null;
      const mayBeDone =
        endsAt !== null &&
        head.attempts > 0 &&
        head.eventId !== null &&
        !(await anotherMayHaveEnded(tx, key.accountId, { id: head.id, eventId: head.eventId }, endsAt));
      if (deps.lag) {
        tally.lagMs ??= Math.max(
          0,
          deps.clock.now() - Math.max(head.createdAt.getTime(), head.nextAttemptAt?.getTime() ?? 0),
        );
      }
      return {
        kind: "claimed",
        write: {
          ...write,
          attempts: claimedRow.attempts,
          calendarAccess: head.calendarAccess,
          createdAt: head.createdAt,
          provisional: event !== undefined && event.providerId === `pending:${head.id}`,
          series: event !== undefined && writeRowOf(event) === "series",
          // Use the copy actually sent, including any earlier edits carried through the queue.
          edit:
            act.kind === "calendar_event_update" &&
            ((act.scope.kind === "record" && !payload.exception) ||
              (act.scope.kind === "occurrence" && input.provider.reader.provider === "caldav")) &&
            head.baseVersionTag &&
            event?.versionTag === head.baseVersionTag &&
            event.updatedAt
              ? {
                  editBase: event.updatedAt.toISOString(),
                  ...(act.scope.kind === "occurrence" && { editOccurrence: act.scope.at }),
                }
              : undefined,
        },
        payload,
        to,
        organizer,
        principal: held.principal,
        owners,
        second,
        source,
        exception,
        mayBeDone,
        late,
        finalMove,
        key: head.key,
        firstKey: first?.key ?? null,
        firstEnded: first !== undefined && first.state === "applied" ? endedDayOf(first.payload) : null,
        place: proofPlaceOf(input.provider.reader.provider, held.serverUrl),
        event: event === undefined ? null : { ...event, ownInvitee, answerGuests },
      };
    }
    return { kind: "busy" };
  });
  return done === "gone" ? { kind: "gone" } : done;
}

/**
 * Did a press of the queue give days of this event's series a series of their own after `head` was recorded: an applied change of
 * the event that keeps the day it ended the series at (`appliedPayloadOf`), closed after it? `o.lettingGo`: or were its days from a
 * day on let go since (an applied removal that keeps that day): any end of the queue's. `o.day`: asked of one day, only a press
 * that ended the series at or before that day took it along (a day whose key tells no moment is taken for one it took).
 */
async function endedSince(
  tx: Tx,
  accountId: string,
  head: { readonly id: string; readonly eventId: string; readonly createdAt: Date },
  o: { readonly day?: string; readonly lettingGo?: boolean } = {},
): Promise<boolean> {
  const ends = await tx
    .select({ op: calWrites.op, payload: calWrites.payload, updatedAt: calWrites.updatedAt })
    .from(calWrites)
    .where(
      and(
        eq(calWrites.accountId, accountId),
        eq(calWrites.eventId, head.eventId),
        eq(calWrites.state, "applied"),
        sql`${calWrites.id} <> ${head.id}`,
      ),
    );
  return ends.some((e) => {
    const ended = endedDayOf(e.payload);
    if (
      ended === null ||
      e.updatedAt.getTime() <= head.createdAt.getTime() ||
      (e.op !== "update" && o.lettingGo !== true)
    )
      return false;
    return o.day === undefined || !/^\d{1,16}$/.test(o.day) || Number(ended) <= Number(o.day);
  });
}

/**
 * Does the second part of a press made from this series stand refused: refused itself (its first part, done, ended the series), or
 * with its first part where that one was refused, whatever its word (the press's days are then still this series')? Only a second
 * part refused for its own copy bars nothing: its first part is done, its days are not this series' any more, and it is never
 * sent again.
 */
async function secondPartRefused(tx: Tx, accountId: string, eventId: string): Promise<boolean> {
  const refused = await tx
    .select({ refusal: calWrites.refusal, payload: calWrites.payload })
    .from(calWrites)
    .where(and(eq(calWrites.accountId, accountId), eq(calWrites.state, "refused")));
  return refused.some((r) => {
    const part = parseWritePayload(r.payload)?.part;
    return part?.n === 2 && part.from?.eventId === eventId && r.refusal !== "version_stale";
  });
}

/**
 * Could a series' end found at the provider be another write's of the queue, not this one's? Where
 * another write of the same event ended the series at that very day itself (its applied row keeps
 * that day, `appliedPayloadOf`), or where another press on that day is owed with an attempt counted
 * (it was claimed, and may be under way or have landed unheard: its own next attempt finds the end).
 * A refused press bars nothing, whatever its word: it stays refused for good, and the day an applied
 * row keeps already stops every double, since whichever press takes the end bars the rest by its row
 * (the third recheck's first finding). A write that ended nothing there (a day cancelled, found done,
 * a title) made no end; a press never claimed never reached the server.
 */
async function anotherMayHaveEnded(
  tx: Tx,
  accountId: string,
  head: { readonly id: string; readonly eventId: string },
  at: string,
): Promise<boolean> {
  const others = await tx
    .select({
      state: calWrites.state,
      refusal: calWrites.refusal,
      attempts: calWrites.attempts,
      payload: calWrites.payload,
    })
    .from(calWrites)
    .where(
      and(
        eq(calWrites.accountId, accountId),
        eq(calWrites.eventId, head.eventId),
        sql`${calWrites.id} <> ${head.id}`,
      ),
    );
  return others.some((o) => {
    if (o.state === "applied") return endedDayOf(o.payload) === at;
    if (o.state !== "pending" || o.attempts <= 0) return false;
    const act = parseWritePayload(o.payload)?.act;
    return act !== undefined && "scope" in act && act.scope.kind === "following" && act.scope.at === at;
  });
}

/**
 * An event of this account's calendar as a write reads it, with its series' changed days counted
 * (the rows of its UID in its calendar that each replace one of its days); `undefined` where the
 * store holds none.
 */
async function storedEventOf(
  tx: Tx,
  accountId: string,
  calendarId: string,
  eventId: string,
  readDeleteGuests = false,
  deletingDay?: { at: string; eventId: string },
): Promise<StoredEvent | undefined> {
  const query = tx
    .select({
      providerId: calEvents.providerId,
      original: calendarOriginalOf(),
      portableCopy: calEvents.portableCopy,
      partial: calEvents.partial,
      uid: calEvents.uid,
      sequence: calEvents.sequence,
      title: calEvents.title,
      place: calEvents.place,
      callLink: calEvents.callLink,
      private: calEvents.private,
      versionTag: calEvents.versionTag,
      notes: calEvents.notes,
      updatedAt: calEvents.updatedAt,
      startsAt: calEvents.startsAt,
      endsAt: calEvents.endsAt,
      status: calEvents.status,
      thisAndFuture: calEvents.thisAndFuture,
      organizer: calEvents.organizer,
      calendarOrganizer: calEvents.calendarOrganizer,
      myAnswer: calEvents.myAnswer,
      repeatRule: calEvents.repeatRule,
      recurrenceId: calEvents.recurrenceId,
      addedDates: calEvents.addedDates,
      excludedDates: calEvents.excludedDates,
      startKind: calEvents.startKind,
      startLocal: calEvents.startLocal,
      startZone: calEvents.startZone,
      duration: calEvents.duration,
      endKind: calEvents.endKind,
      endLocal: calEvents.endLocal,
      endZone: calEvents.endZone,
    })
    .from(calEvents)
    .where(
      and(
        eq(calEvents.id, eventId),
        eq(calEvents.accountId, accountId),
        eq(calEvents.calendarId, calendarId),
      ),
    )
    .limit(1);
  const [held] = await (readDeleteGuests ? dialect(tx).forUpdate(query, { mode: "update" }) : query);
  if (held === undefined) return undefined;
  // What the store keeps no field of is read off the stored text, as the door reads it.
  const event = { ...held, ...storedObjectFacts(held.original, held.organizer) };
  const [changed] =
    writeRowOf(event) !== "series"
      ? []
      : await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(calEvents)
          .where(
            and(
              eq(calEvents.accountId, accountId),
              eq(calEvents.calendarId, calendarId),
              eq(calEvents.uid, event.uid),
              deletingDay ? eq(calEvents.recurrenceId, deletingDay.at) : sql`${calEvents.recurrenceId} <> ''`,
            ),
          );
  const deleteGuests =
    readDeleteGuests && !held.partial
      ? await tx
          .select({ address: calAttendees.address, name: calAttendees.name })
          .from(calAttendees)
          .where(
            and(
              eq(calAttendees.accountId, accountId),
              eq(calAttendees.eventId, deletingDay?.eventId ?? eventId),
            ),
          )
      : undefined;
  return {
    ...event,
    changedDays: changedDaysOf(event, Number(changed?.n ?? 0)),
    ownInvitee: null,
    deleteGuests,
  };
}

/** The named exception is from the same account, calendar and series. Provider writes still use its recorded tag. */
async function reviewedExceptionOf(
  tx: Tx,
  accountId: string,
  calendarId: string,
  payload: CalendarWritePayload,
  master: StoredEvent | undefined,
  owners: ReadonlySet<string>,
  access: string,
  first: boolean,
  provider: string,
): Promise<NonNullable<WriteTarget["exception"]> | "stale"> {
  const { act, exception } = payload;
  if (
    !exception ||
    !master ||
    (act.kind !== "calendar_event_update" &&
      act.kind !== "calendar_event_answer" &&
      !(
        (provider === "google" || provider === "microsoft") &&
        act.kind === "calendar_event_delete" &&
        act.scope.kind !== "record" &&
        act.audience
      )) ||
    writeRowOf(master, act) !== "series"
  )
    return "stale";
  const occurrence = timeOfKey(exception.occurrence);
  if (!occurrence) return "stale";
  const paired = exceptionBaseOf(act.base);
  if (act.scope.kind !== "occurrence" && paired === null) return "stale";
  const selected = await storedEventOf(tx, accountId, calendarId, exception.id);
  if (!selected && first) return "stale";
  if (
    selected &&
    (selected.uid !== master.uid ||
      selected.recurrenceId !== exception.occurrence ||
      selected.providerId !== exception.providerId ||
      selected.partial ||
      selected.thisAndFuture ||
      selected.status === "cancelled" ||
      (act.kind === "calendar_event_answer"
        ? !isAttendeeCopy(selected, owners, access, provider) ||
          selected.organizer !== master.organizer ||
          selected.myAnswer === null
        : isAttendeeCopy(selected, owners, access, provider)))
  )
    return "stale";
  if (
    first &&
    (selected?.updatedAt?.getTime() !== Date.parse(paired?.[0] ?? act.base) ||
      selected?.versionTag !== exception.version ||
      (paired && master.updatedAt?.getTime() !== Date.parse(paired[1])))
  )
    return "stale";
  return { id: exception.providerId, version: exception.version, occurrence };
}

function sentAnswer(payload: CalendarWritePayload | null) {
  const dispatch = payload?.answerDispatch;
  return dispatch && dispatch.phase !== "ready" ? dispatch : undefined;
}

/** The writer's call, made with no transaction open; a throw out of a writer is answered `unknown`. */
function accessReadFailure(signal: AbortSignal): Outcome {
  return { ok: false, reason: signal.aborted ? "timeout" : "unknown", retryAfterMs: null };
}

async function carryOut(
  deps: WriteDrainDeps,
  input: CalendarWriteDrainInput,
  word: ProviderWord,
  claim: Extract<Claim, { kind: "claimed" }>,
): Promise<Outcome> {
  const fixes = providerEnabled(deps.fixes, word);
  const refused = (reason: WriteWord): Outcome => ({ ok: false, reason, retryAfterMs: null }) as Outcome;
  const writer = input.provider.writer;
  const writable = claim.write.calendarAccess === "owner" || claim.write.calendarAccess === "writer";
  const progress = claim.payload.transfer?.progress;
  if (writer === null)
    return claim.finalMove
      ? moveRefusal("move_unresolved")
      : progress
        ? retryTransfer
        : refused("unsupported");
  const dispatch = sentAnswer(claim.payload);
  const reply = claim.payload.act;
  if (word === "microsoft" && dispatch && reply.kind === "calendar_event_answer") {
    const occurrence = reply.scope.kind === "occurrence" ? timeOfKey(reply.scope.at) : null;
    if (reply.scope.kind === "occurrence" && occurrence === null) return refused("content_refused");
    try {
      return await writer.answer(
        input.connection,
        { id: claim.write.calendarProviderId },
        {
          id: dispatch.source,
          version: claim.write.baseVersionTag ?? "",
          text: null,
          occurrence,
          ...(occurrence && { recurringSeries: true }),
          ...(claim.exception && claim.exception !== "stale" ? { exception: claim.exception } : {}),
        },
        { as: claim.event?.ownInvitee ?? "", reply: REPLY[reply.answer], dispatch },
        input.signal,
      );
    } catch {
      return refused("unknown");
    }
  }
  // A reviewed removal can still be queued when this worker rolls back.
  if (
    !fixes &&
    word === "microsoft" &&
    reply.kind === "calendar_event_delete" &&
    reply.scope.kind === "occurrence" &&
    reply.audience &&
    !exceptionBaseOf(reply.base) &&
    claim.payload.exception
  )
    return refused("not_available_yet");
  if (claim.exception === "stale") return refused("version_stale");
  if (!writable && !progress) return refused("read_only");
  const part = claim.payload.part;
  // A press's parts go only as the door records them: no part of a press is sent out of its press (a change of a day and the days
  // after it without its second part, their removal with one, a second part after another than its own first).
  if (claim.second === "unreadable") return refused("content_refused");
  if (
    !pressShaped({
      act: claim.payload.act,
      part,
      key: claim.key,
      firstKey: claim.firstKey,
      second: claim.second !== null,
      firstEnded: claim.firstEnded,
    })
  )
    return refused("content_refused");
  // A press's second part comes from its series: one that does not say where from would be made of the act's fields alone, and is not sent.
  if (
    part?.n === 2 &&
    claim.payload.act.kind === "calendar_event_create" &&
    (part.from === undefined || claim.source === undefined)
  )
    return refused("content_refused");
  const second = claim.second;
  if (claim.payload.transfer) {
    try {
      return await carryTransfer(deps, input, claim, writable);
    } catch {
      return claim.finalMove ? moveRefusal("move_unresolved") : retryTransfer;
    }
  }
  const submitted = claim.payload.act;
  const paired = submitted.kind === "calendar_event_create" ? null : exceptionBaseOf(submitted.base);
  const reviewedDay =
    claim.payload.exception !== undefined &&
    ((submitted.kind === "calendar_event_answer" && submitted.scope.kind === "occurrence") ||
      (submitted.kind === "calendar_event_delete" &&
        !!submitted.audience &&
        ((paired && (word === "google" || word === "microsoft") && submitted.scope.kind !== "record") ||
          (fixes && word === "microsoft" && submitted.scope.kind === "occurrence"))));
  if (
    (!claim.exception && (paired || submitted.eventId !== claim.write.eventId)) ||
    (claim.exception &&
      (!claim.write.eventId || (submitted.kind !== "calendar_event_update" && !reviewedDay)))
  )
    return refused("content_refused");
  let act =
    claim.exception && claim.write.eventId && submitted.kind !== "calendar_event_create"
      ? {
          ...submitted,
          eventId: claim.write.eventId,
          base: paired?.[1] ?? claim.event?.updatedAt?.toISOString() ?? submitted.base,
        }
      : submitted;
  if (claim.payload.followDelete || (claim.payload.draftSession && act.kind === "calendar_event_update")) {
    const { event, write } = claim;
    const writableDraft =
      write.calendarAccess === "owner" || sharedCalDavCalendar(write.calendarAccess, word);
    if (
      !writableDraft ||
      !event ||
      event.partial ||
      writeRowOf(event) !== "single" ||
      !write.baseVersionTag ||
      (event.versionTag !== write.baseVersionTag && event.versionTag !== claim.payload.draftEditVersion)
    )
      return refused("version_stale");
    if (act.kind !== "calendar_event_delete" && act.kind !== "calendar_event_update")
      return refused("content_refused");
    const audience = confirmedDeleteAudience(claim.place, event, false, act.scope, undefined, deps.zones);
    if (!audience) return refused("version_stale");
    // A local draft has no provider organizer yet. Recheck its confirmed copy before writing.
    act =
      act.kind === "calendar_event_delete"
        ? { ...act, audience: undefined }
        : act.audience?.organizer === null
          ? { ...act, audience }
          : act;
  }
  let to = claim.to?.providerId ?? null;
  const reader = input.provider.reader;
  if (claim.to?.needsGrant && reader.readWriteAccess) {
    const access = await reader.readWriteAccess(
      input.connection,
      { id: claim.to.providerId },
      claim.principal,
      input.signal,
    );
    if (access === null || input.signal.aborted) return accessReadFailure(input.signal);
    if (access !== "owner" && access !== "writer") to = null;
  }
  const call = writeCallOf({
    fixes,
    place: claim.place,
    act,
    event: claim.event,
    base: claim.write.baseVersionTag,
    organizer: claim.organizer,
    owners: claim.owners,
    access: claim.write.calendarAccess,
    to,
    zones: deps.zones,
    now: deps.clock.now(),
    proven: deps.proven,
    cancellationAttempted: claim.write.attempts > 1 || claim.payload.cancellationAttempted === true,
    firstAttempt: claim.write.attempts === 1 && !claim.payload.exception?.masterReceipt,
    confirmedFollowing: second?.payload.part?.from?.confirmed,
    exception: claim.exception,
    seriesCancellation: claim.payload.seriesCancellation,
    ...(part?.from === undefined || claim.source === undefined
      ? {}
      : { continuation: { from: part.from, source: claim.source } }),
  });
  if (call.kind === "refuse") return refused(call.reason);
  // What the second part will ask, carried by the first: the writer makes the new series from the copy it ends before it sends
  // anything, so that nothing is sent of a press that cannot be finished.
  let then: SeriesContinuation | null = null;
  if (second !== null) {
    const from = second.payload.part?.from;
    if (from === undefined) return refused("content_refused");
    const after = writeCallOf({
      place: claim.place,
      act: second.payload.act,
      event: null,
      base: null,
      organizer: claim.organizer,
      owners: claim.owners,
      access: claim.write.calendarAccess,
      to: null,
      zones: deps.zones,
      now: deps.clock.now(),
      proven: deps.proven,
      continuation: {
        from,
        source: claim.event,
        newRepeat: act.kind === "calendar_event_update" && act.change.repeat != null,
      },
    });
    if (after.kind === "refuse") return refused(after.reason);
    if (after.kind !== "continue") return refused("content_refused");
    // The second part is the series the press makes of the series it was made on: its start, its end, its repeat (an end on a day
    // moved with a new time). Where the store holds another copy now (this press's own end, taken in after its answer was lost, or
    // someone else's), the first part's own precondition decides, and the second goes only where the first is found done.
    if (act.kind !== "calendar_event_update" || !secondPartIsThePress(act, second.payload))
      return refused("content_refused");
    if (
      claim.event !== null &&
      claim.event.versionTag === claim.write.baseVersionTag &&
      !secondPartHolds(claim.event, act, second.payload, deps.zones)
    ) {
      return refused("content_refused");
    }
    then = {
      key: { hex: second.id.replaceAll("-", "") },
      start: after.start,
      end: after.end,
      rule: after.rule,
      change: after.change,
      event: after.event,
      requireExisting: after.requireExisting,
      ...(after.requireExisting && { createdAtMs: second.createdAt.getTime() }),
      ...((word === "google" || word === "microsoft") &&
        after.requireExisting && {
          createdVersion: second.createdVersion ?? undefined,
          rememberCreatedVersion: async (version: string | null) => {
            const saved = await inConnection(input.db, input.key, async ({ tx }) => {
              const [holding] = await dialect(tx).forUpdate(
                tx
                  .select({ id: calWrites.id })
                  .from(calWrites)
                  .where(
                    and(
                      eq(calWrites.accountId, input.key.accountId),
                      eq(calWrites.id, claim.write.id),
                      eq(calWrites.state, "pending"),
                      eq(calWrites.attempts, claim.write.attempts),
                    ),
                  )
                  .limit(1),
                { mode: "update" },
              );
              if (!holding) return false;
              const [updated] = await tx
                .update(calWrites)
                .set({ baseVersionTag: version })
                .where(
                  and(
                    eq(calWrites.accountId, input.key.accountId),
                    eq(calWrites.calendarId, claim.write.calendarId),
                    eq(calWrites.id, second.id),
                    eq(calWrites.state, "pending"),
                  ),
                )
                .returning({ id: calWrites.id });
              return updated !== undefined;
            });
            if (saved !== true) throw new Error("the continuation is no longer queued");
          },
        }),
    };
  }
  const cal = { id: claim.write.calendarProviderId };
  const exceptionEdit =
    (word === "google" || word === "microsoft") &&
    claim.exception &&
    act.kind === "calendar_event_update" &&
    act.scope.kind === "record";
  const saveMasterReceipt: NonNullable<WriteTarget["rememberMasterReceipt"]> = async (receipt) => {
    const saved = await inConnection(input.db, input.key, async ({ tx }) => {
      const [updated] = await tx
        .update(calWrites)
        .set({
          payload: sql`jsonb_set(${calWrites.payload}, '{exception,masterReceipt}', ${JSON.stringify(receipt)}::jsonb)`,
        })
        .where(
          and(
            eq(calWrites.id, claim.write.id),
            eq(calWrites.accountId, input.key.accountId),
            eq(calWrites.calendarId, claim.write.calendarId),
            eq(calWrites.attempts, claim.write.attempts),
            eq(calWrites.state, "pending"),
            sql`${calWrites.payload}->'exception' is not null`,
            sql`coalesce(${calWrites.payload}->'exception'->'masterReceipt', ${JSON.stringify(receipt)}::jsonb) = ${JSON.stringify(receipt)}::jsonb`,
          ),
        )
        .returning({ id: calWrites.id });
      return updated !== undefined;
    });
    if (saved !== true) throw new Error("the master edit is no longer queued");
  };
  try {
    switch (call.kind) {
      case "create":
        return await writer.create(
          input.connection,
          cal,
          {
            key: { hex: claim.write.id.replaceAll("-", "") },
            event: call.draft,
            ...(fixes && word === "microsoft" && claim.write.attempts > 1 && { recover: true }),
          },
          input.signal,
        );
      case "change":
        return await writer.change(
          input.connection,
          cal,
          call.target.recurringSeries
            ? {
                ...call.target,
                writeKey: { hex: claim.write.id.replaceAll("-", "") },
                ...(exceptionEdit && {
                  masterReceipt: claim.payload.exception?.masterReceipt,
                  rememberMasterReceipt: saveMasterReceipt,
                }),
              }
            : word === "google" && claim.payload.draftSession
              ? {
                  ...call.target,
                  draftEdit: {
                    acceptedVersion: claim.payload.draftEditVersion,
                    rememberVersion: (version) => rememberDraftEditVersion(input, claim.write, version),
                  },
                }
              : call.target,
          call.change,
          input.signal,
        );
      case "remove":
        return await writer.remove(input.connection, cal, call.target, input.signal);
      case "answer":
        return await writer.answer(
          input.connection,
          cal,
          call.target,
          {
            as: call.as,
            reply: call.reply,
            ...(claim.write.attempts > 1 && { retry: true }),
            ...(word === "microsoft" && {
              dispatch: claim.payload.answerDispatch,
              rememberDispatch: (dispatch: AnswerDispatch, sent?: Extract<AnswerDispatch, { id: string }>) =>
                rememberAnswerDispatch(
                  input,
                  claim.write,
                  dispatch,
                  sent,
                  call.reply === "DECLINED" && claim.event?.uid && claim.event.startsAt
                    ? {
                        uid: claim.event.uid,
                        startsAt: claim.event.startsAt.getTime(),
                        endsAt: claim.event.endsAt?.getTime() ?? null,
                      }
                    : undefined,
                ),
            }),
          },
          input.signal,
        );
      case "move":
        return writer.moveEvent === null
          ? refused("unsupported")
          : await writer.moveEvent(
              input.connection,
              cal,
              { id: call.to },
              { ...call.target, ...(claim.write.attempts > 1 && { retryMove: true }) },
              input.signal,
            );
      case "end":
        return await writer.endSeries(
          input.connection,
          cal,
          call.target,
          {
            then,
            mayBeDone: claim.mayBeDone,
            late: claim.late,
            deleteFollowing: call.deleteFollowing,
          },
          input.signal,
        );
      case "continue":
        return await writer.continueSeries(
          input.connection,
          cal,
          {
            key: { hex: claim.write.id.replaceAll("-", "") },
            from: call.from,
            start: call.start,
            end: call.end,
            rule: call.rule,
            change: call.change,
            event: call.event,
            requireExisting: call.requireExisting,
            ...(call.requireExisting && {
              createdAtMs: claim.write.createdAt?.getTime(),
              ...((word === "google" || word === "microsoft") && {
                createdVersion: claim.write.baseVersionTag ?? undefined,
              }),
            }),
          },
          input.signal,
        );
    }
  } catch {
    return { ok: false, reason: "unknown", retryAfterMs: null };
  }
}

async function carryTransfer(
  deps: WriteDrainDeps,
  input: CalendarWriteDrainInput,
  claim: Extract<Claim, { kind: "claimed" }>,
  sourceWritable: boolean,
): Promise<Outcome> {
  const { write, payload } = claim;
  const transfer = payload.transfer!;
  if (!write.toCalendarId || !write.baseVersionTag || !input.provider.writer)
    return moveRefusal("move_unresolved");
  if (
    !transfer.progress &&
    (!claim.event ||
      payload.act.kind !== "calendar_event_move" ||
      payload.act.eventId !== write.eventId ||
      claim.event.versionTag !== write.baseVersionTag ||
      claim.event.partial ||
      claim.event.providerId !== transfer.source ||
      (sharedCopyNeedsProtection(claim.event, claim.owners, write.calendarAccess) &&
        claim.event.organizer !== null) ||
      isAttendeeCopy(claim.event, claim.owners, write.calendarAccess, input.provider.reader.provider))
  ) {
    return { ok: false, reason: "version_stale", retryAfterMs: null };
  }
  const destination =
    (await input.moveDestination?.(write.toCalendarId, transfer.progress === undefined)) ?? null;
  if (destination === "retry") return accessReadFailure(input.signal);
  const remember = async (progress: CalendarTransferProgress) => {
    const saved = await inConnection(input.db, input.key, async ({ tx }) => {
      const [row] = await tx
        .update(calWrites)
        .set({
          payload: { ...payload, transfer: { ...transfer, progress } },
        })
        .where(
          and(
            eq(calWrites.accountId, input.key.accountId),
            eq(calWrites.id, write.id),
            eq(calWrites.attempts, write.attempts),
            eq(calWrites.state, "pending"),
          ),
        )
        .returning({ id: calWrites.id });
      return row !== undefined;
    });
    return saved === true;
  };
  return transferPersonalEvent({
    source: {
      writer: input.provider.writer,
      connection: input.connection,
      cal: { id: write.calendarProviderId },
    },
    destination,
    transfer,
    originalVersion: write.baseVersionTag,
    sourceWritable,
    sourceAudience: payload.act.kind === "calendar_event_move" ? payload.act.audience : undefined,
    sourceOrganizers: claim.owners,
    final: claim.finalMove,
    key: { hex: write.id.replaceAll("-", "") },
    zones: deps.zones,
    signal: input.signal,
    remember,
  });
}

/** Record the exact response before returning the edit to the drain for settlement. */
async function rememberDraftEditVersion(
  input: CalendarWriteDrainInput,
  write: ClaimedWrite,
  version: string,
) {
  const saved = await inConnection(input.db, input.key, async ({ tx }) => {
    const [row] = await tx
      .update(calWrites)
      .set({ payload: sql`${calWrites.payload} || ${JSON.stringify({ draftEditVersion: version })}::jsonb` })
      .where(and(claimed(write, input.key.accountId), eq(calWrites.calendarId, write.calendarId)))
      .returning({ id: calWrites.id });
    return row !== undefined;
  });
  if (saved !== true) throw new Error("the draft edit is no longer queued");
}

async function rememberAnswerDispatch(
  input: CalendarWriteDrainInput,
  write: ClaimedWrite,
  dispatch: AnswerDispatch,
  sent: Extract<AnswerDispatch, { id: string }> | undefined,
  answerTarget: CalendarWritePayload["answerTarget"],
) {
  const saved = await inConnection(input.db, input.key, async ({ tx }) => {
    const [row] = await tx
      .update(calWrites)
      .set({
        payload: sql`(${calWrites.payload} - 'acceptedAnswerId') || ${JSON.stringify({ answerDispatch: dispatch, answerTarget })}::jsonb`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(calWrites.id, write.id),
          eq(calWrites.accountId, input.key.accountId),
          eq(calWrites.calendarId, write.calendarId),
          eq(calWrites.attempts, write.attempts),
          eq(calWrites.state, "pending"),
          sent
            ? sql`${calWrites.payload}->'answerDispatch' = ${JSON.stringify(sent)}::jsonb`
            : sql`coalesce(${calWrites.payload} #>> '{answerDispatch,phase}', 'ready') = 'ready' and ${calWrites.payload}->>'acceptedAnswerId' is null`,
        ),
      )
      .returning({ id: calWrites.id });
    if (row && write.eventId && dispatch.phase !== sent?.phase) {
      await recordCalendarChanges(tx as unknown as LedgerTx, input.key.accountId, [
        { kind: "calendar_event", id: write.eventId, op: "update" },
      ]);
    }
    return row !== undefined;
  });
  if (saved !== true) throw new Error("the invitation reply is no longer queued");
}

/** A lone write still gets its normal read for reconciliation. Protect other
 * events on this connection from spending attempts during a network outage. */
async function otherEventsPending(ctx: SettleContext, claim: Extract<Claim, { kind: "claimed" }>) {
  return inConnection(ctx.db, ctx.key, async ({ tx }) => {
    const [other] = await tx
      .select({ id: calWrites.id })
      .from(calWrites)
      .innerJoin(
        calCalendars,
        and(eq(calCalendars.id, calWrites.calendarId), eq(calCalendars.accountId, calWrites.accountId)),
      )
      .where(
        and(
          eq(calWrites.accountId, ctx.key.accountId),
          eq(calCalendars.connectionId, ctx.key.id),
          eq(calWrites.state, "pending"),
          sql`${calWrites.eventId} is distinct from ${claim.write.eventId}`,
          claim.payload.part
            ? sql`${calWrites.payload} #>> '{part,of}' is distinct from ${claim.payload.part.of}`
            : undefined,
        ),
      )
      .limit(1);
    return other !== undefined;
  });
}

/**
 * The write's end, as its answer has it. `"next"`: the drain goes on; `"stop"`: it ends for the
 * turn. "read" holds this event for the turn's read. A number is the time of a retry.
 */
async function settle(
  ctx: SettleContext,
  claim: Extract<Claim, { kind: "claimed" }>,
  answer: Outcome,
  tally: Tally,
  aborted: boolean,
): Promise<"next" | "read" | "stop" | number> {
  const w = claim.write;
  if ("moveRefusal" in answer || (claim.finalMove && ("pending" in answer || !answer.ok))) {
    const word = "moveRefusal" in answer ? answer.moveRefusal : "expired";
    tally.refused += 1;
    tally.reason = word;
    return (await settleRefused(ctx, w, word)) === "gone" ? "stop" : "next";
  }
  if ("pending" in answer) {
    const due = await settleLater(ctx, w, writeWait(w.attempts, null));
    return due === "gone" ? "stop" : due.getTime();
  }
  if (answer.ok && answer.answerPending) {
    const due = await settleLater(
      ctx,
      w,
      w.attempts === 1 ? ANSWER_READBACK_MS : writeWait(w.attempts, null),
    );
    return due === "gone" ? "stop" : due.getTime();
  }
  if (answer.ok) {
    const done = await settleApplied(
      ctx,
      w,
      answer.items,
      claim.event?.providerId ?? null,
      answer.written === true,
      answer.answerChanged,
    );
    if (typeof done === "string") return "stop";
    if (answer.answerChanged) {
      tally.refused += 1;
      tally.reason = "answer_changed";
    } else tally.applied += 1;
    tally.unkept += done.unkept;
    return "next";
  }
  if (ctx.word === "microsoft" && w.op === "answer") {
    const dispatched = await inConnection(ctx.db, ctx.key, async ({ tx }) => {
      const [row] = await tx
        .select({ payload: calWrites.payload })
        .from(calWrites)
        .where(
          and(
            eq(calWrites.accountId, ctx.key.accountId),
            eq(calWrites.id, w.id),
            eq(calWrites.attempts, w.attempts),
            eq(calWrites.state, "pending"),
          ),
        );
      return sentAnswer(parseWritePayload(row?.payload)) !== undefined;
    });
    if (dispatched === "gone") return "stop";
    // The worker can lose the result of the request after saving the dispatch.
    if (dispatched) {
      const due = await settleLater(ctx, w, ANSWER_READBACK_MS);
      return due === "gone" ? "stop" : due.getTime();
    }
  }
  // A series' end too old to send, looked at and not found its own: expired, nothing sent.
  if (claim.late && answer.reason === "version_stale") {
    tally.expired += 1;
    tally.reason = "expired";
    return (await settleRefused(ctx, w, "expired")) === "gone" ? "stop" : "next";
  }
  // The act itself is no shape this version writes: refused at once, nothing was sent.
  if (answer.reason === "content_refused" || answer.reason === "not_available_yet") {
    tally.refused += 1;
    tally.reason = answer.reason;
    return (await settleRefused(ctx, w, answer.reason)) === "gone" ? "stop" : "next";
  }
  const word = asWriteRefusal(answer.reason);
  tally.reason = word;
  // The worker stopping, or the turn out of time: the attempt was the turn's, not the write's; but it is never given back to zero,
  // of any write: its request may have been carried out as the turn ended (the fourth recheck's finding of a day's cancel so cut).
  if (aborted && word === "timeout") {
    await settleGivenBack(ctx, w, true);
    return "stop";
  }
  const plan = Object.hasOwn(WORD_PLAN, word) ? WORD_PLAN[word as keyof typeof WORD_PLAN] : null;
  if (plan === "reconnect") {
    await settleGivenBack(ctx, w);
    // A refused request alone cannot establish that the stored sign-in has
    // expired. Stop writing and let the ordinary read check the credential.
    if (word !== "sign_in_refused") tally.wait = { word: word as CalendarSyncFault, retryAfterMs: 0 };
    return "stop";
  }
  if (plan === "retry") {
    // A wait the provider named is the connection's, not this write's alone: nothing more of it is asked before it passes.
    const delay = writeWait(w.attempts, answer.retryAfterMs);
    // A timeout or an unknown failure can be specific to one event. Stop
    // when a second independent chain fails in the same turn.
    const event = claim.payload.part?.from?.eventId ?? w.eventId ?? w.id;
    tally.retryEvent ??= event;
    const network = word === "unavailable" || word === "connection_failed" || word === "host_unresolved";
    if (
      word === "throttled" ||
      (answer.retryAfterMs !== null && answer.retryAfterMs > 0) ||
      tally.retryEvent !== event ||
      (network && (await otherEventsPending(ctx, claim)))
    )
      tally.wait = { word: word as CalendarSyncFault, retryAfterMs: answer.retryAfterMs || delay };
    if (w.attempts >= WRITE_MAX_ATTEMPTS) {
      tally.refused += 1;
      const done = await settleRefused(ctx, w, word);
      return done === "gone" || tally.wait ? "stop" : "read";
    }
    const at = await settleLater(ctx, w, delay, tally.wait);
    return at === "gone" ? "stop" : at.getTime();
  }
  tally.refused += 1;
  return (await settleRefused(ctx, w, word)) === "gone" ? "stop" : "next";
}

/**
 * Applied rows past the days their keys are kept for, and refused rows whose event the store no
 * longer holds (no record carries their mark, so nobody could let them go), each at most a bound
 * a turn. An applied row that an owed or refused
 * write still names as the one it waits for (`after`: a press's first part, its second still to be
 * made) is kept while it does: its second part asks it (the second recheck's second finding). And
 * an applied row that keeps the day it ended a series at (a press's first part, or the letting go
 * of the days from a day on) is kept while a write of the same event, recorded before that row was
 * closed, stands owed or refused: that write's claim asks it, and tried again without it would take
 * this end for its own (the sixth recheck's finding of the cleanup after seven days).
 */
async function prune(input: CalendarWriteDrainInput): Promise<void> {
  await inConnection(input.db, input.key, async ({ tx }) => {
    const own = and(
      eq(calWrites.accountId, input.key.accountId),
      eq(calCalendars.connectionId, input.key.id),
    );
    const onCalendar = and(
      eq(calCalendars.id, calWrites.calendarId),
      eq(calCalendars.accountId, calWrites.accountId),
    );
    const named = (
      await tx
        .select({ after: sql<string | null>`${calWrites.payload}->>'after'` })
        .from(calWrites)
        .where(
          and(eq(calWrites.accountId, input.key.accountId), inArray(calWrites.state, ["pending", "refused"])),
        )
    )
      .flatMap((r) => (r.after === null ? [] : [r.after]))
      .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
    const old = await tx
      .select({ id: calWrites.id })
      .from(calWrites)
      .innerJoin(calCalendars, onCalendar)
      .where(
        and(
          own,
          or(eq(calWrites.state, "applied"), sql`${calWrites.payload} ->> 'replySuperseded' = 'true'`),
          sql`${calWrites.updatedAt} < now() - make_interval(secs => ${WRITE_APPLIED_KEPT_MS / 1000})`,
          ...(named.length === 0 ? [] : [notInArray(calWrites.id, named)]),
          sql`not (${calWrites.payload} ->> 'ended' is not null and exists (select 1 from cal_writes o where o.account_id = ${calWrites.accountId} and o.event_id = ${calWrites.eventId} and o.state in ('pending', 'refused') and o.created_at < ${calWrites.updatedAt}))`,
        ),
      )
      .limit(WRITE_PRUNE_PER_TURN);
    const unseen = await tx
      .select({ id: calWrites.id })
      .from(calWrites)
      .innerJoin(calCalendars, onCalendar)
      .leftJoin(
        calEvents,
        and(eq(calEvents.id, calWrites.eventId), eq(calEvents.accountId, calWrites.accountId)),
      )
      .where(
        and(
          own,
          eq(calWrites.state, "refused"),
          isNull(calEvents.id),
          sql`coalesce(${calWrites.payload} ->> 'replySuperseded', '') <> 'true'`,
          sql`not (coalesce(${calWrites.payload} #>> '{answerDispatch,phase}', '') = 'accepted'
          and ${calWrites.payload} #>> '{act,answer}' = 'declined'
          and ${calWrites.updatedAt} >= now() - make_interval(secs => ${WRITE_APPLIED_KEPT_MS / 1000}))`,
        ),
      )
      .limit(WRITE_PRUNE_PER_TURN);
    const ids = [...old, ...unseen].map((r) => r.id);
    if (ids.length > 0)
      await tx
        .delete(calWrites)
        .where(and(eq(calWrites.accountId, input.key.accountId), inArray(calWrites.id, ids)));
  });
}
