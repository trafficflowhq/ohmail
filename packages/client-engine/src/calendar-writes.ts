/**
 * THE CALENDAR'S QUEUE ON A DEVICE: a person's act on an event, made durable before anything goes on
 * the wire, sent under the key minted for the press on every attempt, and let go only on our server's
 * answer. Beside the mail's outbox, on the same rule (the intent is durable the moment it is
 * expressed), and apart from it, so the mail's verbs and the phone's engine stay as they are.
 *
 * A record per act at seq 0 in the mirror: `/sync` has no word for it, so no delta
 * contradicts it and the windowed prune never takes it. A reload reads the records back and sends
 * them again, in press order for related changes, under their own keys: our server makes one row of
 * one key, whatever arrives twice.
 *
 * Our server's answer carries the records of the events the act touched, each with its writes, and
 * they are laid into the mirror at once (read-your-writes), so a view passes from this queue's own
 * act to the record's mark without a gap. A refusal of our server's ends the act and is said beside
 * its event until the person acts on the event again.
 */
import type {
  CalendarAct, CalendarEventAct, CalendarEventRecord, CalendarProposalAct, CalendarRecord, CalendarSettingsWire, CalendarWriteAnswer,
} from "@ohmail/wire";
import { keepsWrite } from "./adapters/refusal-shape.js";
import { CalendarActKeys, eventsWithWrites, newEventOf, type CalendarDeviceRefusal, type DeviceAct, type EventWithWrites } from "./calendar-acts.js";
import {
  calendarSettlementExpiry, refusalWordOf, writeFaultOf, type CalendarResult, type CalendarSettlement,
} from "./calendar-receipts.js";
import { calendarChains, nextReady } from "./changes.js";
import type { MirrorStore } from "./store.js";
import { CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE, MutationRejectedError, type SyncChange } from "./types.js";

/** The mirror's client-local type of a calendar act this device still owes our server. */
export type { CalendarDecision } from "./store.js";
export { CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE, calendarSettlementExpiry };
export { refusalWordOf, writeFaultOf, type CalendarRefusalWord } from "./calendar-receipts.js";
/** The ordinary outbox shape. Older builds do not send the deferred shape. */
export const CALENDAR_OUTBOX_VERSION = 1;

const DEFERRED_ACT_VERSION = 2;
const ATTEMPT_MS = 15_000;
const CLAIM_MS = 30_000;
const REFUSAL_MS = 86_400_000;
/** How long a new event our server refused and took no copy of is kept: this device alone holds its words. */
const KEPT_CREATE_MS = 7 * 86_400_000;
const RECEIPT_MS = 5 * 60_000;
/** How long a receipt alone may say a change waits at our server: the time the read-back of its record is given to arrive. */
const RECEIPT_WAIT_MS = 30_000;
const RETRY_BASE_MS = 1000;
const RETRY_CAP_MS = 30_000;
/**
 * A network that comes and goes says "online" many times a minute. A change sent on one such word is not sent
 * again on the next ones for this long: it keeps the time its own doubling wait gave it.
 */
const RECONNECT_QUIET_MS = 15_000;

type CalendarOutboxRecord = {
  readonly key: string;
  readonly act: CalendarAct | CalendarProposalAct;
  /** When it was pressed (the device's clock), and the session's tiebreak within one millisecond. */
  readonly at: number;
  readonly n: number;
  readonly claimedUntil?: number;
  /** A counterproposal recovered from an earlier calendar copy. */
  readonly needsReview?: boolean;
  readonly reviewRefused?: true;
} & (
  | { readonly v: typeof CALENDAR_OUTBOX_VERSION; readonly notBefore?: never }
  | { readonly v: typeof DEFERRED_ACT_VERSION; readonly notBefore: number }
);

/** How a device reaches our server's three write routes. The engine's HTTP adapter is one. */
export interface CalendarWriteTransport {
  recoverProposal?(act: Counterproposal, key: string, signal?: AbortSignal): Promise<{ readonly answer: CalendarWriteAnswer; readonly seq: number | null }>;
  mailProposal?(act: CalendarProposalAct, key: string, signal?: AbortSignal): Promise<{ readonly answer: CalendarWriteAnswer; readonly seq: number | null }>;
  /** `POST /calendar/writes` under `key`. Throws `MutationRejectedError` on a refusal. */
  writeCalendar(act: CalendarEventAct, key: string, signal?: AbortSignal): Promise<{ readonly answer: CalendarWriteAnswer; readonly seq: number | null }>;
  /** `POST /calendar/writes/:id/retry`. */
  retryCalendarWrite(writeId: string, key: string, signal?: AbortSignal, resendReply?: true): Promise<{ readonly answer: CalendarWriteAnswer; readonly seq: number | null }>;
  /** `DELETE /calendar/writes/:id`. */
  dismissCalendarWrite(writeId: string, key: string, signal?: AbortSignal): Promise<{ readonly answer: CalendarWriteAnswer; readonly seq: number | null }>;
}

