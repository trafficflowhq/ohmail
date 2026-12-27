/** @vitest-environment jsdom */
/** A refused morning summary must be tried again at the next mail check. */
import { afterEach, expect, it, vi } from "vitest";
import {
  noticeChoicesOf,
  type CalendarSummaryDetails,
  type Notice,
  type NoticeTaken,
} from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";

type PostFn = (notice: Notice, guard: () => boolean, details: CalendarSummaryDetails) => NoticeTaken | void;

const SCOPE = "agenda-late-account";
const RECEIPT = `ohmail.notices.calendar.${SCOPE}`;
const DUE = 200_000;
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

function summaryWith(post: PostFn): CalendarSummary {
  const emitter = {
    carries: ["cal_summary"],
    post,
    takeBack: () => {},
  } as unknown as ConstructorParameters<typeof CalendarSummary>[0];
  const reads = {
    choices: () => noticeChoicesOf({}, { cal_summary: true }, { ohcalPhone: false }),
    permission: () => "granted",
    calendar: calendarStub(),
  } as unknown as ConstructorParameters<typeof CalendarSummary>[1];
  return new CalendarSummary(emitter, reads);
}

afterEach(() => {
  localStorage.removeItem(RECEIPT);
});

it("refused first, then taken: the next settle tries again", async () => {
  let calls = 0;
  const post = vi.fn(() => {
    calls += 1;
    return Promise.resolve(calls === 2);
  });
  const summary = summaryWith(post);
  summary.settle(SCOPE, DUE, () => true, post);
  await vi.waitFor(() => {
    summary.settle(SCOPE, DUE + 1000, () => true, post);
    expect(post).toHaveBeenCalledTimes(2);
  });
  await vi.waitFor(() => expect(localStorage.getItem(RECEIPT)).not.toBeNull());
  expect(summary.nextAtMs).toBe(TOMORROW);
});

it("a pending post keeps its claim across later settles", async () => {
  let calls = 0;
  let release: (taken: boolean) => void = () => {};
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const post = vi.fn(() => {
    calls += 1;
    return calls === 1 ? Promise.resolve(false) : pending;
  });
  const summary = summaryWith(post);
  summary.settle(SCOPE, DUE, () => true, post);
  await vi.waitFor(() => {
    summary.settle(SCOPE, DUE + 1000, () => true, post);
    expect(post).toHaveBeenCalledTimes(2);
  });
  summary.settle(SCOPE, DUE + 1500, () => true, post);
  release(true);
  await vi.waitFor(() => expect(localStorage.getItem(RECEIPT)).not.toBeNull());
  summary.settle(SCOPE, DUE + 2000, () => true, post);
  expect(post).toHaveBeenCalledTimes(2);
  expect(summary.nextAtMs).toBe(TOMORROW);
});
