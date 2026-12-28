/** @vitest-environment jsdom */
/**
 * A folded card that still fits between the top and the reserved action bar keeps its whole body above the bar:
 * the room check must accept a nonnegative remainder, not one that must also clear the lead.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { landOn } from "../../src/streams/stream-scroll-land.js";

interface ScrollCall {
  top: number;
  behavior: ScrollBehavior;
}

type Frame = (time: number) => void;

function world(height: number): {
  core: StreamScrollCore;
  calls: ScrollCall[];
  frames: Frame[];
  bottom: () => number;
} {
  const calls: ScrollCall[] = [];
  const frames: Frame[] = [];
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 2400 });
  el.setAttribute("data-rm", "1");
  el.style.paddingBottom = "80px";
  el.scrollTo = (options?: ScrollToOptions) => {
    calls.push({ top: options?.top ?? 0, behavior: options?.behavior ?? "auto" });
    el.scrollTop = options?.top ?? 0;
  };
  const wrap = document.createElement("div");
  wrap.setAttribute("data-folded", "");
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("data-id", "a");
  card.getBoundingClientRect = () => new DOMRect(0, 750 - el.scrollTop, 200, height);
  wrap.appendChild(card);
  el.appendChild(wrap);
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: () => {},
  });
  core.el = el;
  vi.stubGlobal("requestAnimationFrame", (cb: Frame) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return { core, calls, frames, bottom: () => card.getBoundingClientRect().bottom };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a folded card that just fits", () => {
  it("stays whole above the reserved foot at both fitting heights", () => {
    const taller = world(420);
    landOn(taller.core, "a", undefined, "center");
    expect(taller.core.el!.scrollTop).toBe(750);
    expect(taller.calls[0]).toEqual({ top: 750, behavior: "instant" });
    expect(taller.bottom()).toBe(420);

    const shorter = world(407);
    landOn(shorter.core, "a", undefined, "center");
    expect(shorter.core.el!.scrollTop).toBe(737);
    expect(shorter.calls[0]).toEqual({ top: 737, behavior: "instant" });
    expect(shorter.bottom()).toBe(420);
  });

  it("lands one step lower when the card is one pixel shorter", () => {
    const w = world(406);
    landOn(w.core, "a", undefined, "center");
    expect(w.core.el!.scrollTop).toBe(736);
    expect(w.bottom()).toBe(420);
  });
});