/** The account-bound operations a host needs to offer the calendar. */
export interface CalendarHostTransport extends CalendarWriteTransport {
  calendarSettings(): Promise<CalendarSettingsWire>;
  setSuggestionDismissed?(id: string, dismissed: boolean): Promise<void>;
}

export type Counterproposal = Extract<CalendarProposalAct, { kind: "calendar_event_propose" }>;

function isProposal(act: CalendarAct | CalendarProposalAct): act is CalendarProposalAct {
  return act.kind === "calendar_event_propose" || act.kind === "calendar_proposal_keep";
}

const knownActs = new Set<CalendarOutboxRecord["act"]["kind"]>([
  "calendar_event_create", "calendar_event_update", "calendar_event_move", "calendar_event_answer",
  "calendar_event_delete", "calendar_write_retry", "calendar_write_dismiss", "calendar_event_propose", "calendar_proposal_keep",
]);

function isRecord(v: unknown): v is CalendarOutboxRecord {
  if (!v || typeof v !== "object") return false;
  const record = v as Partial<CalendarOutboxRecord>;
  if (typeof record.key !== "string" || !record.act || typeof record.act !== "object") return false;
  return record.v === CALENDAR_OUTBOX_VERSION || (record.v === DEFERRED_ACT_VERSION &&
    (record.act.kind === "calendar_event_delete" || isProposal(record.act)) && Number.isFinite(record.notBefore));
}

const eventOf = (act: CalendarAct | CalendarProposalAct): string | null => ("eventId" in act ? act.eventId : null);

/** An account lock stops the request before the server can judge the calendar change. */
export function calendarWriteMayRetry(error: MutationRejectedError): boolean {
  return error.retryable || (error.status === 402 && error.code === "subscription_required");
}

/** Only a temporary response about this write lets another chain try the connection. */
function retryScope(error: unknown): "global" | "chain" {
  if (!(error instanceof MutationRejectedError) || error.status === null || error.retryAfterMs !== null ||
    keepsWrite(error.code) || [401, 402, 403, 408, 423, 429].includes(error.status) ||
    ["network", "timeout", "unreadable_response", "rate_limited", "subscription_required"].includes(error.code ?? "")) {
    return "global";
  }
  return "chain";
}

type PressOrder = Pick<CalendarOutboxRecord, "at" | "n" | "key">;

const inPressOrder = (a: PressOrder, b: PressOrder) =>
  a.at - b.at || a.n - b.n || (a.key < b.key ? -1 : 1);

export class CalendarNotStoredError extends Error {
  override readonly name = "CalendarNotStoredError";
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Calendar storage failed", { cause });
  }
}
export class CalendarWriteQueue {
  // These are the queue's current insertions. The sender reads only durable rows.
  private readonly inserting = new Map<string, CalendarOutboxRecord>();
  private readonly settlements = new Map<string, { claim: number | undefined; receipt: CalendarSettlement }>();
  private readonly keys = new CalendarActKeys();
  private readonly refused = new Map<string, CalendarDeviceRefusal>();
  private n = 0;
  private sending: Promise<void> | null = null;
  private followAgain = false;
  private generation = 0;
  private wake: ReturnType<typeof setTimeout> | null = null;
  private running = true;
  private attempt: AbortController | null = null;
  // The first owed press holds its dependants through nextReady, even after an unrelated success.
  /** `lifted`: when a reconnect last cut this change's wait short. */
  private readonly retries = new Map<string, { delay: number; at: number; offline: boolean; lifted?: number }>();
  private offline = false;
  /** When a reconnect last ended the hold the network's absence had put on every change. */
  private released: number | undefined;
  private sendingKey?: string;
  private retryDelay = 0;
  private retryAt = 0;

  constructor(
    private readonly store: MirrorStore,
    private readonly transport: CalendarWriteTransport,
    private readonly opts: {
      readonly uuid: () => string;
      readonly now: () => number;
      readonly keepRefusals?: boolean;
      readonly onChange?: () => void;
      readonly online?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
      readonly mayRun?: () => boolean;
    },
  ) {}

