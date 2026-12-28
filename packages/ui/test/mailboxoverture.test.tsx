/** @vitest-environment jsdom */
/**
 * The web opening failure: the words stay drawn but are kept from a screen reader for two frames, so a change
 * inside the standing region is what the reader hears; a label that changes while the page stands is said at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Opening } from "../src/base/Pages/Opening.js";

const queued = new Map<number, FrameRequestCallback>();
let nextHandle = 0;

function textWithoutHidden(node: Node): string {
  if (node instanceof Element && node.getAttribute("aria-hidden") === "true") return "";
  return Array.from(node.childNodes).map(textWithoutHidden).join("");
}

/** The words a reader gets from the status: its text minus anything hidden from a screen reader. */
function sayText(status: HTMLElement): string {
  const clone = status.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("[aria-hidden=true]").forEach((child) => child.remove());
  return clone.textContent ?? "";
}

/** Runs the one queued frame, as the browser would hand it a numeric time. */
function oneFrame(): void {
  const first = queued.keys().next();
  if (first.done) throw new Error("no frame is queued");
  const run = queued.get(first.value);
  queued.delete(first.value);
  act(() => run?.(16));
}

describe("the web opening failure is announced when reload appears", () => {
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

  it("holds the words from the reader for two frames while the text stays and reload stays reachable", () => {
    const view = render(<Opening kind="web" label="Could not load" action={<button>Reload</button>} />);
    const status = view.container.querySelector<HTMLElement>('[role="status"]')!;

    // The words are drawn from the first render, but hidden until the region has stood two frames.
    expect(status.textContent).toBe("Could not load");
    expect(sayText(status)).toBe("");
    expect(view.getByRole("button", { name: "Reload" }).tagName).toBe("BUTTON");
    oneFrame();
    expect(sayText(status)).toBe("");
    expect(view.getByRole("button", { name: "Reload" }).tagName).toBe("BUTTON");
    oneFrame();
    expect(sayText(status)).toBe("Could not load");
  });

  it("names a new label at once on the same standing status", () => {
    const view = render(<Opening kind="web" label="Could not load" action={<button>Reload</button>} />);
    const status = view.container.querySelector<HTMLElement>('[role="status"]')!;
    oneFrame();
    oneFrame();
    expect(sayText(status)).toBe("Could not load");

    view.rerender(<Opening kind="web" label="Opening again" action={<button>Reload</button>} />);
    expect(sayText(status)).toBe("Opening again");
  });
});
