/** @vitest-environment jsdom */
/** A morning summary queued behind another tab's lock must not post an older day after the claim moved on. */
import { afterEach, expect, it, vi } from "vitest";
import {
  noticeChoicesOf,
  type CalendarSummaryDetails,
  type Notice,
  type NoticeTaken,
} from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";

type PostFn = (notice: Notice, guard: () => boolean, details: CalendarSummaryDetails) => NoticeTaken | void;

const SCOPE = "agenda-local";
const RECEIPT = `ohmail.notices.calendar.${SCOPE}`;
const at = (day: number, hour: number) => Date.UTC(2026, 11, day, hour);
const DUES = [at(26, 8), at(27, 8), at(28, 8)];

function calendarStub() {
  return {
    liveScope: () => SCOPE,
    summary: (_scope: string, readAt: number) => {
      const due = DUES.find((ms) => ms > readAt);
      return due === undefined
        ? null
        : {
            zone: "UTC",
            summary: {
              atMs: due,
              events: 1,
              first: null,
              toAnswer: 0,
              agenda: [
                {
                  allDay: false,
                  startMs: due + 3600_000,
                  label: { as: "event" as const },
                },
              ],
            },
          };
    },
  };
}

function summaryWith(post: PostFn) {
  const runs: (() => Promise<void>)[] = [];
  const emitter = {
    carries: ["cal_summary"],
    post,
    takeBack: () => {},
    lockSummary: (_key: string, run: () => Promise<void>) => {
      runs.push(run);
      return Promise.resolve();
    },
  } as unknown as ConstructorParameters<typeof CalendarSummary>[0];
  const reads = {
    choices: () => noticeChoicesOf({}, { cal_summary: true }, { ohcalPhone: false }),
    permission: () => "granted",
    calendar: calendarStub(),
  } as unknown as ConstructorParameters<typeof CalendarSummary>[1];
  return { summary: new CalendarSummary(emitter, reads), runs };
}

afterEach(() => {
  localStorage.removeItem(RECEIPT);
});

it("a queued earlier morning yields once a later day holds the claim", async () => {
  const post = vi.fn(() => Promise.resolve(true));
  const { summary, runs } = summaryWith(post);
  summary.settle(SCOPE, at(26, 8), () => true, post);
  await vi.waitFor(() => expect(runs).toHaveLength(1));
  summary.settle(SCOPE, at(27, 8), () => true, post);
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  await runs[0]?.();
  expect(post).not.toHaveBeenCalled();
  await runs[1]?.();
  expect(post).toHaveBeenCalledTimes(1);
  const details = post.mock.calls[0]?.[2];
  expect(details?.agenda?.[0]?.startMs).toBe(at(27, 9));
  expect(JSON.parse(localStorage.getItem(RECEIPT) ?? "{}").summaryDay).toBe("2026-12-27");
  expect(summary.nextAtMs).toBe(at(28, 8));
});
