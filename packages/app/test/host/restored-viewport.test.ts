/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSignal } from "../../src/frame/feeds.js";
import { browserWindowFacts } from "../../src/host/browser/window-facts.js";

/** A tab restored after the phone rotated: the size changed while away and no resize arrived. */

let frame: HTMLIFrameElement | null = null;

function phoneFrame(width: number, height: number): Window {
  frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow!;
  Object.defineProperty(win, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(win, "innerHeight", { configurable: true, value: height });
  return win;
}

const turnBack = (win: Window, width: number, height: number): void => {
  Object.defineProperty(win, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(win, "innerHeight", { configurable: true, value: height });
};

const pageshow = (win: Window, persisted: boolean): void => {
  const realm = win.document.defaultView!;
  act(() => {
    realm.dispatchEvent(Object.assign(new realm.Event("pageshow"), { persisted }));
  });
};

afterEach(() => {
  cleanup();
  frame?.remove();
  frame = null;
});

describe("a restored window", () => {
  it("reads the new size when the page comes back with a persisted pageshow", () => {
    const win = phoneFrame(390, 844);
    const facts = browserWindowFacts(win);
    const { result } = renderHook(() => useSignal(facts));
    expect(result.current).toMatchObject({ width: 390, height: 844 });
    turnBack(win, 844, 390);
    pageshow(win, true);
    expect(result.current.width).toBe(844);
    expect(result.current.height).toBe(390);
  });

  it("stays quiet for a plain pageshow and for none after the lease ends", () => {
    const win = phoneFrame(390, 844);
    const facts = browserWindowFacts(win);
    const heard = vi.fn();
    const stop = facts.subscribe(heard);
    pageshow(win, false);
    expect(heard).not.toHaveBeenCalled();
    stop();
    pageshow(win, true);
    expect(heard).not.toHaveBeenCalled();
  });
});
