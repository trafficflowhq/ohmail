/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EngineContext } from "@ohmail/app-logic/engine";
import { useMailStateBinding } from "@ohmail/app-logic/mail-state";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { listSurface, MemoryMirrorStore, OhmailEngine, type EngineAdapter } from "@ohmail/client-engine";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("withholds an empty warm list as soon as the desktop pull reports catch-up", async () => {
  vi.useFakeTimers();
  const stamp = new Date().toISOString();
  let catchingUp = false;
  const adapter: EngineAdapter = {
    sync: async ({ since }) => ({
      changes: { creates: [], updates: [], moves: [], deletes: [] },
      cursor: since,
      hasMore: false,
      serverTime: stamp,
      copyCatchingUp: catchingUp,
      copiedThrough: 1,
    }),
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    withdrawSend: async () => {
      throw new Error("unexpected withdraw");
    },
  };
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore() });
  const freshnessProbe = vi.fn(async () => ({ state: "current" as const, asOf: stamp, catchingUp }));
  function Probe() {
    const { state } = useMailStateBinding({ scope: null, mirrored: 0, desktopWindow: true, freshnessProbe });
    return <output>{listSurface({ count: 0, settled: state.settled, pending: state.owed })}</output>;
  }

  await engine.start();
  render(
    <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}>
      <Probe />
    </EngineContext.Provider>,
  );
  await act(async () => {});
  expect(screen.getByRole("status").textContent).toBe("empty");
  expect(freshnessProbe).toHaveBeenCalledTimes(1);
  catchingUp = true;
  await act(async () => {
    await engine.syncOnce();
  });
  expect(engine.copyCatchingUp()).toBe(true);
  expect(freshnessProbe).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status").textContent).toBe("skeleton");
  catchingUp = false;
  await act(async () => {
    await engine.syncOnce();
  });
  expect(screen.getByRole("status").textContent).toBe("empty");
  expect(freshnessProbe).toHaveBeenCalledTimes(1);
});
