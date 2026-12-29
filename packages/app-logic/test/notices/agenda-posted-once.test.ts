/** @vitest-environment jsdom */
/**
 * The morning agenda rings once. A meeting renamed while the post was on its way changes the agenda, not the day it was
 * posted for: the next look, or a second window, rings no more. Whoever signed out meanwhile leaves nothing behind.
 */
import { afterEach, expect, it, vi } from "vitest";
import { noticeChoicesOf, type NoticeTaken } from "@ohmail/client-engine";
import { CalendarSummary } from "../../src/notices/calendar-summary.js";

const SCOPE = "agenda-once-account";
const RECEIPT = `ohmail.notices.calendar.${SCOPE}`;
const DUE = Date.UTC(2026, 11, 27, 8);

/** One window: the meeting's name and the account can change while its post is on its way. */
function windowOf(during: (world: { title: string; scope: string }) => void, answer: NoticeTaken = true) {
  const world = { title: "Garden meeting", scope: SCOPE };
  const post = vi.fn(async () => {
    during(world);
    return answer;
  });
  const calendar = {
    liveScope: () => world.scope,
    summary: (_scope: string, readAt: number) => ({
      zone: "UTC",
      summary: {
        atMs: readAt < DUE ? DUE : DUE + 86_400_000,
        events: 1,
        first: null,
        toAnswer: 0,
        agenda: [{ allDay: false, startMs: DUE + 3_600_000, label: { as: "title", text: world.title } }],
      },
    }),
  };
  const emitter = { carries: ["cal_summary"], post, takeBack: () => {} };
  const reads = {
    choices: () => noticeChoicesOf({}, { cal_summary: true }, { ohcalPhone: false }),
    permission: () => "granted",
    calendar,
  };
  const summary = new CalendarSummary(
    emitter as unknown as ConstructorParameters<typeof CalendarSummary>[0],
    reads as unknown as ConstructorParameters<typeof CalendarSummary>[1],
  );
  const look = async () => {
    summary.settle(SCOPE, DUE, () => true, post as unknown as Parameters<CalendarSummary["settle"]>[3]);
    await vi.waitFor(() => expect(post.mock.calls.length + 1).toBeGreaterThan(0));
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { look, post };
}
const written = () =>
  (JSON.parse(localStorage.getItem(RECEIPT) ?? "{}") as { summaryDay?: string }).summaryDay;

afterEach(() => localStorage.removeItem(RECEIPT));

it("a meeting renamed while the agenda is posted does not ring it again in a second window", async () => {
  const first = windowOf((world) => (world.title = "Garden walk"));
  await first.look();
  expect(first.post).toHaveBeenCalledTimes(1);
  expect(written()).toBe("2026-12-27");
  const second = windowOf(() => {});
  await second.look();
  expect(second.post).not.toHaveBeenCalled();
});

it("a post that was not taken leaves the day free", async () => {
  await windowOf(() => {}, false).look();
  expect(written()).toBeUndefined();
  const next = windowOf(() => {});
  await next.look();
  expect(next.post).toHaveBeenCalledTimes(1);
  expect(written()).toBe("2026-12-27");
});

it("nothing is written for an account that signed out while its agenda was posted", async () => {
  await windowOf((world) => (world.scope = "somebody-else")).look();
  expect(written()).toBeUndefined();
});