  /** What this device still owes, in the order it was pressed. */
  owed(): CalendarOutboxRecord[] {
    return this.store.entries<unknown>(CALENDAR_OUTBOX_TYPE).map((e) => e.entity).filter(isRecord)
      .sort(inPressOrder);
  }

  result(key: string): CalendarResult | null {
    const receipt = this.store.get<CalendarSettlement>(CALENDAR_SETTLEMENT_TYPE, key);
    if (!receipt || calendarSettlementExpiry(receipt) <= this.opts.now()) return null;
    if (receipt.result?.kind === "taken") return { kind: "taken" };
    if (receipt.result?.kind !== "refused") return null;
    const routeWord = refusalWordOf(receipt.result.word);
    return { kind: "refused", word: routeWord === "unknown" ? writeFaultOf(receipt.result.word) : routeWord };
  }

  /** The acts on events this device still owes, for the overlay. */
  deviceActs(): DeviceAct[] {
    const rows = new Map(this.owed().map((row) => [row.key, row] as const));
    for (const row of this.inserting.values()) {
      if (!rows.has(row.key)) rows.set(row.key, row);
    }
    if (!rows.size) return [];
    const ordered = [...rows.values()].sort(inPressOrder);
    const now = this.opts.now();
    const { ready } = this.select(
      ordered.map((entity) => ({ id: entity.key, entity })),
      now,
    );
    const claimed = ordered.reduce(
      (end, r) => (r.key === this.sendingKey ? end : Math.max(end, r.claimedUntil ?? 0)),
      0,
    );
    return ordered.flatMap((r) => {
      if (isProposal(r.act)) return [];
      const retry = this.retries.get(r.key);
      let wait: DeviceAct["wait"] = "sending";
      let nextAt: number | undefined;
      if (!this.mayRun()) wait = "paused";
      else if (r.key !== this.sendingKey) {
        if (r.notBefore !== undefined && r.notBefore > now) {
          wait = "undo";
          nextAt = r.notBefore;
        } else if (claimed > now) {
          wait = "other_window";
          nextAt = claimed;
        } else if (this.retryAt > now || (retry && retry.at > now)) {
          wait = (this.retryAt > now ? this.offline : retry?.offline) ? "offline" : "retry";
          nextAt = Math.max(this.retryAt, retry?.at ?? 0);
        } else if (ready?.key !== r.key) wait = "behind";
      }
      // These live facts must not become part of an act copied to storage or transport.
      const device: DeviceAct = { key: r.key, act: r.act };
      Object.defineProperties(device, {
        saved: { value: !this.inserting.has(r.key) },
        wait: { value: wait },
        nextAt: { value: nextAt },
      });
      return [device];
    });
  }

  private forgetRefusals(record: CalendarEventRecord): void {
    for (const mark of record.writes) {
      if (mark.state === "refused") this.keys.forget(mark.act?.eventId ?? record.id, mark.key);
    }
  }

  private keptRefusals() {
    const now = this.opts.now();
    return this.store.entries<CalendarSettlement>(CALENDAR_SETTLEMENT_TYPE).flatMap(({ id, entity }) => {
      if (calendarSettlementExpiry(entity) <= now || entity.reference?.type !== "event" ||
        entity.result?.kind !== "refused" || entity.result.write) return [];
      const { word, answer } = entity.result;
      const at = new Date(entity.expiresAt - (entity.made ? KEPT_CREATE_MS : REFUSAL_MS)).toISOString();
      return [{ event: entity.reference.id, key: id, word: refusalWordOf(word), at, ...(answer && { answer }) }];
    }).sort((a, b) => a.at.localeCompare(b.at));
  }

  async letGo(key: string): Promise<void> {
    if (!this.opts.keepRefusals || !this.keptRefusals().some(item => item.key === key)) return;
    await this.store.commitLocal([], [{ type: CALENDAR_SETTLEMENT_TYPE, id: key }]);
    this.opts.onChange?.();
  }

