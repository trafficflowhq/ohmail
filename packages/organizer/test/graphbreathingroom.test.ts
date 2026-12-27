/**
 * A throttled invitation lookup keeps its letter eligible through the server's wait: Graph's
 * thirty-minute Retry-After holds the next look until it is up, while a shorter wait leaves the
 * ordinary scan pace in charge and never asks sooner.
 */
import { describe, expect, it, vi } from "vitest";
import {
  EXCHANGE_SCAN_EVERY_MS,
  exchangeInvitationPass,
  type ExchangeInvitationInput,
} from "../src/calendar/exchange-invitations.js";
import { newCalendarSyncMemory } from "../src/calendar/memory.js";

vi.mock("../src/calendar/connection.js", () => ({
  inConnection: async () => [
    { id: "m", head: "https://outlook.office365.com/calendar/item/" + "A".repeat(24) },
  ],
}));

const MINUTE_MS = 60_000;

async function turn(
  memory: ReturnType<typeof newCalendarSyncMemory>,
  eventOfItem: ReturnType<typeof vi.fn>,
  nowMs: number,
): Promise<number> {
  const input = {
    key: { id: "c", accountId: "a" },
    provider: { invitations: { eventOfItem } },
    connection: {},
    memory,
    zones: {},
    now: () => nowMs,
    signal: new AbortController().signal,
    log: { info: () => undefined },
  } as unknown as ExchangeInvitationInput;
  return exchangeInvitationPass(input);
}

describe("a thirty minute server wait holds the next look", () => {
  it("asks again only after the wait, not after the tries run out", async () => {
    const memory = newCalendarSyncMemory();
    const eventOfItem = vi.fn(async () => ({
      ok: false as const,
      reason: "throttled" as const,
      retryAfterMs: 30 * MINUTE_MS,
    }));
    const writes: number[] = [];
    const calls: number[] = [];
    for (let minute = 0; minute <= 30; minute += 10) {
      writes.push(await turn(memory, eventOfItem, minute * MINUTE_MS));
      calls.push(eventOfItem.mock.calls.length);
      if (minute === 20) expect(memory.exchangeLookups.get("c:m")).toBe(1);
    }
    expect(calls).toEqual([1, 1, 1, 2]);
    expect(writes.every((n) => n === 0)).toBe(true);
  });
});

describe("a shorter server wait leaves the scan pace", () => {
  it("asks again at the next ordinary scan, not before", async () => {
    const memory = newCalendarSyncMemory();
    const eventOfItem = vi.fn(async () => ({
      ok: false as const,
      reason: "throttled" as const,
      retryAfterMs: MINUTE_MS,
    }));
    const calls: number[] = [];
    for (const minute of [0, 1, 10]) {
      await turn(memory, eventOfItem, minute * MINUTE_MS);
      calls.push(eventOfItem.mock.calls.length);
    }
    expect(calls).toEqual([1, 1, 2]);
    expect(memory.exchangeLookups.get("c:m")).toBe(2);
  });
});
