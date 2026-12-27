/** @vitest-environment jsdom */
/** A morning agenda whose browser lock could not be taken is tried again on the next check. */
import { afterEach, expect, it, vi } from "vitest";
import {
  noticeChoicesOf,
  type CalendarSummaryDetails,
  type Notice,
  type NoticeTaken,
} from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";

type PostFn = (notice: Notice, guard: () => boolean, details: CalendarSummaryDetails) => NoticeTaken | void;
type LockFn = (key: string, run: () => Promise<void>) => Promise<void>;

const SCOPE = "agenda-lockout-account";
const RECEIPT = `ohmail.notices.calendar.${SCOPE}`;
const DUE = Date.UTC(2026, 11, 27, 8);
const TOMORROW = DUE + 86_400_000;

function calendarStub() {
  return {
    liveScope: () => SCOPE,
    summary: (_scope: string, readAt: number) => ({
      zone: "UTC",
      summary: {
        atMs: readAt < DUE ? DUE : TOMORROW,
        events: 1,
        first: null,
        toAnswer: 0,
        agenda: [
          {
            allDay: false,
            startMs: DUE + 3600_000,
            label: { as: "title" as const, text: "Fixture meeting" },
          },
        ],
      },
    }),
  };
}

function summaryWith(post: PostFn, lock: LockFn): CalendarSummary {
  const emitter = {
    carries: ["cal_summary"],
    post,
    takeBack: () => {},
    lockSummary: lock,
  } as unknown as ConstructorParameters<typeof CalendarSummary>[0];
  const reads = {
    choices: () => noticeChoicesOf({}, { cal_summary: true }, { ohcalPhone: false }),
    permission: () => "granted",
    calendar: calendarStub(),
  } as unknown as ConstructorParameters<typeof CalendarSummary>[1];
  return new CalendarSummary(emitter, reads);
}

function settle(summary: CalendarSummary, post: PostFn, nowMs: number): void {
  summary.settle(SCOPE, nowMs, () => true, post);
}

afterEach(() => {
  localStorage.removeItem(RECEIPT);
});

it("a rejected lock leaves the day free for the next settle", async () => {
  let attempts = 0;
  const lock: LockFn = async (_key, run) => {
    attempts += 1;
    if (attempts === 1) throw new Error("the browser holds the lock elsewhere");
    await run();
  };
  const post = vi.fn(() => true);
  const summary = summaryWith(post, lock);
  settle(summary, post, DUE);
  await vi.waitFor(() => {
    settle(summary, post, DUE + 1000);
    expect(attempts).toBe(2);
  });
  await vi.waitFor(() => expect(localStorage.getItem(RECEIPT)).not.toBeNull());
  const written = JSON.parse(localStorage.getItem(RECEIPT) ?? "{}") as { summaryDay?: string };
  expect(written.summaryDay).toBe("2026-12-27");
  expect(post).toHaveBeenCalledTimes(1);
  expect(summary.nextAtMs).toBe(TOMORROW);
});

it("a post that began keeps its claim even when the lock throws after", async () => {
  let finished = false;
  const lock: LockFn = async (_key, run) => {
    await run();
    finished = true;
    throw new Error("the lock broke after the post");
  };
  let attempts = 0;
  const counting = (key: string, run: () => Promise<void>) => {
    attempts += 1;
    return lock(key, run);
  };
  const post = vi.fn(() => undefined);
  const summary = summaryWith(post, counting);
  settle(summary, post, DUE);
  await vi.waitFor(() => expect(finished).toBe(true));
  settle(summary, post, DUE + 1000);
  expect(attempts).toBe(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(RECEIPT)).toBeNull();
});