  /**
   * New events our server refused and took no copy of. The mirror holds none of them, so the act a receipt kept is
   * the only place their words are: the device alone has them, until the person reopens them or lets them go.
   * Refused because its calendar is gone, one stands on another calendar, where it can be seen and reopened.
   */
  refusedCreates(): EventWithWrites[] {
    const now = this.opts.now();
    return this.store.entries<CalendarSettlement>(CALENDAR_SETTLEMENT_TYPE).flatMap(({ entity }) => {
      if (entity?.result.kind !== "refused" || !entity.made || calendarSettlementExpiry(entity) <= now ||
        this.store.get("calendar_event", entity.reference.id)) return [];
      const route = refusalWordOf(entity.result.word);
      const record = newEventOf(entity.made);
      return [{
        record: { ...record, calendarId: this.standingCalendar(record.calendarId) },
        waiting: null,
        refusal: route === "unknown" ? writeFaultOf(entity.result.word) : route,
        refusedWriteId: null,
        neverSent: true as const,
      }];
    });
  }

  private standingCalendar(id: string): string {
    if (this.store.get("calendar", id)) return id;
    const others = this.store.entries<CalendarRecord | null>("calendar").flatMap(({ entity }) => entity?.shown ? [entity] : []);
    return (others.find(({ access }) => access === "owner" || access === "writer") ?? others[0])?.id ?? id;
  }

  /** Let go of the kept words of a new event, once the person has taken them back or thrown them away. */
  forgetRefusedCreate(eventId: string): Promise<void> {
    const gone = this.store
      .entries<CalendarSettlement>(CALENDAR_SETTLEMENT_TYPE)
      .filter(({ entity }) => entity?.made && entity.reference.id === eventId)
      .map(({ id }) => ({ type: CALENDAR_SETTLEMENT_TYPE, id }));
    if (!gone.length) return Promise.resolve();
    return this.store.commitLocal([], gone).then(() => {
      this.opts.onChange?.();
    });
  }

  /** Every event the mirror holds, with what waits for it and where. */
  events(): EventWithWrites[] {
    const records = this.store.entries<CalendarEventRecord | null>("calendar_event").map((e) => e.entity).filter((e): e is CalendarEventRecord => e !== null);
    for (const record of records) this.forgetRefusals(record);
    const now = this.opts.now();
    let copyOf: ((reference: CalendarSettlement["reference"]) => number) | undefined;
    const receipts = this.store
      .entries<CalendarSettlement>(CALENDAR_SETTLEMENT_TYPE)
      .flatMap(({ id, entity }) =>
        // A receipt speaks only until the record is read back: with its mark there the mark speaks, and with the
        // mark gone the write is settled or let go, whatever proof came with it. Read back is a copy later than the
        // one held when the receipt was made; where none comes, the receipt's own bound ends it.
        entity?.result?.kind === "taken" && entity.reference && (entity.waitUntil ?? 0) > now && calendarSettlementExpiry(entity) > now &&
        !(entity.seenSeq !== undefined && (copyOf ??= this.copySeqs())(entity.reference) > entity.seenSeq)
          ? [{ ...entity, key: id }]
          : [],
      );
    if (!this.opts.keepRefusals) return eventsWithWrites(records, this.deviceActs(), this.refused, receipts);
    // The mirror can finish opening after construction, or be refreshed by another window.
    const kept = this.keptRefusals().slice(-64);
    this.refused.clear();
    for (const refusal of kept) this.refused.set(refusal.event, refusal);
    const events = eventsWithWrites(records, this.deviceActs(), this.refused, receipts);
    if (kept.length === this.refused.size) return events;
    return events.map(item => {
      const older = kept.filter(r => r.event === item.record.id && r !== this.refused.get(r.event));
      if (!older.length) return item;
      return { ...item, refusals: [...(item.refusals ?? []),
        ...older.map(({ key, word, at }) => ({ key, word, at, writeId: null }))].sort((a,b) => a.at.localeCompare(b.at)) };
    });
  }

  /** The mirror's number of the copy it holds of the record a receipt speaks for: 0 where it holds none. */
  private copySeqs(): (reference: CalendarSettlement["reference"]) => number {
    const seqs = new Map<string, number>();
    for (const { id, entity, seq } of this.store.entries<CalendarEventRecord | null>("calendar_event")) {
      seqs.set(`event:${id}`, seq);
      for (const mark of entity?.writes ?? []) seqs.set(`write:${mark.id}`, seq);
    }
    return (reference) => seqs.get(`${reference.type}:${reference.id}`) ?? 0;
  }

  /**
   * A person's act, pressed: its key minted, `after` set where this session acted on the event
   * before, the record written durably, and only then sent. Answers the key it rides under.
   */
  async press(act: CalendarAct): Promise<{ readonly key: string }> {
    return this.enqueue(act);
  }

