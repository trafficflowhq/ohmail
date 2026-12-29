import {
  mayDrawKind,
  SUMMARY_AT_START,
  summaryNotice,
  type CalendarSummaryDetails,
  type Notice,
  type NoticeTaken,
} from "@ohmail/client-engine";
import { dayKeyAt } from "../calendar/spans/format.js";
import { wakeDelay } from "../session/wake-delay.js";
import { postCalendarSummaryOnce } from "./browser-channels.js";
import type { HostNoticeEmitter, NoticeReads } from "./notice-reads.js";

/** How long after its summary time a morning post may still land. */
const AGENDA_WINDOW_MS = 120_000;

export class CalendarSummary {
  nextAtMs: number | null = null;
  /** The day a post was claimed for; cleared again when the post says plainly no. */
  private claim: { day: string } | null = null;

  constructor(
    private readonly emitter: HostNoticeEmitter,
    private readonly reads: NoticeReads,
  ) {}

  reset(): void {
    this.nextAtMs = null;
    this.claim = null;
  }

  settle(
    scope: string,
    nowMs: number,
    remains: () => boolean,
    post: (notice: Notice, guard: () => boolean, details: CalendarSummaryDetails) => NoticeTaken | void,
  ): void {
    this.nextAtMs = null;
    const calendar = this.reads.calendar;
    const choices = this.reads.choices();
    if (
      calendar === "none" ||
      !calendar.summary ||
      calendar.liveScope() !== scope ||
      !mayDrawKind("cal_summary", choices, this.reads.permission(), this.emitter.carries)
    )
      return;
    const time = choices.summaryAt ?? SUMMARY_AT_START;
    const reference = nowMs - AGENDA_WINDOW_MS;
    try {
      const due = calendar.summary(scope, reference, time);
      if (due === null) return;
      const { summary, zone } = due;
      if (summary.atMs > nowMs) {
        this.nextAtMs = summary.atMs;
        return;
      }
      this.nextAtMs = calendar.summary(scope, nowMs, time)?.summary.atMs ?? null;
      if (!summary.agenda) return;
      const day = dayKeyAt(summary.atMs, zone);
      if (this.claim?.day === day) return;
      const claim = { day };
      this.claim = claim;
      const here = () => {
        const held = this.reads.calendar;
        return this.claim === claim && remains() && held !== "none" && held.liveScope() === scope;
      };
      const current = () => {
        const held = this.reads.calendar;
        const next = this.reads.choices();
        return (
          here() &&
          held !== "none" &&
          (next.summaryAt ?? SUMMARY_AT_START) === time &&
          mayDrawKind("cal_summary", next, this.reads.permission(), this.emitter.carries) &&
          JSON.stringify(held.summary?.(scope, reference, time)) === JSON.stringify(due)
        );
      };
      // A tab past the window owes no agenda: sleep or a rolled-back clock must end the wait.
      const expired = wakeDelay(summary.atMs + AGENDA_WINDOW_MS - nowMs);
      const within = () => !expired() && current();
      const notice = summaryNotice(summary);
      const agenda = summary.agenda;
      let begun = false;
      void postCalendarSummaryOnce(
        scope,
        day,
        here,
        async () => {
          begun = true;
          const taken = within() ? post(notice, within, { agenda, zone }) : false;
          const result = await taken;
          if (result === false && this.claim === claim) this.claim = null;
          return result === true;
        },
        this.emitter.lockSummary,
      ).catch(() => {
        // The lock never let the post begin: free the day so the next check tries again.
        if (!begun && this.claim === claim) this.claim = null;
      });
    } catch {
      // A closed or unreadable calendar has no agenda to announce.
    }
  }
}
