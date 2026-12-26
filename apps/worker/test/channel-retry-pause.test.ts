/**
 * When every calendar is waiting to retry after a provider refusal, the channel read is skipped:
 * the row query runs only when at least one calendar can qualify.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { calendarNoticeCoverage } from "../src/calendar-notices.js";
import { standingChannels } from "../src/calendar/notice-channels.js";

vi.mock("../src/calendar/notice-channels.js", () => ({ standingChannels: vi.fn() }));

const now = 100;
const db = {};
const key = { id: "box", accountId: "acct" };

type Deps = Parameters<typeof calendarNoticeCoverage>[0];
type Input = Parameters<typeof calendarNoticeCoverage>[1];

const deps = (refused = new Map<string, number>()) =>
  ({ origin: "https://calendar.example", log: { warn: vi.fn() }, clock: { now: () => now }, refused }) as unknown as Deps;

const input = (calendars: readonly unknown[], provider: string) =>
  ({ calendars, key, db, provider: { notices: { provider } } }) as unknown as Input;

beforeEach(() => {
  vi.clearAllMocks();
});

const googleRows = (calendars: readonly { id: string }[]) =>
  calendars.map((c) => ({ channelId: `ch-${c.id}`, calendarId: c.id, resourceId: "r", expiresAtMs: 172800100 }));

describe("calendarNoticeCoverage while every calendar waits to retry", () => {
  it("skips the channel read while all are refused, and reads it once one no longer waits", async () => {
    const calendars = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, providerId: `p${i}`, access: "owner" }));
    const refused = new Map(calendars.map((c) => [c.id, 101] as const));
    vi.mocked(standingChannels).mockResolvedValue(googleRows(calendars));

    const held = await calendarNoticeCoverage(deps(refused), input(calendars, "google"));
    expect(held.size).toBe(0);
    expect(standingChannels).not.toHaveBeenCalled();

    refused.set("c7", 100);
    const coverage = await calendarNoticeCoverage(deps(refused), input(calendars, "google"));
    expect(coverage).toEqual(new Map([["c7", 86400100]]));
    expect(standingChannels).toHaveBeenCalledTimes(1);
    expect(vi.mocked(standingChannels).mock.calls[0]).toStrictEqual([db, key, "google", false]);
  });

  it("skips the channel read on microsoft while only readers stand", async () => {
    const calendars = [{ id: "reader one", providerId: "p", access: "reader" }];
    const coverage = await calendarNoticeCoverage(deps(), input(calendars, "microsoft"));
    expect(coverage.size).toBe(0);
    expect(standingChannels).not.toHaveBeenCalled();
  });

  it("skips the channel read on microsoft while the mailbox is refused", async () => {
    const calendars = [{ id: "owner one", providerId: "p", access: "owner" }];
    const refused = new Map<string, number>([[key.id, 101]]);
    const coverage = await calendarNoticeCoverage(deps(refused), input(calendars, "microsoft"));
    expect(coverage.size).toBe(0);
    expect(standingChannels).not.toHaveBeenCalled();
  });
});