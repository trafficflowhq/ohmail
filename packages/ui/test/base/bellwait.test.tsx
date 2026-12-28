/** @vitest-environment jsdom */
/**
 * The split notice's ring stays out of a screen reader until its words are said: while the title is kept from
 * the reader the progressbar is not there for it, and from the second frame on the ring carries its name and value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Notice } from "../../src/base/Feedback/Notice.js";

const queued = new Map<number, FrameRequestCallback>();
let nextHandle = 0;

/** Runs the one queued frame, as the browser would hand it a numeric time. */
function oneFrame(): void {
  const first = queued.keys().next();
  if (first.done) throw new Error("no frame is queued");
  const run = queued.get(first.value);
  queued.delete(first.value);
  act(() => run?.(16));
}

describe("the update ring waits for its words", () => {
  beforeEach(() => {
    queued.clear();
    nextHandle = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      nextHandle += 1;
      queued.set(nextHandle, cb);
      return nextHandle;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      queued.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps the ring out of the reader until the title is said", () => {
    const view = render(<Notice place="rail" title="Downloading" compact="split" progressPercent={42} />);

    // Before any frame, and after the first: the title is kept, so the ring is not for the reader yet.
    expect(view.queryByRole("progressbar")).toBeNull();
    oneFrame();
    expect(view.queryByRole("progressbar")).toBeNull();

    oneFrame();
    const ring = view.getByRole("progressbar", { name: "Downloading" });
    expect(ring.getAttribute("aria-valuenow")).toBe("42");
  });

  it("names an unknown progress right away", () => {
    const view = render(<Notice place="rail" title="Downloading" compact="split" progressPercent={42} />);
    oneFrame();
    oneFrame();

    view.rerender(<Notice place="rail" title="Checking" compact="split" progressPercent={null} />);
    const ring = view.getByRole("progressbar", { name: "Checking" });
    expect(ring.getAttribute("aria-valuenow")).toBeNull();
  });
});
