/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { DEFERRED_SRC_ATTR, createProxiedImageQueue } from "../src/proxied-images.js";

describe("picture slot elapsed", () => {
  it("a wall clock jump forward leaves a flight alone; only monotonic age ends it", async () => {
    vi.useFakeTimers();
    const queue = createProxiedImageQueue(1);
    const imgs: HTMLImageElement[] = [];
    const wallSpy = vi.spyOn(Date, "now");
    const monoSpy = vi.spyOn(performance, "now");
    const asked: string[] = [];
    const reports: boolean[] = [];
    const resolve = (address: string): Promise<string | null> => {
      asked.push(address);
      return new Promise<string | null>(() => {});
    };
    try {
      wallSpy.mockReturnValue(1000);
      monoSpy.mockReturnValue(0);
      for (const address of ["a", "b"]) {
        const img = document.createElement("img");
        img.setAttribute(DEFERRED_SRC_ATTR, address);
        document.body.append(img);
        imgs.push(img);
      }
      queue.admit(document, (failed) => reports.push(failed), resolve);
      expect(asked).toEqual(["a"]);
      expect(queue.inFlight()).toBe(1);
      expect(reports).toEqual([]);

      // The wall clock jumps far past the slot limit while only fifty ms pass.
      wallSpy.mockReturnValue(3601050);
      monoSpy.mockReturnValue(50);
      await vi.advanceTimersByTimeAsync(50);
      expect(asked).toEqual(["a"]);
      expect(queue.inFlight()).toBe(1);
      expect(reports).toEqual([]);

      // Monotonic time alone now outstays the slot limit: a's flight ends and b starts.
      monoSpy.mockReturnValue(15050);
      wallSpy.mockReturnValue(3616050);
      await vi.advanceTimersByTimeAsync(50);
      expect(asked).toEqual(["a", "b"]);
      expect(reports).toEqual([true]);
      expect(queue.inFlight()).toBe(1);
    } finally {
      queue.release(document);
      for (const img of imgs) img.remove();
      wallSpy.mockRestore();
      monoSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});