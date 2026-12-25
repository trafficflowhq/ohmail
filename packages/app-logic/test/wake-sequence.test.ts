import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeWait, waitPolicy } from "../src/session/change-wait.js";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "setImmediate",
      "clearImmediate",
      "Date",
      "performance",
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

for (const seed of seeds) {
  it(`a cut body ends the stream once, at seed ${seed}`, async () => {
    let x = seed;
    const draw = (n: number) => {
      x = (Math.imul(1664525, x) + 1013904223) >>> 0;
      return Math.floor((x / 4294967296) * n);
    };
    let step = "setup";
    try {
      const s = String(100 + draw(80));
      const seen: string[] = [];
      const opened = vi.fn();
      const pinged = vi.fn();
      const synced = vi.fn();
      const failed = vi.fn();
      step = "start stream";
      const stream = changeWait(
        async (_path: string, init: RequestInit) => {
          seen.push(new Headers(init.headers).get("x-ohmail-wait")!);
          if (seen.length === 3)
            return new Response('{"seq":', {
              headers: { "content-type": "application/json" },
            });
          return Response.json({ seq: s });
        },
        undefined,
        false,
        "start",
        { policy: waitPolicy() },
      );
      stream.addEventListener("open", opened);
      stream.addEventListener("ping", pinged);
      stream.addEventListener("sync", synced);
      stream.addEventListener("error", failed);
      step = "advance";
      await vi.advanceTimersByTimeAsync(1_500);
      step = "assert";
      expect(seen).toEqual(["start", s, s]);
      expect(opened).toHaveBeenCalledOnce();
      expect(pinged).toHaveBeenCalledOnce();
      expect(synced).not.toHaveBeenCalled();
      expect(failed).toHaveBeenCalledOnce();
      stream.close();
    } catch (err) {
      throw new Error(`seed ${seed} at ${step}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  it(`a late reply after a restart stays quiet, at seed ${seed}`, async () => {
    let x = seed;
    const draw = (n: number) => {
      x = (Math.imul(1664525, x) + 1013904223) >>> 0;
      return Math.floor((x / 4294967296) * n);
    };
    let step = "setup";
    try {
      const s = String(100 + draw(80));
      // Two seeds draw an advance of zero; the case needs a real change, so floor at one.
      const advanced = String(Number(s) + 1 + draw(8));
      const seen: string[] = [];
      let last: AbortSignal | null | undefined;
      let release: ((res: Response) => void) | undefined;
      const opened = vi.fn();
      const pinged = vi.fn();
      const synced = vi.fn();
      const failed = vi.fn();
      step = "start stream";
      const stream = changeWait(
        async (_path: string, init: RequestInit) => {
          seen.push(new Headers(init.headers).get("x-ohmail-wait")!);
          last = init.signal;
          if (seen.length === 1) return Response.json({ seq: advanced });
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        },
        undefined,
        false,
        s,
        { policy: waitPolicy() },
      );
      stream.addEventListener("open", opened);
      stream.addEventListener("ping", pinged);
      stream.addEventListener("sync", synced);
      stream.addEventListener("error", failed);
      step = "advance";
      await vi.advanceTimersByTimeAsync(750);
      step = "assert first pass";
      expect(seen).toEqual([s, advanced]);
      expect(opened).toHaveBeenCalledOnce();
      expect(synced).toHaveBeenCalledOnce();
      step = "close and resolve";
      stream.close();
      release?.(Response.json({ seq: advanced }));
      await vi.advanceTimersByTimeAsync(60_000);
      step = "assert after close";
      expect(last?.aborted).toBe(true);
      expect(opened).toHaveBeenCalledOnce();
      expect(synced).toHaveBeenCalledOnce();
      expect(pinged).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      expect(seen).toHaveLength(2);
    } catch (err) {
      throw new Error(`seed ${seed} at ${step}: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}
