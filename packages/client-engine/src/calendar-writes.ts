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
  CalendarAct, CalendarEventAct, CalendarEventRecord, CalendarProposalAct, CalendarSettingsWire, CalendarWriteAnswer,
} from "@ohmail/wire";
import { keepsWrite } from "./adapters/refusal-shape.js";
import { CalendarActKeys, eventsWithWrites, type CalendarDeviceRefusal, type DeviceAct, type EventWithWrites } from "./calendar-acts.js";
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
const RECEIPT_MS = 5 * 60_000;
const RETRY_BASE_MS = 1000;
const RETRY_CAP_MS = 30_000;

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
  private readonly retries = new Map<string, { delay: number; at: number }>();
  private retryDelay = 0;
  private retryAt = 0;

  constructor(
    private readonly store: MirrorStore,
    private readonly transport: CalendarWriteTransport,
    private readonly opts: {
      readonly uuid: () => string;
      readonly now: () => number;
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
    return [...rows.values()].sort(inPressOrder).flatMap((r) =>
      r.act.kind === "calendar_write_retry" || r.act.kind === "calendar_write_dismiss" || isProposal(r.act)
        ? [] : [{ key: r.key, act: r.act }]);
  }

  private forgetRefusals(record: CalendarEventRecord): void {
    for (const mark of record.writes) {
      if (mark.state === "refused") this.keys.forget(mark.act?.eventId ?? record.id, mark.key);
    }
  }

  /** Every event the mirror holds, with what waits for it and where. */
  events(): EventWithWrites[] {
    const records = this.store.entries<CalendarEventRecord | null>("calendar_event").map((e) => e.entity).filter((e): e is CalendarEventRecord => e !== null);
    for (const record of records) this.forgetRefusals(record);
    return eventsWithWrites(records, this.deviceActs(), this.refused);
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
    this.opts.online?.addEventListener("online", this.resume);
    const unlisten = this.store.outboxNotices?.()?.listen((notice) => {
      if (notice.t === "calendar-changed") this.followDisk();
    });
    this.resume();
    return () => {
      this.running = false;
      unlisten?.();
      this.opts.online?.removeEventListener("online", this.resume);
      this.suspend();
    };
  }

  resume = (): void => {
    this.retries.clear();
    this.retryAt = 0;
    this.retryDelay = 0;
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
      throw err;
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
      const outcome = await this.sendOne(record, claim);
      if (outcome !== true) {
        if (active()) this.retry(record.key, outcome);
        continue;
      }
      this.retries.delete(record.key);
      this.retryDelay = 0;
      this.retryAt = 0;
    }
  }

  private retry(key?: string, scope: "global" | "chain" = "global"): void {
    if (!this.mayRun()) return;
    const prior = key === undefined ? this.retryDelay : this.retries.get(key)?.delay ?? 0;
    const delay = Math.min(RETRY_CAP_MS, prior ? prior * 2 : RETRY_BASE_MS);
    const at = this.opts.now() + delay;
    if (key !== undefined) this.retries.set(key, { delay, at });
    if (scope === "global") this.retryAt = at;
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

  private remember(r: CalendarOutboxRecord, claim: number | undefined, result: CalendarResult): CalendarSettlement {
    const act = r.act;
    const reference = "recordId" in act
      ? { type: "event" as const, id: act.recordId }
      : "eventId" in act
        ? { type: "event" as const, id: act.eventId }
      : { type: "write" as const, id: act.writeId };
    const receipt = { expiresAt: this.opts.now() + RECEIPT_MS, reference, result };
    this.settlements.set(r.key, { claim, receipt });
    return receipt;
  }

  private async finish(r: CalendarOutboxRecord, claim: number | undefined, receipt: CalendarSettlement): Promise<true> {
    await this.settle(r, claim, receipt);
    this.settlements.delete(r.key);
    this.opts.onChange?.();
    return true;
  }

  private mailProposal(act: CalendarProposalAct, key: string, signal: AbortSignal) {
    if (!this.transport.mailProposal) throw new MutationRejectedError("Calendar proposals are unavailable.");
    return this.transport.mailProposal(act, key, signal);
  }

  /** Leave the original act owed on a transient failure and say which changes must wait. */
  private async sendOne(r: CalendarOutboxRecord, claim: number | undefined): Promise<true | "global" | "chain"> {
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
        return ctrl.signal.aborted || !this.mayRun() ? "global" : retryScope(err);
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
        this.refused.set(eventId, { word, ...(r.act.kind === "calendar_event_answer" && { answer: r.act }) });
        this.keys.forget(eventId, r.key);
      }
      return this.finish(r, claim, this.remember(r, claim, { kind: "refused", word }));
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
    const receipt = this.remember(r, claim, write?.state === "refused"
      ? { kind: "refused", word: writeFaultOf(write.reason) } : { kind: "taken" });
    // Lay the answered events into the mirror before retiring the local overlay.
    const seq = answered.seq;
    if (seq !== null && answered.answer.events.length > 0) {
      await this.store.applyChanges(answered.answer.events.map((e): SyncChange => ({
        type: "calendar_event", op: "update", id: e.id, entity: e, seq, updatedAt: e.updatedAt,
      })));
    }
    return this.finish(r, claim, receipt);
  }
}
