/**
 * Coverage is read from the standing channels in one pass: each row's calendar id is read once,
 * whatever the number of calendars, so the reads stay linear and not calendars × channels.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { calendarNoticeCoverage, NOTICE_RENEW_BEFORE_MS } from "../src/calendar-notices.js";
import { MICROSOFT_MAILBOX_NOTICE_RESOURCE } from "@trafficflow/db/cloud";
import { standingChannels } from "../src/calendar/notice-channels.js";

vi.mock("../src/calendar/notice-channels.js", () => ({ standingChannels: vi.fn() }));

const day = NOTICE_RENEW_BEFORE_MS;
const now = 100;
const key = { id: "box", accountId: "acct" };

type Deps = Parameters<typeof calendarNoticeCoverage>[0];
type Input = Parameters<typeof calendarNoticeCoverage>[1];

const deps = (refused = new Map<string, number>(), warn = vi.fn()) =>
  ({ origin: "https://calendar.example", log: { warn }, clock: { now: () => now }, refused }) as unknown as Deps;

const input = (calendars: readonly unknown[], provider: string) =>
  ({ calendars, key, db: {}, provider: { notices: { provider } } }) as unknown as Input;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("calendarNoticeCoverage", () => {
  it("covers 64 calendars of 64 channels with linear row reads", async () => {
    let reads = 0;
    const calendars = Array.from({ length: 64 }, (_, i) => ({ id: String(i), providerId: String(i), access: "owner" }));
    const rows = Array.from({ length: 64 }, (_, i) => ({
      channelId: String(i),
      get calendarId() {
        reads += 1;
        return String(i);
      },
      resourceId: "r",
      expiresAtMs: now + 2 * day,
    }));
    const warn = vi.fn();
    vi.mocked(standingChannels).mockResolvedValue(rows);

    const coverage = await calendarNoticeCoverage(deps(new Map(), warn), input(calendars, "google"));

    expect(coverage.size).toBe(64);
    for (let i = 0; i < 64; i++) expect(coverage.get(String(i))).toBe(now + day);
    expect(reads).toBeLessThanOrEqual(128);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps the maximum of several channels of one calendar and ignores a later null resource", async () => {
    const calendars = [{ id: "cal one", providerId: "p", access: "owner" }];
    const rows = [
      { channelId: "late", calendarId: "cal one", resourceId: "r", expiresAtMs: now + 3 * day },
      { channelId: "earlier", calendarId: "cal one", resourceId: "r", expiresAtMs: now + 2 * day },
      { channelId: "unbound", calendarId: "cal one", resourceId: null, expiresAtMs: now + 9 * day },
    ];
    vi.mocked(standingChannels).mockResolvedValue(rows);

    const coverage = await calendarNoticeCoverage(deps(), input(calendars, "google"));
    expect(coverage.get("cal one")).toBe(now + 2 * day);
  });

  it("hides a covered calendar behind a refusal until later", async () => {
    const calendars = [{ id: "cal one", providerId: "p", access: "owner" }];
    const rows = [{ channelId: "c", calendarId: "cal one", resourceId: "r", expiresAtMs: now + 2 * day }];
    vi.mocked(standingChannels).mockResolvedValue(rows);

    const coverage = await calendarNoticeCoverage(deps(new Map([["cal one", 101]])), input(calendars, "google"));
    expect(coverage.size).toBe(0);
  });

  it("gives no coverage for a channel expiring inside the renewal window", async () => {
    const calendars = [{ id: "cal one", providerId: "p", access: "owner" }];
    const rows = [{ channelId: "c", calendarId: "cal one", resourceId: "r", expiresAtMs: now + day }];
    vi.mocked(standingChannels).mockResolvedValue(rows);

    const coverage = await calendarNoticeCoverage(deps(), input(calendars, "google"));
    expect(coverage.size).toBe(0);
  });

  it("covers only one's own calendars on microsoft, by the mailbox resource and its deadline", async () => {
    const calendars = [
      { id: "owner one", providerId: "p", access: "owner" },
      { id: "reader one", providerId: "q", access: "reader" },
    ];
    const rows = [
      { channelId: "sub", calendarId: null, resourceId: MICROSOFT_MAILBOX_NOTICE_RESOURCE, expiresAtMs: now + 2 * day },
      { channelId: "other", calendarId: null, resourceId: "unrelated", expiresAtMs: now + 5 * day },
    ];
    vi.mocked(standingChannels).mockResolvedValue(rows);

    const coverage = await calendarNoticeCoverage(deps(), input(calendars, "microsoft"));
    expect(coverage.size).toBe(1);
    expect(coverage.get("owner one")).toBe(now + day);
    expect(coverage.has("reader one")).toBe(false);
  });
});