/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { DEFERRED_SRC_ATTR, createProxiedImageQueue } from "../src/proxied-images.js";

const PICTURE = "data:image/png;base64,AAAA";

/** The plan's fixed generator: it starts at seed 104 and steps once per draw. */
let seed = 104;
const draw = (choices: number): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 4294967296) * choices);
};

describe("picture queue journey", () => {
  it("a letter left mid-picture hands its slot to the next letter and survives a retry", async () => {
    for (let round = 1; round <= 10; round++) {
      const note = (): string => `round ${round} seed ${seed}`;
      vi.useFakeTimers();
      const queue = createProxiedImageQueue(1);
      const frames: HTMLIFrameElement[] = [];
      const docs: Document[] = [];
      const imgs: HTMLImageElement[] = [];
      try {
        for (const address of ["a", "b"]) {
          const frame = document.createElement("iframe");
          document.body.append(frame);
          frames.push(frame);
          const doc = frame.contentDocument;
          if (!doc) throw new Error("frame has no document");
          const img = doc.createElement("img");
          img.setAttribute(DEFERRED_SRC_ATTR, address);
          doc.body.append(img);
          docs.push(doc);
          imgs.push(img);
        }
        const [docA, docB] = docs;
        const [imgA, imgB] = imgs;
        // B's picture counts as loaded once its src is set, so a retry ends cleanly.
        Object.defineProperty(imgB, "complete", { get: () => imgB.hasAttribute("src") });
        Object.defineProperty(imgB, "naturalWidth", { get: () => (imgB.hasAttribute("src") ? 1 : 0) });

        let aCalls = 0;
        let bCalls = 0;
        let settleA: (data: string | null) => void = () => {};
        const waitA = new Promise<string | null>((res) => {
          settleA = res;
        });
        const resolveA = (): Promise<string | null> => {
          aCalls += 1;
          return waitA;
        };
        const resolveB = (): Promise<string | null> => {
          bCalls += 1;
          return Promise.resolve(bCalls === 1 ? null : PICTURE);
        };
        const reportsA: boolean[] = [];
        const reportsB: boolean[] = [];
        queue.admit(docA, (failed) => reportsA.push(failed), resolveA);
        queue.admit(docB, (failed) => reportsB.push(failed), resolveB);

        // Only A holds the one slot; B waits for it.
        expect(aCalls, note()).toBe(1);
        expect(bCalls, note()).toBe(0);
        expect(queue.inFlight(), note()).toBe(1);

        queue.release(docA);
        // The freed slot starts B at once.
        expect(bCalls, note()).toBe(1);
        expect(queue.inFlight(), note()).toBe(1);

        // By draw, A's answer lands now or only after B's retry.
        const afterRetry = draw(2) === 1;
        if (!afterRetry) settleA(PICTURE);
        await vi.advanceTimersByTimeAsync(50);
        // A's late answer holds nothing: no src, no report.
        expect(imgA.getAttribute("src"), note()).toBeNull();
        expect(reportsA, note()).toEqual([]);
        // B's first answer was null: one failure report, no slot held.
        expect(reportsB, note()).toEqual([true]);
        expect(queue.inFlight(), note()).toBe(0);

        queue.retry(docB);
        if (afterRetry) settleA(PICTURE);
        await vi.advanceTimersByTimeAsync(50);
        expect(reportsB, note()).toEqual([true, false]);
        expect(bCalls, note()).toBe(2);
        expect(imgB.getAttribute("src"), note()).toBe(PICTURE);
        expect(queue.inFlight(), note()).toBe(0);

        // Settle anything left of A and look at both letters once more.
        settleA(PICTURE);
        await vi.advanceTimersByTimeAsync(50);
        expect(imgA.getAttribute("src"), note()).toBeNull();
        expect(reportsA, note()).toEqual([]);
        expect(imgB.getAttribute("src"), note()).toBe(PICTURE);
        expect(reportsB, note()).toEqual([true, false]);
      } finally {
        for (const doc of docs) queue.release(doc);
        for (const frame of frames) frame.remove();
        vi.useRealTimers();
      }
    }
  });
});