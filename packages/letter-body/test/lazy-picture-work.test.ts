/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { displayPictures } from "../src/display-pictures.js";

describe("one late picture load", () => {
  it("reads only the picture that finished, and nothing after cleanup", () => {
    vi.stubGlobal("createImageBitmap", () => {});
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    const div = document.createElement("div");
    const imgs: HTMLImageElement[] = [];
    for (const name of ["first", "second"]) {
      const img = document.createElement("img");
      Object.defineProperty(img, "loading", { value: "lazy" });
      Object.defineProperty(img, "complete", { value: true });
      imgs.push(img);
    }
    div.append(...imgs);
    const spies = imgs.map((img) => vi.spyOn(img, "getAttribute"));
    let cleanup: (() => void) | undefined;
    try {
      cleanup = displayPictures(div, () => undefined);
      spies.forEach((spy) => spy.mockClear());
      imgs[1]!.dispatchEvent(new Event("load"));
      expect(spies[1]).toHaveBeenCalledWith("src");
      expect(spies[0]).not.toHaveBeenCalled();

      cleanup!();
      spies.forEach((spy) => spy.mockClear());
      imgs[1]!.dispatchEvent(new Event("load"));
      expect(spies[1]).not.toHaveBeenCalled();
      expect(spies[0]).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});