  holdDelete(act: Extract<CalendarEventAct, { kind: "calendar_event_delete" }>, delay: number) {
    return this.hold(act, delay);
  }

  async hold(act: Extract<CalendarEventAct, { kind: "calendar_event_delete" }> | CalendarProposalAct, delay: number) {
    const record = await this.enqueue(act, delay);
    const deadline = record.notBefore ?? record.at;
    return {
      key: record.key,
      deadline,
      remainingMs: () => Math.max(0, deadline - this.opts.now()),
      undo: () => this.undoHeld(record.key),
    };
  }

  pendingProposals() {
    return this.owed().flatMap(({ key, act }) => isProposal(act) ? [{ key, act }] : []);
  }

  recoveredProposals() {
    return this.owed().flatMap(({ key, act, needsReview, reviewRefused }) =>
      act.kind === "calendar_event_propose" && needsReview !== undefined
        ? [{ key, act, needsReview, reviewRefused }]
        : []);
  }

  async reviewProposal(key: string, send: boolean): Promise<boolean> {
    if (!this.mayRun() || !this.transport.recoverProposal) return false;
    const changed = await this.store.decideCalendarRow(key, (row) =>
      this.mayRun() && isRecord(row) && row.needsReview === true && row.act.kind === "calendar_event_propose"
        ? (send ? { ...row, needsReview: false, reviewRefused: undefined } : null) : undefined);
    if (changed) {
      this.opts.onChange?.();
      this.followDisk();
    }
    return changed;
  }

  activate(): () => void {
    this.running = true;
    this.opts.online?.addEventListener("online", this.reconnected);
    const unlisten = this.store.outboxNotices?.()?.listen((notice) => {
      if (notice.t === "calendar-changed") this.followDisk();
    });
    this.resume();
    return () => {
      this.running = false;
      unlisten?.();
      this.opts.online?.removeEventListener("online", this.reconnected);
      this.suspend();
    };
  }

  resume = (): void => {
    this.retries.clear();
    this.retryAt = 0;
    this.retryDelay = 0;
    this.followDisk();
  };

  /**
   * The network is back. A change that waited for it goes now, once: the reconnects that follow within
   * {@link RECONNECT_QUIET_MS} leave it to its own wait, which doubles as before. A change its server asked to
   * wait keeps its time whatever the network says. Each send rides its press's key, so one our server already
   * took is answered from its record, never recorded twice.
   */
  private reconnected = (): void => {
    const now = this.opts.now();
    for (const [key, wait] of this.retries) {
      if (!wait.offline || wait.at <= now) continue;
      if (wait.lifted !== undefined && now - wait.lifted < RECONNECT_QUIET_MS) continue;
      this.retries.set(key, { ...wait, at: now, lifted: now });
    }
    // The hold on every change was the network's absence, not a server's word: it ends with it. A change that
    // goes out for the first time because of that has had its reconnect, as one whose own wait was cut short.
    if (this.offline && this.retryAt > now) {
      this.retryAt = 0;
      this.released = now;
    }
    this.followDisk();
  };

  private followDisk(): void {
    if (!this.mayRun()) return;
    if (this.sending !== null) this.followAgain = true;
    void this.flush();
  }

  suspend(): void {
    this.generation++;
    this.followAgain = false;
    this.clearWake();
    this.attempt?.abort();
  }

  private mayRun(): boolean {
    return this.running && (this.opts.mayRun?.() ?? true);
  }

