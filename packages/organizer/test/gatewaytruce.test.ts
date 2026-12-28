/**
 * An outage the gateway answered with a wait keeps the invitation lookups off until the wait is up:
 * one refusal naming a thirty-minute wait asks a single letter, holds the connection off that long,
 * and never reaches the second letter, while a refusal naming no wait still tries both.
 */
import { describe, expect, it, vi } from "vitest";
import {
  exchangeInvitationPass,
  type ExchangeInvitationInput,
} from "../src/calendar/exchange-invitations.js";
import { newCalendarSyncMemory } from "../src/calendar/memory.js";

vi.mock("../src/calendar/connection.js", () => ({
  inConnection: async () => [
    { id: "m", head: "https://outlook.office365.com/calendar/item/" + "A".repeat(24) },
    { id: "n", head: "https://outlook.office365.com/calendar/item/" + "B".repeat(24) },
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

describe("a gateway wait that is no throttle", () => {
  it("holds the connection off the wait and leaves the second letter unasked", async () => {
    const memory = newCalendarSyncMemory();
    const eventOfItem = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      retryAfterMs: 30 * MINUTE_MS,
    }));
    const writes: number[] = [];
    const calls: number[] = [];
    for (let minute = 0; minute <= 30; minute += 10) {
      writes.push(await turn(memory, eventOfItem, minute * MINUTE_MS));
      calls.push(eventOfItem.mock.calls.length);
    }
    expect(calls).toEqual([1, 1, 1, 2]);
    expect(writes.every((n) => n === 0)).toBe(true);
    expect(memory.exchangeLookups.get("c:m")).toBe(2);
    expect(memory.exchangeLookups.has("c:n")).toBe(false);
  });
});

describe("a refusal with no wait", () => {
  it("still tries both letters", async () => {
    const memory = newCalendarSyncMemory();
    const eventOfItem = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      retryAfterMs: null,
    }));
    await turn(memory, eventOfItem, 0);
    expect(eventOfItem.mock.calls.length).toBe(2);
  });
});
