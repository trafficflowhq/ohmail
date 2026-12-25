/** @vitest-environment jsdom */
import type { OlderBodyOutcome, OlderBodyWire } from "@ohmail/client-engine";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOlderBodyDoor } from "../../src/reader/older-body.js";

/**
 * One slow letter, retried while its first ask still waits: the retry answers and the letter
 * reads full; the stale first answer that lands later (or fails) must not touch it.
 * Fixed seed 98, one LCG step per draw — report seed and step on failure.
 */

const SEED = 98;
let s = SEED;
const draw = (n: number): number => {
  s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  return Math.floor((s / 4294967296) * n);
};

const SNIPPET_A = "short-A";
const SNIPPET_B = "short-B";
const WORD_BOOK = "book";
const WORD_CURRENT = "current";
const WORD_STALE = "stale";

function answer(text: string): OlderBodyOutcome {
  return {
    kind: "ok",
    text,
    html: null,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
    withheld: null,
  };
}

type Waiter = {
  settle: (outcome: OlderBodyOutcome) => void;
  fail: (why: Error) => void;
};

function fakeWire(order: string[]): { wire: OlderBodyWire; waits: Map<string, Waiter[]> } {
  const waits = new Map<string, Waiter[]>();
  const wire: OlderBodyWire = {
    body: (messageId: string) => {
      order.push(messageId);
      let settle!: (outcome: OlderBodyOutcome) => void;
      let fail!: (why: Error) => void;
      const held = new Promise<OlderBodyOutcome>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
      const waiter: Waiter = { settle, fail };
      const list = waits.get(messageId);
      if (list === undefined) waits.set(messageId, [waiter]);
      else list.push(waiter);
      return held;
    },
  };
  return { wire, waits };
}

function waiterFor(waits: Map<string, Waiter[]>, id: string, which: number): Waiter {
  const list = waits.get(id);
  if (list === undefined) throw new Error(`no request was recorded for ${id}`);
  const found = list[which];
  if (found === undefined) throw new Error(`request number ${which} was never made for ${id}`);
  return found;
}

describe("reading an older letter while the first request is still waiting", () => {
  const order: string[] = [];
  const { wire, waits } = fakeWire(order);
  const hook = renderHook(() => useOlderBodyDoor(wire));
  afterEach(cleanup);

  it("a retried letter stays full when the first ask lands late, over twelve rounds", async () => {
    // One mount for all rounds; fresh ids keep each round's cache entries apart.
    for (let round = 1; round <= 12; round += 1) {
      const idA = `letter-a-${round}`;
      const idB = `letter-b-${round}`;
      const from = order.length;
      // Fresh per call: bodyFor closes over the held map of one render.
      const body = (id: string, snippet: string) => hook.result.current.bodyFor({ id, snippet });

      // The first open reads; a second open without retry is refused.
      act(() => hook.result.current.open(idA));
      expect(order.slice(from)).toEqual([idA]);
      expect(body(idA, SNIPPET_A)).toMatchObject({
        state: "loading",
        text: SNIPPET_A,
      });
      act(() => hook.result.current.open(idA));
      expect(order.slice(from)).toEqual([idA]);
      expect(body(idA, SNIPPET_A)).toMatchObject({
        state: "loading",
        text: SNIPPET_A,
      });

      // Another letter, then the retry of the first — three asks in that order.
      act(() => hook.result.current.open(idB));
      act(() => hook.result.current.open(idA, { retry: true }));
      expect(order.slice(from)).toEqual([idA, idB, idA]);

      // The retry and the second letter settle in the drawn order; each becomes full on its own.
      const retryA = waiterFor(waits, idA, 1);
      const waitB = waiterFor(waits, idB, 0);
      if (draw(2) === 0) {
        await act(async () => {
          waitB.settle(answer(WORD_BOOK));
        });
        expect(body(idB, SNIPPET_B)).toMatchObject({
          state: "full",
          text: WORD_BOOK,
        });
        await act(async () => {
          retryA.settle(answer(WORD_CURRENT));
        });
        expect(body(idA, SNIPPET_A)).toMatchObject({
          state: "full",
          text: WORD_CURRENT,
        });
      } else {
        await act(async () => {
          retryA.settle(answer(WORD_CURRENT));
        });
        expect(body(idA, SNIPPET_A)).toMatchObject({
          state: "full",
          text: WORD_CURRENT,
        });
        await act(async () => {
          waitB.settle(answer(WORD_BOOK));
        });
        expect(body(idB, SNIPPET_B)).toMatchObject({
          state: "full",
          text: WORD_BOOK,
        });
      }

      // The original first ask now answers late — with a stale text or a failure, drawn.
      const firstA = waiterFor(waits, idA, 0);
      if (draw(2) === 0) {
        await act(async () => {
          firstA.settle(answer(WORD_STALE));
        });
      } else {
        await act(async () => {
          firstA.fail(new Error("the first ask never answered"));
        });
      }
      expect(body(idA, SNIPPET_A)).toMatchObject({
        state: "full",
        text: WORD_CURRENT,
      });

      // Reopening both asks nothing new; both texts stay as they settled.
      act(() => hook.result.current.open(idB));
      act(() => hook.result.current.open(idA));
      expect(order.slice(from)).toEqual([idA, idB, idA]);
      expect(body(idB, SNIPPET_B)).toMatchObject({
        state: "full",
        text: WORD_BOOK,
      });
      expect(body(idA, SNIPPET_A)).toMatchObject({
        state: "full",
        text: WORD_CURRENT,
      });
    }
  });
});