  private async enqueue(act: CalendarAct | CalendarProposalAct, delay?: number) {
    if (!this.mayRun()) throw new MutationRejectedError("calendar session unavailable", { retryable: true });
    const key = this.opts.uuid();
    const at = this.opts.now();
    const heldDelete = delay !== undefined && act.kind === "calendar_event_delete" &&
      !act.localOnly && act.scope.kind === "record" && !act.audience?.guests.length;
    // A sync can arrive between presses without the calendar being open.
    const target = eventOf(act);
    const current = target === null ? null : this.store.get<CalendarEventRecord>("calendar_event", target);
    if (current) this.forgetRefusals(current);
    // Undo can remove a held deletion, so it never becomes the predecessor of a later act.
    const stamped = isProposal(act) || act.kind === "calendar_write_retry" || act.kind === "calendar_write_dismiss" ||
      (delay !== undefined && !heldDelete) ? act : this.keys.stamp(act, key, {
        remember: delay === undefined,
        localPredecessor: () => this.owed().reverse().find((row) => row.notBefore === undefined &&
          eventOf(row.act) === act.eventId)?.key,
      });
    const eventId = eventOf(stamped);
    const record: CalendarOutboxRecord = {
      key, act: stamped, at, n: this.n++,
      ...(delay === undefined ? { v: CALENDAR_OUTBOX_VERSION } :
        { v: DEFERRED_ACT_VERSION, notBefore: at + delay }),
    };
    const showNow = delay === undefined && (stamped.kind === "calendar_event_create" ||
      stamped.kind === "calendar_event_update" || stamped.kind === "calendar_event_answer");
    if (showNow) {
      this.inserting.set(key, record);
      this.opts.onChange?.();
    }
    try {
      await this.store.commitLocal([{ type: CALENDAR_OUTBOX_TYPE, id: key, entity: record }], []);
      if (eventId !== null) this.refused.delete(eventId);
    } catch (err) {
      if (eventId !== null) this.keys.forget(eventId, key);
      throw new CalendarNotStoredError(err);
    } finally {
      this.inserting.delete(key);
      this.opts.onChange?.();
    }
    this.followDisk();
    return record;
  }

  private async undoHeld(key: string): Promise<boolean> {
    if (!this.mayRun()) return false;
    const cancelled = await this.store.decideCalendarRow(key, (row) =>
      this.mayRun() && isRecord(row) && row.v === DEFERRED_ACT_VERSION &&
        row.claimedUntil === undefined && this.opts.now() < row.notBefore ? null : undefined);
    this.opts.onChange?.();
    if (cancelled) this.followDisk();
    return cancelled;
  }

  /** Send ready changes in press order. Join a flush already under way. */
  flush(): Promise<void> {
    if (this.sending !== null) return this.sending;
    this.sending = this.sendAll().catch(() => this.retry()).finally(() => {
      this.sending = null;
      if (this.followAgain) {
        this.followAgain = false;
        void this.flush();
      }
    });
    return this.sending;
  }

  private select(entries: readonly { id: string; entity: unknown }[], now: number) {
    const ordered: PressOrder[] = [];
    let globalUntil = this.retryAt;
    for (const { id, entity } of entries) {
      if (entity == null) continue;
      const press = entity as PressOrder;
      if (press.key !== id || !Number.isFinite(press.at) || !Number.isFinite(press.n)) return {};
      ordered.push(press);
      if (isRecord(entity) && this.settlements.get(id)?.claim !== entity.claimedUntil) {
        globalUntil = Math.max(globalUntil, entity.claimedUntil ?? 0);
      }
    }
    // A newer app may have queued a change whose dependencies we cannot know.
    const rows: CalendarOutboxRecord[] = [];
    for (const row of ordered.sort(inPressOrder)) {
      if (!isRecord(row) || !knownActs.has(row.act.kind)) break;
      if (row.needsReview !== true) rows.push(row);
    }
    return nextReady(rows, now,
      calendarChains(rows, (id) => this.store.get<CalendarEventRecord>("calendar_event", id)),
      { globalUntil, until: (row) => Math.max(row.notBefore ?? 0, this.retries.get(row.key)?.at ?? 0) });
  }

  private async sendAll(): Promise<void> {
    this.clearWake();
    const generation = this.generation;
    const active = () => generation === this.generation && this.mayRun();
    const shared = this.store.sharedDiskName?.() != null || this.store.calendarClaims;
    const refresh = async () => {
      if (await this.store.refreshCalendarOutbox?.(this.opts.now()) && active()) this.opts.onChange?.();
    };
    if (!active()) return;
    if (shared) await refresh();
    while (active()) {
      const now = this.opts.now();
      const entries = this.store.entries(CALENDAR_OUTBOX_TYPE);
      if (this.retries.size) {
        const owed = new Set(entries.map(({ id }) => id));
        for (const key of this.retries.keys()) if (!owed.has(key)) this.retries.delete(key);
      }
      const { ready: next, wakeAt } = this.select(entries, now);
      if (!next) {
        if (wakeAt !== undefined) this.wakeAfter(wakeAt - now);
        return;
      }
      const settled = this.settlements.get(next.key);
      if (settled !== undefined) {
        // A failed local commit does not put an answered write back on the wire.
        await this.finish(next, settled.claim, settled.receipt);
        continue;
      }
      let record = next;
      let claim: number | undefined;
      if (shared || next.v === DEFERRED_ACT_VERSION) {
        const changed = await this.store.decideCalendarRow(next.key, {
          claim: (rows) => {
            if (!active()) return;
            const at = this.opts.now();
            const { ready } = this.select(rows, at);
            if (ready?.key !== next.key) return;
            claim = at + CLAIM_MS;
            record = { ...ready, claimedUntil: claim };
            return record;
          },
        });
        if (!changed) {
          if (active() && shared) await refresh();
          continue;
        }
        if (!active()) {
          await this.settle(record, claim);
          return;
        }
      }
      this.sendingKey = record.key;
      const outcome = await this.sendOne(record, claim).finally(() => {
        this.sendingKey = undefined;
      });
      if (outcome !== true) {
        if (active()) this.retry(record.key, outcome === "offline" ? "global" : outcome, outcome === "offline");
        continue;
      }
      this.retries.delete(record.key);
      this.retryDelay = 0;
      this.retryAt = 0;
    }
  }

