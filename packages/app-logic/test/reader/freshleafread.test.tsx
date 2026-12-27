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
 * A SAVED LETTER LINK STAYS OPEN WHILE A REPLACEMENT ENGINE LOOKS IT UP: a missing reply from the old engine is not
 * painted against the new one, or the column strips the letter. A fresh binding around the same engine must not
 * ask again, and an ineligible rerender shows none even before the effect runs.
 */

type FetchOutcome = { state: string; message?: EngineMessage };
type Deferred = { engine: number; id: string; resolve: (out: FetchOutcome) => void };

const letterA = { id: "a" } as EngineMessage;

afterEach(cleanup);

function makeEngine(which: number, deferreds: Deferred[]): OhmailEngine {
  const engine = {
    storePageRowById: () => undefined,
    messageIsGone: () => false,
    read: () => ({ list: () => [{ id: "row" }] }),
    fetchMessage: (id: string) =>
      new Promise<FetchOutcome>((resolve) => {
        deferreds.push({ engine: which, id, resolve });
      }),
  };
  return engine as unknown as OhmailEngine;
}

function mount() {
  const deferreds: Deferred[] = [];
  const live = { engine: makeEngine(0, deferreds), sync: SYNC_SETTLED };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EngineContext.Provider value={{ engine: live.engine, demo: false, serverDemo: false, sync: live.sync }}>
      {children}
    </EngineContext.Provider>
  );
  const seen: StoreLetter[] = [];
  const hook = renderHook(
    ({ step }: { step: number }) => {
      const answer = useStoreLetter("a", true, undefined, "reader");
      seen.push(answer);
      return { answer, step };
    },
    { wrapper, initialProps: { step: 0 } },
  );
  return { live, deferreds, seen, hook };
}

describe("a saved letter link across a replacement engine", () => {
  it("paints none then asking on the swap, never the first engine's missing", async () => {
    const { live, deferreds, seen, hook } = mount();
    expect(seen.map((s) => s.state)).toEqual(["none", "asking"]);
    await act(async () => {
      deferreds[0].resolve({ state: "missing" });
    });
    expect(seen[seen.length - 1]).toEqual({ state: "missing" });

    seen.length = 0;
    live.engine = makeEngine(1, deferreds);
    hook.rerender({ step: 1 });
    expect(seen.map((s) => s.state)).toEqual(["none", "asking"]);

    await act(async () => {
      deferreds[1].resolve({ state: "ready", message: letterA });
    });
    expect(seen[seen.length - 1]).toEqual({ state: "found", message: letterA });
  });

  it("holds found on a fresh binding around the same engine and shows none once the rerender is ineligible", async () => {
    const { live, deferreds, seen, hook } = mount();
    await act(async () => {
      deferreds[0].resolve({ state: "missing" });
    });
    live.engine = makeEngine(1, deferreds);
    hook.rerender({ step: 1 });
    await act(async () => {
      deferreds[1].resolve({ state: "ready", message: letterA });
    });
    expect(seen[seen.length - 1]).toEqual({ state: "found", message: letterA });

    seen.length = 0;
    hook.rerender({ step: 2 });
    expect(seen.map((s) => s.state)).toEqual(["found"]);
    expect(deferreds.filter((d) => d.engine === 1)).toHaveLength(1);

    seen.length = 0;
    live.sync = { ...SYNC_SETTLED, bootstrapping: true };
    hook.rerender({ step: 3 });
    expect(seen.length > 0 && seen.every((s) => s.state === "none")).toBe(true);
  });
});
