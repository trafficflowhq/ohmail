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
 * A LETTER THE LIST ARRIVES WITH LATE MUST SURVIVE AN UNAVAILABLE ANSWER: the ask starts with no row, the list
 * supplies it while the fetch is pending; the store's "unavailable" must not drop the link.
 */

type FetchOutcome = { state: string; message?: EngineMessage };

const letterA = { id: "letter-a" } as EngineMessage;
const otherRow = { id: "other-row" };

afterEach(cleanup);

async function mount(outcome: FetchOutcome): Promise<{ result: { current: StoreLetter }; fetches: number }> {
  let resolveFetch: (out: FetchOutcome) => void = () => {};
  const counts = { fetches: 0 };
  const engine = {
    storePageRowById: (id: string) => {
      expect(id).toBe("letter-a");
      return undefined;
    },
    storePageRow: (row: unknown) => row,
    messageIsGone: () => false,
    read: () => ({ list: () => [otherRow] }),
    fetchMessage: (id: string) => {
      expect(id).toBe("letter-a");
      counts.fetches += 1;
      return new Promise<FetchOutcome>((resolve) => {
        resolveFetch = resolve;
      });
    },
  };
  const binding = { engine, demo: false, serverDemo: false, sync: SYNC_SETTLED };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
  );
  const { result, rerender } = renderHook(
    ({ verified }: { verified?: EngineMessage }) => useStoreLetter("letter-a", true, verified),
    { wrapper, initialProps: { verified: undefined as EngineMessage | undefined } },
  );
  // the list supplies the row while the fetch is pending, then the store answers.
  rerender({ verified: letterA });
  await act(async () => {
    resolveFetch(outcome);
  });
  return { result, fetches: counts.fetches };
}

describe("a letter the list arrives with late", () => {
  it("stays found off the late row when the store answers unavailable", async () => {
    const { result, fetches } = await mount({ state: "unavailable" });
    expect(result.current).toEqual({ state: "found", message: letterA });
    expect(fetches).toBe(1);
  });

  it("stays missing when the store answers missing", async () => {
    const { result, fetches } = await mount({ state: "missing" });
    expect(result.current.state).toBe("missing");
    expect(fetches).toBe(1);
  });
});
