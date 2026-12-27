import {
  decideNotices,
  mayDrawKind,
  mayPost,
  mayRing,
  NOTICE_KIND_FACTS,
  type CalendarLook,
  type CalendarSample,
  type EntityReader,
  type Notice,
  type NoticeAhead,
  type NoticeKind,
  type NoticeSample,
  type NoticeTaken,
} from "@ohmail/client-engine";
import { INVITATION_RETRY_MS, type HostNoticeEmitter, type NoticeReads } from "./notice-reads.js";
import { documentHidden } from "../session/document-hidden.js";

export class InvitationHistory {
  nextAtMs: number | null = null;

  constructor(
    private readonly emitter: HostNoticeEmitter,
    private readonly reads: NoticeReads,
  ) {}

  before(
    scope: string,
    previous: CalendarSample | null,
    current: CalendarSample | null,
    nowMs: number,
    endOf?: CalendarLook["invitationEndMs"],
  ): CalendarSample | null {
    this.nextAtMs = null;
    const receipts = this.emitter.invitationReceipts;
    if (!receipts || current === null) return previous;
    const handled = receipts.handled(scope, current.invitations, nowMs, endOf);
    if (mayDrawKind("cal_invitation", this.reads.choices(), this.reads.permission(), this.emitter.carries)) {
      for (const id of current.invitations) {
        if (handled.has(id)) continue;
        const at = receipts.retryAt(scope, id) ?? nowMs + INVITATION_RETRY_MS;
        this.nextAtMs = Math.min(this.nextAtMs ?? Infinity, at);
      }
    }
    // Other calendar changes still seed from scratch after a catch-up.
    return { ...(previous ?? current), invitations: handled };
  }

  post(
    scope: string,
    notice: Notice,
    nowMs: number,
    endOf: CalendarLook["invitationEndMs"],
    send: () => NoticeTaken | void,
  ): NoticeTaken | void {
    const receipts = this.emitter.invitationReceipts;
    return receipts && notice.kind === "cal_invitation"
      ? receipts.post(scope, notice.eventId, nowMs, endOf?.(notice.eventId), send)
      : send();
  }
}

function sameNoticeLabel(left: NoticeAhead["label"], right: NoticeAhead["label"]): boolean {
  return left.as === right.as && (left.as !== "title" || (right.as === "title" && left.text === right.text));
}

/** The worker registration is ready. May it still submit the notice the caller originally prepared? */
export function mayDeliver({
  notice,
  scope,
  before,
  alert,
  reads,
  carries,
  calendarCurrent,
}: {
  notice: Notice;
  scope: string;
  before: NoticeSample | null;
  alert: NoticeAhead | undefined;
  reads: NoticeReads;
  carries: readonly NoticeKind[];
  calendarCurrent: boolean;
}): boolean {
  const choices = reads.choices();
  const permission = reads.permission();
  if (!mayPost(notice, choices, permission, carries)) return false;
  if (NOTICE_KIND_FACTS[notice.kind].product !== "calendar") return true;
  const calendar = reads.calendar;
  if (!calendarCurrent || calendar === "none" || calendar.liveScope() !== scope) return false;
  const now = Date.now();
  if (alert !== undefined) {
    const held = calendar.ahead(scope, now);
    const standing = held?.alerts.find((item) => item.id === alert.id);
    return (
      standing !== undefined &&
      mayRing(alert, { held, live: scope, nowMs: now }) &&
      sameNoticeLabel(standing.label, alert.label) &&
      (alert.label.as !== "title" || choices.showTitles)
    );
  }
  if (before === null) return false;
  const fresh = calendar.changes(null, now);
  if (fresh === null) return false;
  // Both closed notices come from the same makers. A changed label, clock, count
  // or eligibility means the earlier notice is no longer the one the gate permits.
  const current = decideNotices(
    before,
    { ...before, calendar: fresh.sample },
    choices,
    permission,
    [notice.kind],
    fresh.look,
  );
  return current.some((candidate) => JSON.stringify(candidate) === JSON.stringify(notice));
}

/** Wake for the next alert, daily summary or pending invitation. */
export function scheduleNoticeWake(
  caller: { nextAtMs(): number | null; wake(scope: string, reader: EntityReader): void },
  scope: string,
  reader: EntityReader,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dueAtMs: number | null = null;
  // A wake that stops the schedule from inside its own callback must not arm a new timer.
  let stopped = false;
  const fire = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    dueAtMs = null;
    caller.wake(scope, reader);
    arm();
  };
  const schedule = (at: number): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    dueAtMs = at;
    timer = setTimeout(fire, Math.min(Math.max(at - Date.now(), 0), 2_147_483_647));
  };
  const arm = (): void => {
    if (stopped) return;
    const at = caller.nextAtMs();
    if (at === null) return;
    schedule(at);
  };
  // A frozen page: the timer does not run while it is suspended, but the deadline still passed.
  // Coming back early still rings at the same absolute minute: reschedule for that deadline.
  const thaw = (): void => {
    if (stopped || timer === null || dueAtMs === null) return;
    if (Date.now() < dueAtMs) {
      schedule(dueAtMs);
      return;
    }
    fire();
  };
  // A return from suspension wakes the due deadline only while the window is actually visible.
  const onVisible = (): void => {
    if (!documentHidden()) thaw();
  };
  globalThis.addEventListener?.("pageshow", thaw);
  globalThis.addEventListener?.("focus", thaw);
  globalThis.addEventListener?.("visibilitychange", onVisible);
  arm();
  return () => {
    stopped = true;
    globalThis.removeEventListener?.("pageshow", thaw);
    globalThis.removeEventListener?.("focus", thaw);
    globalThis.removeEventListener?.("visibilitychange", onVisible);
    if (timer !== null) clearTimeout(timer);
  };
}