  private retry(key?: string, scope: "global" | "chain" = "global", offline = false): void {
    if (!this.mayRun()) return;
    const prior = key === undefined ? this.retryDelay : this.retries.get(key)?.delay ?? 0;
    const delay = Math.min(RETRY_CAP_MS, prior ? prior * 2 : RETRY_BASE_MS);
    const at = this.opts.now() + delay;
    const known = key === undefined ? undefined : this.retries.get(key);
    const lifted = known === undefined && offline ? this.released : known?.lifted;
    if (key !== undefined) this.retries.set(key, { delay, at, offline, ...(lifted !== undefined && { lifted }) });
    if (scope === "global") {
      this.retryAt = at;
      this.offline = offline;
    }
    this.opts.onChange?.();
    // A storage failure exits the drain. Transport failures return to selection for the next wake.
    if (key === undefined) {
      this.retryDelay = delay;
      this.wakeAfter(delay);
    }
  }

  private wakeAfter(delay: number): void {
    this.wake = setTimeout(() => void this.flush(), delay);
  }

  private clearWake(): void {
    if (this.wake !== null) clearTimeout(this.wake);
    this.wake = null;
  }

  /**
   * Only the current claim can remove an owed write and leave its receipt. A retry only releases
   * the lease and keeps the claim mark, so moving the clock back cannot reopen Undo.
   */
  private async settle(r: CalendarOutboxRecord, claim: number | undefined, receipt?: CalendarSettlement): Promise<void> {
    if (claim === undefined) {
      if (receipt !== undefined) {
        await this.store.commitLocal([{ type: CALENDAR_SETTLEMENT_TYPE, id: r.key, entity: receipt }],
          [{ type: CALENDAR_OUTBOX_TYPE, id: r.key }]);
      }
      return;
    }
    await this.store.decideCalendarRow(r.key, (row) =>
      isRecord(row) && row.claimedUntil === claim
        ? (receipt === undefined ? { ...row, claimedUntil: 0 } : null) : undefined, receipt);
  }

  /** `unseenAt`: said for an answer that did not bring the write's mark, with the number of the answer's own change (0: none). */
  private remember(r: CalendarOutboxRecord, claim: number | undefined, result: CalendarResult, unseenAt?: number): CalendarSettlement {
    const act = r.act;
    const reference = "recordId" in act
      ? { type: "event" as const, id: act.recordId }
      : "eventId" in act
        ? { type: "event" as const, id: act.eventId }
      : { type: "write" as const, id: act.writeId };
    const now = this.opts.now();
    // A new event our server refused without recording a write: this device holds it alone, and keeps its words.
    // One out of an invitation has them in its letter, which offers to save it again.
    const kept = act.kind === "calendar_event_create" && !act.invitationMessageId &&
      result.kind === "refused" && !result.write ? act : undefined;
    const receipt = {
      expiresAt: now + (kept ? KEPT_CREATE_MS
        : this.opts.keepRefusals && result.kind === "refused" && !result.write &&
          eventOf(act) !== null ? REFUSAL_MS : RECEIPT_MS), reference, result,
      ...(kept && { made: kept }),
      // The answer's own copy is laid at its change's number just after this: only a later copy is the read-back.
      ...(unseenAt !== undefined && { waitUntil: now + RECEIPT_WAIT_MS, seenSeq: Math.max(unseenAt, this.copySeqs()(reference)) }),
    };
    this.settlements.set(r.key, { claim, receipt });
    return receipt;
  }

