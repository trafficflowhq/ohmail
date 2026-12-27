import { describe, expect, it, vi } from "vitest";
import { createSearchGate, type SearchAsk, type SearchTicket } from "../src/search-gate.js";
import { ServiceError } from "../src/errors.js";

/**
 * A request whose client already left (its signal aborted) must leave the gate before any replacement runs: before the
 * fix the late abort check ran after the replacement pass, so the aborted request stopped the live search it followed.
 */

const ask = (question: string, o: Partial<SearchAsk> = {}): SearchAsk =>
  ({ accountId: "a", question, replaces: true, scope: "bar", ...o });

/** Settles a promise into a readable state, so a ticket that waits in the queue can be inspected before it lands. */
function watch<T>(p: Promise<T>): { readonly state: () => "pending" | "ok" | "err"; readonly value: () => T; readonly err: () => unknown } {
  let state: "pending" | "ok" | "err" = "pending";
  let value: T | undefined;
  let err: unknown;
  p.then((v) => { state = "ok"; value = v; }, (e: unknown) => { state = "err"; err = e; });
  return { state: () => state, value: () => value as T, err: () => err };
}

describe("a request already refused when it arrives", () => {
  it.each([true, false])("keeps the running search when the second request arrives aborted: %s", async (aborted) => {
    const gate = createSearchGate({ running: 1, waitMs: 5_000 });
    const first: SearchTicket = await gate.enter(ask("red"));
    const second = watch(gate.enter(ask("blue", aborted ? { signal: AbortSignal.abort() } : {})));
    if (aborted) {
      await vi.waitFor(() => expect(second.state()).toBe("err"));
      expect(second.err()).toBeInstanceOf(ServiceError);
      expect((second.err() as ServiceError).code).toBe("search_superseded");
      expect(() => first.supersede.check(), "the aborted request replaces nothing").not.toThrow();
      expect(gate.census()).toEqual({ running: 1, queued: 0 });
      first.done();
    } else {
      await vi.waitFor(() => expect(second.state()).toBe("pending"));
      expect(() => first.supersede.check(), "a live replacement still stops the running search").toThrow(ServiceError);
      expect(gate.census()).toEqual({ running: 1, queued: 1 });
      first.done();
      await vi.waitFor(() => expect(second.state()).toBe("ok"));
      expect(() => second.value().supersede.check()).not.toThrow();
      second.value().done();
    }
    expect(gate.census()).toEqual({ running: 0, queued: 0 });
  });
});