/** @vitest-environment jsdom */
import { Blob as NodeBlob } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { displayPictures } from "../src/display-pictures.js";
const fixture = new NodeBlob([new Uint8Array([255, 216])], { type: "image/jpeg" });

describe("an inline picture after the sender changes its fit", () => {
  it("keeps the screen copy while the fit stays fill", async () => {
    vi.useFakeTimers();
    const { img, bitmap, fireResize, close } = open();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(img.hasAttribute("data-ohmail-screen")).toBe(true);
      expect(img.style.getPropertyValue("--ohmail-picture")).toContain("blob:small");
      fireResize();
      await vi.advanceTimersByTimeAsync(150);
      expect(img.hasAttribute("data-ohmail-screen")).toBe(true);
      expect(bitmap).toHaveBeenCalledTimes(1);
    } finally {
      await close();
    }
  });

  it("lets the picture fall back when the sender switches to contain", async () => {
    vi.useFakeTimers();
    const { img, revoke, fireResize, close } = open();
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(img.hasAttribute("data-ohmail-screen")).toBe(true);
      img.style.objectFit = "contain";
      fireResize();
      await vi.advanceTimersByTimeAsync(150);
      expect(img.hasAttribute("data-ohmail-screen")).toBe(false);
      expect(img.style.getPropertyValue("--ohmail-picture")).toBe("");
      expect(img.getAttribute("src")).toBe("blob:photo");
      expect(revoke).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith("blob:small");
    } finally {
      await close();
    }
  });
});

function open() {
  let fireResize = () => {};
  const bitmap = vi.fn(() => Promise.resolve({ close() {} }));
  const revoke = vi.fn();
  class StubURL extends URL {
    static override createObjectURL() {
      return "blob:small";
    }
    static override revokeObjectURL = revoke;
  }
  vi.stubGlobal("URL", StubURL);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) {
      fireResize = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("createImageBitmap", bitmap);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    { drawImage: () => {} } as unknown as CanvasRenderingContext2D,
  );
  const pass = (done: unknown) => (done as (blob: NodeBlob | null) => void)?.(fixture);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(pass);
  const div = document.createElement("div");
  Object.defineProperty(div, "clientWidth", { value: 360 });
  const img = document.createElement("img");
  Object.defineProperties(img, {
    complete: { value: true },
    clientWidth: { value: 300 },
    naturalWidth: { value: 1200 },
    naturalHeight: { value: 600 },
  });
  img.setAttribute("src", "blob:photo");
  img.style.backgroundImage = "none";
  img.style.objectFit = "fill";
  div.append(img);
  document.body.append(div);
  const cleanup = displayPictures(div, () => fixture);
  return {
    img,
    bitmap,
    revoke,
    fireResize: () => fireResize(),
    async close() {
      cleanup?.();
      div.remove();
      await vi.advanceTimersByTimeAsync(0);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    },
  };
}