  private async finish(r: CalendarOutboxRecord, claim: number | undefined, receipt: CalendarSettlement): Promise<true> {
    await this.settle(r, claim, receipt);
    this.settlements.delete(r.key);
    if (this.opts.keepRefusals && receipt.result.kind === "refused" && !receipt.result.write) {
      const excess = this.keptRefusals().slice(0, -64);
      if (excess.length) await this.store.commitLocal([], excess.map(({ key }) => ({ type: CALENDAR_SETTLEMENT_TYPE, id: key })));
    }
    this.opts.onChange?.();
    return true;
  }

  private mailProposal(act: CalendarProposalAct, key: string, signal: AbortSignal) {
    if (!this.transport.mailProposal) throw new MutationRejectedError("Calendar proposals are unavailable.");
    return this.transport.mailProposal(act, key, signal);
  }

  /** Leave the original act owed on a transient failure and say which changes must wait. */
  private async sendOne(r: CalendarOutboxRecord, claim: number | undefined): Promise<true | "global" | "chain" | "offline"> {
    const ctrl = new AbortController();
    this.attempt = ctrl;
    const deadline = setTimeout(() => ctrl.abort(), ATTEMPT_MS);
    let answered: { readonly answer: CalendarWriteAnswer; readonly seq: number | null };
    try {
      answered = r.needsReview === false && r.act.kind === "calendar_event_propose" && this.transport.recoverProposal
        ? await this.transport.recoverProposal(r.act, r.key, ctrl.signal)
        : isProposal(r.act) ? await this.mailProposal(r.act, r.key, ctrl.signal)
        : r.act.kind === "calendar_write_retry" ? await this.transport.retryCalendarWrite(r.act.writeId, r.key, ctrl.signal, r.act.resendReply)
        : r.act.kind === "calendar_write_dismiss" ? await this.transport.dismissCalendarWrite(r.act.writeId, r.key, ctrl.signal)
          : await this.transport.writeCalendar(r.act, r.key, ctrl.signal);
    } catch (err) {
      if (ctrl.signal.aborted || !this.mayRun() || !(err instanceof MutationRejectedError) || calendarWriteMayRetry(err)) {
        await this.settle(r, claim);
        if (ctrl.signal.aborted || !this.mayRun()) return "global";
        return (err instanceof MutationRejectedError && err.code === "network") ||
          (typeof navigator !== "undefined" && navigator.onLine === false)
          ? "offline"
          : retryScope(err);
      }
      if (r.needsReview === false) {
        await this.store.decideCalendarRow(r.key, (row) =>
          isRecord(row) && row.claimedUntil === claim
            ? { ...row, needsReview: true, reviewRefused: true, claimedUntil: 0 } : undefined);
        this.opts.onChange?.();
        return true;
      }
      const word = refusalWordOf(err.code);
      const eventId = eventOf(r.act);
      if (eventId !== null) {
        this.refused.set(eventId, { word, key: r.key, at: new Date(r.at).toISOString(), ...(r.act.kind === "calendar_event_answer" && { answer: r.act }) });
        this.keys.forget(eventId, r.key);
      }
      return this.finish(r, claim, this.remember(r, claim, { kind: "refused", word, ...(r.act.kind === "calendar_event_answer" && { answer: r.act }) }));
    } finally {
      clearTimeout(deadline);
      this.attempt = null;
    }
    if (ctrl.signal.aborted || !this.mayRun()) {
      await this.settle(r, claim);
      return "global";
    }
    const write = answered.answer.write;
    const eventId = eventOf(r.act);
    if (write?.state === "refused" && eventId !== null) this.keys.forget(eventId, r.key);
    const seq = answered.seq;
    // A write still owed whose mark this answer does not bring: the receipt stands in for it until the read-back.
    const unseen = write?.state === "pending" &&
      !(seq !== null && answered.answer.events.some((e) => e.writes.some((m) => m.id === write.id)));
    const receipt = this.remember(r, claim, write?.state === "refused"
      ? { kind: "refused", word: writeFaultOf(write.reason), write, ...(r.act.kind === "calendar_event_answer" && { answer: r.act }) }
      : { kind: "taken", ...(write && {write}) }, unseen ? seq ?? 0 : undefined);
    // Lay the answered events into the mirror before retiring the local overlay.
    if (seq !== null && answered.answer.events.length > 0) {
      await this.store.applyChanges(answered.answer.events.map((e): SyncChange => ({
        type: "calendar_event", op: "update", id: e.id, entity: e, seq, updatedAt: e.updatedAt,
      })));
    }
    return this.finish(r, claim, receipt);
  }
}
