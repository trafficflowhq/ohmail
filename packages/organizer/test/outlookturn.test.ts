/**
 * An Outlook link invitation keeps its eligibility when the worker interrupts its lookup: a timeout
 * caused by stopping the turn charges no failed attempt, so a later turn with a fresh signal still
 * asks about the letter. Ordinary timeouts are still charged and stop after the tries run out.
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

describe("a lookup the worker interrupted leaves the letter eligible", () => {
  it.each([true, false])(
    "timeouts charged only when the signal lives (interrupted: %s)",
    async (interrupted) => {
      const memory = newCalendarSyncMemory();
      let turn = 0;
      let controller = new AbortController();
      const eventOfItem = vi.fn(async () => {
        // A stop mid-lookup ends the call as a timeout the signal itself caused.
        if (interrupted && turn < 3) controller.abort();
        return { ok: false as const, reason: "timeout" as const, retryAfterMs: null };
      });
      const provider = { invitations: { eventOfItem } };
      const writes: number[] = [];
      const calls: number[] = [];
      for (let i = 0; i < 4; i++) {
        turn = i;
        controller = new AbortController();
        const input = {
          key: { id: "c", accountId: "a" },
          provider,
          connection: {},
          memory,
          zones: {},
          now: () => i * EXCHANGE_SCAN_EVERY_MS,
          signal: controller.signal,
          log: { info: () => undefined },
        } as unknown as ExchangeInvitationInput;
        writes.push(await exchangeInvitationPass(input));
        calls.push(eventOfItem.mock.calls.length);
        if (interrupted && i === 2) expect(memory.exchangeLookups.size).toBe(0);
      }
      expect(writes.every((n) => n === 0)).toBe(true);
      expect(calls).toEqual(interrupted ? [1, 2, 3, 4] : [1, 2, 3, 3]);
    },
  );
});
