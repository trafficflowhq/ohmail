/** @vitest-environment jsdom */
/** The lock holder for a past window must not post when sleep or a rolled-back clock erases the wait. */
import { afterEach, expect, it, vi } from "vitest";
import { noticeChoicesOf } from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";
type PostFn = (notice: unknown, guard: () => boolean) => boolean | void;
type LockFn = (key: string, run: () => Promise<void>) => Promise<void>;
type Emitter = ConstructorParameters<typeof CalendarSummary>[0];
type Reads = ConstructorParameters<typeof CalendarSummary>[1];
const SCOPE = "summary-elapsed-account";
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
function capturingLock() {
  const seen: { run?: () => Promise<void> } = {};
  const lock: LockFn = (_key, run) => {
    seen.run = run;
    return Promise.resolve();
  };
  return { lock, seen };
}
function summaryWith(post: PostFn, lock: LockFn): CalendarSummary {
  const emitter = { carries: ["cal_summary"], lockSummary: lock } as unknown as Emitter;
  const reads = {
    choices: () => noticeChoicesOf({}, { cal_summary: true }, { ohcalPhone: false }),
    permission: () => "granted",
    calendar: calendarStub(),
  } as unknown as Reads;
  return new CalendarSummary(emitter, reads);
}
afterEach(() => {
  localStorage.removeItem(RECEIPT);
});
it("a wall clock rolled back across the window stops the expired holder from posting", async () => {
  let wall = DUE + 119_000;
  let clock = 0;
  const wallSpy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  const clockSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    const { lock, seen } = capturingLock();
    const post = vi.fn(() => true);
    const summary = summaryWith(post, lock);
    summary.settle(SCOPE, DUE + 119_000, () => true, post);
    expect(seen.run).toBeDefined();
    wall -= 60_000;
    clock = 2000;
    await seen.run?.();
    expect(post).not.toHaveBeenCalled();
    expect(localStorage.getItem(RECEIPT)).toBeNull();
    expect(summary.nextAtMs).toBe(TOMORROW);
  } finally {
    wallSpy.mockRestore();
    clockSpy.mockRestore();
  }
});

it("a clock move inside the window still posts the agenda", async () => {
  let wall = DUE + 119_000;
  let clock = 0;
  const wallSpy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  const clockSpy = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    const { lock, seen } = capturingLock();
    const post = vi.fn(() => true);
    const summary = summaryWith(post, lock);
    summary.settle(SCOPE, DUE + 119_000, () => true, post);
    expect(seen.run).toBeDefined();
    wall -= 60_000;
    clock = 500;
    await seen.run?.();
    expect(post).toHaveBeenCalledTimes(1);
    const written = JSON.parse(localStorage.getItem(RECEIPT) ?? "{}") as { summaryDay?: string };
    expect(written.summaryDay).toBe("2026-12-27");
  } finally {
    wallSpy.mockRestore();
    clockSpy.mockRestore();
  }
});
