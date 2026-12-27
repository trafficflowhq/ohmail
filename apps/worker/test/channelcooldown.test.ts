/**
 * A refusal stores when the next ask may run: the provider's wait counts from the moment the answer
 * arrived, not from the start of the turn. The wait keeps its floor and ceiling, and a visit that
 * arrives before the deadline asks nothing; a visit after it restores live updates.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { calendarNoticesPass, NOTICE_REFUSED_WAIT_MS } from "../src/calendar-notices.js";
import { openChannel } from "../src/calendar/notice-channels.js";

vi.mock("../src/calendar/notice-channels.js", () => ({
  noticeAddress: vi.fn(() => "https://calendar.example/notices"),
  standingChannels: vi.fn(async () => []),
  openChannel: vi.fn(),
  renewChannel: vi.fn(),
  endChannel: vi.fn(),
}));

const start = 1_770_000_000_000;
let now = start;
const key = { id: "box", accountId: "acct" };
const db = {};
const connection = {};
const calendars = [{ id: "c", providerId: "p", access: "owner" }];

type Deps = Parameters<typeof calendarNoticesPass>[0];
type Input = Parameters<typeof calendarNoticesPass>[1];

const makeDeps = (refused = new Map<string, number>()) =>
  ({ origin: "https://calendar.example", log: { info: vi.fn(), warn: vi.fn() }, clock: { now: () => now }, refused }) as unknown as Deps;

const makeInput = () =>
  ({
    key,
    db,
    connection,
    calendars,
    signal: new AbortController().signal,
    provider: { notices: { provider: "google", names: "caller" } },
  }) as unknown as Input;

beforeEach(() => {
  vi.clearAllMocks();
  now = start;
});

describe("the refusal deadline spans the whole provider wait", () => {
  it("counts the provider's wait from the moment the answer arrived", async () => {
    const refused = new Map<string, number>();
    vi.mocked(openChannel).mockImplementation(async () => {
      if (vi.mocked(openChannel).mock.calls.length === 1) {
        now = start + 12000;
        return { ok: false, reason: "unavailable", ended: false, retryAfterMs: 7200000 };
      }
      return { ok: true };
    });
    const first = await calendarNoticesPass(makeDeps(refused), makeInput());
    expect(first).toEqual({ live: false });
    expect(refused.get("c")).toBe(start + 7212000);
  });

  it("asks nothing before the deadline, and restores live updates after it", async () => {
    const refused = new Map<string, number>();
    vi.mocked(openChannel).mockImplementation(async () => {
      if (vi.mocked(openChannel).mock.calls.length === 1) {
        now = start + 12000;
        return { ok: false, reason: "unavailable", ended: false, retryAfterMs: 7200000 };
      }
      return { ok: true };
    });
    await calendarNoticesPass(makeDeps(refused), makeInput());

    now = start + 7200000;
    const early = await calendarNoticesPass(makeDeps(refused), makeInput());
    expect(early).toEqual({ live: false });
    expect(vi.mocked(openChannel)).toHaveBeenCalledTimes(1);

    now = start + 7212000;
    const later = await calendarNoticesPass(makeDeps(refused), makeInput());
    expect(later).toEqual({ live: true });
    expect(vi.mocked(openChannel)).toHaveBeenCalledTimes(2);
    expect(refused.has("c")).toBe(false);
  });

  it("with no elapsed time and no provider wait, keeps the standard wait exactly", async () => {
    const refused = new Map<string, number>();
    vi.mocked(openChannel).mockResolvedValue({ ok: false, reason: "unavailable", ended: false, retryAfterMs: null });
    const pass = await calendarNoticesPass(makeDeps(refused), makeInput());
    expect(pass).toEqual({ live: false });
    expect(refused.get("c")).toBe(start + NOTICE_REFUSED_WAIT_MS);
  });
});