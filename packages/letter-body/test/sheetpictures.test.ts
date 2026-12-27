/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import {
  DEFERRED_SHEET_ATTR,
  DEFERRED_URLS_ATTR,
  createProxiedImageQueue,
  type ResolveImage,
} from "../src/proxied-images.js";

describe("sheet pictures", () => {
  it("a whole sheet swaps in with one replace pass, whatever picture count it names", async () => {
    vi.useFakeTimers();
    const urls = ["/one", "/two", "/bad"];
    const data = new Map([
      ["/one", "data:image/png;base64,AA=="],
      ["/two", "data:image/png;base64,AQ=="],
    ]);
    const resolve: ResolveImage = (address) => Promise.resolve(data.get(address) ?? null);
    const complete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete")!;
    const naturalWidth = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "naturalWidth")!;
    // Probes end at once and always draw, so no picture waits on jsdom's absent loader.
    Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, get: () => true });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", { configurable: true, get: () => 10 });
    const sheet = document.createElement("style");
    sheet.textContent = ".p0{background:none}.p1{background:none}.p2{background:none}";
    sheet.setAttribute(DEFERRED_SHEET_ATTR, '.p0{background:url("/one")}.p1{background:url("/two")}.p2{background:url("/bad")}');
    sheet.setAttribute(DEFERRED_URLS_ATTR, JSON.stringify(urls));
    const queue = createProxiedImageQueue(4);
    const spy = vi.spyOn(String.prototype, "replaceAll");
    try {
      document.head.append(sheet);
      queue.admit(document, undefined, resolve);
      await vi.advanceTimersByTimeAsync(60);
      const wholeSheetPasses = spy.mock.calls.filter(
        (args) => args[0] === 'url("/one")' || args[0] === 'url("/two")',
      ).length;
      expect(wholeSheetPasses, "each successful url got its own pass over the sheet").toBe(0);
      expect(spy.mock.calls.some((args) => args[0] === 'url("/bad")'), "the failed url keeps its pass").toBe(true);
      expect(sheet.textContent, "the swapped-in sheet").toBe(
        '.p0{background:url("data:image/png;base64,AA==")}' +
          '.p1{background:url("data:image/png;base64,AQ==")}.p2{background:none}',
      );
    } finally {
      queue.release(document);
      sheet.remove();
      spy.mockRestore();
      Object.defineProperty(HTMLImageElement.prototype, "complete", complete);
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", naturalWidth);
      vi.useRealTimers();
    }
  });
});