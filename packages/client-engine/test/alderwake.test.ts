import { describe, expect, it, vi } from "vitest";
import type { EngineAdapter } from "../src/adapters/adapter.js";
import { OhmailEngine } from "../src/engine.js";
import { MemoryMirrorStore } from "../src/store.js";

/**
 * A search during a body restore answers `indexing` only until the wake the
 * restore arms has fired — the clock's opinion must not decide it, or a
 * clock moved back keeps the wake's results hidden behind the deadline.
 */
describe("a search waits for the body restore's wake, once", () => {
  it("shows results after the wake fires, whatever the clock then says", async () => {
    const wakes: Array<{ delayMs: number; work: () => void }> = [];
    const engine = new OhmailEngine({
      store: Object.assign(new MemoryMirrorStore(), {
        bodiesAfterList: new Promise<void>(() => {}),
      }),
      adapter: {} as EngineAdapter,
      scheduleBurstNotify: (delayMs, work) => {
        wakes.push({ delayMs, work });
        return () => {};
      },
    });
    await engine.hydrate();

    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(10000000);
      expect(engine.search("invoice").indexing).toBe(true);
      expect(engine.messagesWith("a@example.test").indexing).toBe(true);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]!.delayMs).toBe(2000);

      // The wake fires while the clock reads EARLIER than when it was armed.
      now.mockReturnValue(6400000);
      wakes[0]!.work();
      expect(engine.search("invoice").indexing).toBe(false);
      expect(engine.messagesWith("a@example.test").indexing).toBe(false);
      expect(wakes).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });
});