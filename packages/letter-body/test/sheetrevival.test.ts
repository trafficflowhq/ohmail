/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import {
  DEFERRED_SHEET_ATTR,
  DEFERRED_URLS_ATTR,
  createProxiedImageQueue,
  type ResolveImage,
} from "../src/proxied-images.js";

describe("sheet revival", () => {
  it("a retry pass repaints the recovered sheet once, not once per url", async () => {
    vi.useFakeTimers();
    const data = new Map([
      ["/a", "data:image/png;base64,AA=="],
      ["/b", "data:image/png;base64,AQ=="],
    ]);
    let outcome: ResolveImage = () => Promise.resolve(null);
    const complete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete")!;
    const naturalWidth = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth")!;
    // Probes end at once, so no picture waits on jsdom's absent loader.
    Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, get: () => true });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 10 });
    const sheet = document.createElement("style");
    sheet.textContent = ".s0{background:none}.s1{background:none}";
    sheet.setAttribute(DEFERRED_SHEET_ATTR, '.s0{background:url("/a")}.s1{background:url("/b")}');
    sheet.setAttribute(DEFERRED_URLS_ATTR, JSON.stringify(["/a", "/b"]));
    const queue = createProxiedImageQueue(2);
    let spy: ReturnType<typeof vi.spyOn> | null = null;
    try {
      document.head.append(sheet);
      queue.admit(document, undefined, (address) => outcome(address));
      await vi.advanceTimersByTimeAsync(60);
      expect(sheet.textContent, "both failed urls end as none").toBe(".s0{background:none}.s1{background:none}");

      spy = vi.spyOn(sheet, "textContent", "set");
      outcome = (address) => Promise.resolve(data.get(address) ?? null);
      queue.retry(document);
      await vi.advanceTimersByTimeAsync(60);
      expect(spy.mock.calls.length, "one polling pass, one write").toBe(1);
      // The setter spy shadows the read-back, so the written value is checked here instead.
      expect(spy.mock.calls[0]![0], "the revived sheet keeps both pictures").toBe(
        '.s0{background:url("data:image/png;base64,AA==")}.s1{background:url("data:image/png;base64,AQ==")}',
      );
      expect(queue.inFlight()).toBe(0);
    } finally {
      queue.release(document);
      sheet.remove();
      spy?.mockRestore();
      Object.defineProperty(HTMLImageElement.prototype, "complete", complete);
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", naturalWidth);
      vi.useRealTimers();
    }
  });
});