/** @vitest-environment jsdom */
/** Waking past the grace window must keep a stale guard from posting the morning agenda at noon. */
import { afterEach, expect, it, vi } from "vitest";
import { noticeChoicesOf } from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";

type PostFn = (notice: unknown, guard: () => boolean) => boolean | void;
type LockFn = (key: string, run: () => Promise<void>) => Promise<void>;
type Emitter = ConstructorParameters<typeof CalendarSummary>[0];
type Reads = ConstructorParameters<typeof CalendarSummary>[1];

const SCOPE = "noonchime-account";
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

it("a tab woken four hours late posts nothing and keeps tomorrow", async () => {
  let wall = DUE;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  try {
    const { lock, seen } = capturingLock();
    const post = vi.fn(() => true);
    const summary = summaryWith(post, lock);
    summary.settle(SCOPE, DUE, () => true, post);
    expect(seen.run).toBeDefined();
    wall += 4 * 3_600_000;
    await seen.run?.();
    expect(post).not.toHaveBeenCalled();
    expect(localStorage.getItem(RECEIPT)).toBeNull();
    expect(summary.nextAtMs).toBe(TOMORROW);
  } finally {
    spy.mockRestore();
  }
});
it("a post inside the grace window still goes, guarded at the last moment", async () => {
  let wall = DUE;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => wall);
  try {
    const { lock, seen } = capturingLock();
    const guards: boolean[] = [];
    const post = vi.fn((_notice: unknown, guard: () => boolean) => {
      guards.push(guard());
      wall += 1000;
      guards.push(guard());
      return true;
    });
    const summary = summaryWith(post, lock);
    summary.settle(SCOPE, DUE + 119_000, () => true, post);
    await seen.run?.();
    expect(guards).toEqual([true, false]);
    expect(post).toHaveBeenCalledTimes(1);
    const written = JSON.parse(localStorage.getItem(RECEIPT) ?? "{}") as { summaryDay?: string };
    expect(written.summaryDay).toBe("2026-12-27");
  } finally {
    localStorage.removeItem(RECEIPT);
    spy.mockRestore();
  }
});
