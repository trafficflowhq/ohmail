import { describe, expect, it, vi } from "vitest";
import { coverageForTurn } from "../src/calendar/sync-pass.js";
import type { CalendarNoticeInput } from "../src/calendar/types.js";

/** A connection's calendars c0 through c7, all owned, with a Google notice provider. */
function noticeInput(): CalendarNoticeInput {
  const calendars = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((id) => ({
    id,
    providerId: id,
    access: "owner",
  }));
  return {
    db: {},
    key: { accountId: "acct-one", id: "conn-one" },
    provider: { notices: { provider: "google" } },
    connection: {},
    calendars,
    signal: new AbortController().signal,
  } as unknown as CalendarNoticeInput;
}

const DEADLINE = 86_400_100;

describe("a turn with no pages left asks no channel coverage query", () => {
  it("with no pages left: no query is made and the coverage stays absent", async () => {
    const spy = vi.fn(async () => new Map<string, number>());
    const input = noticeInput();
    const asked = await coverageForTurn(0, { noticeCoverage: spy }, input);
    expect(spy).toHaveBeenCalledTimes(0);
    expect(asked).toBeUndefined();
    // The caller spreads coverage only when there is one: nothing reaches the reading context.
    expect({ ...(asked === undefined ? {} : { noticeCoverage: asked }) }).toEqual({});
  });

  it("with a page left: the very input is passed and the identical map comes back", async () => {
    const deadlines = new Map(
      ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((id) => [id, DEADLINE] as const),
    );
    const spy = vi.fn(async () => deadlines);
    const input = noticeInput();
    const asked = await coverageForTurn(1, { noticeCoverage: spy }, input);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(input);
    expect(asked).toBe(deadlines);
    expect([...(asked ?? new Map<string, number>())]).toEqual(
      expect.arrayContaining(
        ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((id) => [id, DEADLINE] as const),
      ),
    );
    expect(asked?.size).toBe(8);
  });
});
