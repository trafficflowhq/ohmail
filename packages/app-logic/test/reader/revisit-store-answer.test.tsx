/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { EngineContext } from "../../src/engine/context.js";
import { SYNC_SETTLED } from "../../src/session/sync-scheduler.js";
import { useStoreLetter, type StoreLetter } from "../../src/reader/store-letter.js";

/**
 * A REOPENED LETTER GETS ITS OWN ASK, NOT THE LAST LETTER'S ANSWER. Leaving a letter the store had called missing and
 * returning to it must not paint that old missing on the first frame; the answer is dropped when the hook stops asking.
 */

type FetchOutcome = { state: string; message?: EngineMessage };

const letterA = { id: "letter-a" } as EngineMessage;

afterEach(cleanup);

function makeEngine(deferreds: { id: string; resolve: (out: FetchOutcome) => void }[]) {
  const row = { id: "row" };
  const engine = {
    storePageRowById: () => undefined,
    messageIsGone: () => false,
    read: () => ({ list: () => [row] }),
    fetchMessage: (id: string) =>
      new Promise<FetchOutcome>((resolve) => {
        deferreds.push({ id, resolve });
      }),
  };
  return engine as unknown as OhmailEngine;
}

function makeBinding(engine: OhmailEngine) {
  return { engine, demo: false, serverDemo: false, sync: SYNC_SETTLED };
}

describe("a reopened letter gets its own ask", () => {
  it("does not carry a stale missing into a letter that is asked again", async () => {
    const deferreds: { id: string; resolve: (out: FetchOutcome) => void }[] = [];
    const binding = makeBinding(makeEngine(deferreds));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
    );
    const seen: StoreLetter[] = [];
    const { result, rerender } = renderHook(
      ({ openId, absent }: { openId: string; absent: boolean }) => {
        const state = useStoreLetter(openId, absent);
        seen.push(state);
        return state;
      },
      { wrapper, initialProps: { openId: "letter-a", absent: true } },
    );

    // first visit to A: asking, then the store answers missing.
    await act(async () => {
      deferreds[0].resolve({ state: "missing" });
    });
    expect(result.current.state).toBe("missing");

    // leave for B, which the mirror holds (absent false).
    rerender({ openId: "letter-b", absent: false });
    await act(async () => {});

    // return to A and clear the trace: the revisit must start clean.
    seen.length = 0;
    rerender({ openId: "letter-a", absent: true });
    await act(async () => {});

    // no stale missing on the very first frame of the revisit.
    expect(seen[0]?.state).toBe("none");
    expect(seen.some((state) => state.state === "missing")).toBe(false);

    // the revisit asks again, and a matching ready answer is shown.
    await act(async () => {
      deferreds[1].resolve({ state: "ready", message: letterA });
    });
    expect(seen.some((state) => state.state === "asking")).toBe(true);
    expect(seen[seen.length - 1]).toEqual({ state: "found", message: letterA });
    expect(deferreds.length).toBe(2);
  });

  it("leaves another letter at none when a pending reply for the letter left behind lands", async () => {
    const deferreds: { id: string; resolve: (out: FetchOutcome) => void }[] = [];
    const binding = makeBinding(makeEngine(deferreds));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
    );
    const seen: StoreLetter[] = [];
    const { result, rerender } = renderHook(
      ({ openId, absent }: { openId: string; absent: boolean }) => {
        const state = useStoreLetter(openId, absent);
        seen.push(state);
        return state;
      },
      { wrapper, initialProps: { openId: "letter-a", absent: true } },
    );

    // A is asking, its reply still pending.
    expect(deferreds[0].id).toBe("letter-a");

    // leave for B before A's reply arrives.
    rerender({ openId: "letter-b", absent: false });
    await act(async () => {});
    seen.length = 0;

    // A's late missing reply lands after the switch.
    await act(async () => {
      deferreds[0].resolve({ state: "missing" });
    });
    await act(async () => {});

    expect(result.current.state).toBe("none");
    expect(seen.every((state) => state.state === "none")).toBe(true);
  });
});
