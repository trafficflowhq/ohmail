/** @vitest-environment jsdom */
/**
 * The split notice's status name arrives with the title: while the title is kept from a screen reader the
 * status says nothing, and from the second frame on it says the title; a title that changes while the notice
 * stands is named at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

const queued = new Map<number, FrameRequestCallback>();
let nextHandle = 0;

function textWithoutHidden(node: Node): string {
  if (node instanceof Element && node.getAttribute("aria-hidden") === "true") return "";
  return Array.from(node.childNodes).map(textWithoutHidden).join("");
}

/** The name a reader gives the status: the labelled-by text when it points at one, the visible words otherwise. */
function sayName(node: HTMLElement): string {
  const ref = node.getAttribute("aria-labelledby");
  if (ref !== null) return document.getElementById(ref)?.textContent ?? "";
  return textWithoutHidden(node);
}

/** Runs the one queued frame, as the browser would hand it a numeric time. */
function oneFrame(): void {
  const first = queued.keys().next();
  if (first.done) throw new Error("no frame is queued");
  const run = queued.get(first.value);
  queued.delete(first.value);
  act(() => run?.(16));
}

describe("the split notice's status name arrives with the title", () => {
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

  it("holds the status nameless until the title is said, with the press available all the while", () => {
    const press = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="New version"
        compact="split"
        acts={[{ label: "Download", onPress: press }]}
      />,
    );
    const status = view.container.querySelector<HTMLElement>('[role="status"]')!;

    // Before any frame, and after the first: the title is kept from the reader, so the status has no name.
    expect(sayName(status)).toBe("");
    expect(view.getByRole("button", { name: "Download" }).tagName).toBe("BUTTON");
    oneFrame();
    expect(sayName(status)).toBe("");
    expect(view.getByRole("button", { name: "Download" }).tagName).toBe("BUTTON");
  });

  it("names the status after the second frame and names a new title at once", () => {
    const press = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="New version"
        compact="split"
        acts={[{ label: "Download", onPress: press }]}
      />,
    );
    const status = view.container.querySelector<HTMLElement>('[role="status"]')!;

    oneFrame();
    oneFrame();
    expect(sayName(status)).toBe("New version");

    view.rerender(
      <Notice place="bar" title="Ready" compact="split" acts={[{ label: "Download", onPress: press }]} />,
    );
    expect(sayName(status)).toBe("Ready");
  });
});
