/** @vitest-environment jsdom */
/**
 * A wheel scroll during a distant jump takes over: the landing cancels and reports nothing.
 * Without a hand's scroll, the same flight still lands and reports.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { landOn } from "../../src/streams/stream-scroll-land.js";

interface ScrollCall {
  top: number;
  behavior: ScrollBehavior;
}

type Frame = (time: number) => void;

function world(): { core: StreamScrollCore; calls: ScrollCall[]; frames: Frame[] } {
  const calls: ScrollCall[] = [];
  const frames: Frame[] = [];
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 2500 });
  el.setAttribute("data-rm", "1");
  el.scrollTo = (options?: ScrollToOptions) => {
    calls.push({ top: options?.top ?? 0, behavior: options?.behavior ?? "auto" });
    el.scrollTop = options?.top ?? 0;
  };
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("data-id", "a");
  card.getBoundingClientRect = () => new DOMRect(0, 1500 - el.scrollTop, 200, 80);
  el.appendChild(card);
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
  return { core, calls, frames };
}

function drain(frames: Frame[], count: number): void {
  for (let i = 0; i < count && frames.length > 0; i += 1) frames.shift()?.(0);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a wheel scroll takes over a distant jump", () => {
  it("cancels the flight and reports nothing when a hand scrolls mid-air", () => {
    const { core, calls, frames } = world();
    let landed = 0;
    landOn(core, "a", () => {
      landed += 1;
    });
    expect(calls).toEqual([{ top: 1486, behavior: "instant" }]);
    core.ownHands += 1;
    core.el!.scrollTop = 1606;
    drain(frames, 5);
    expect.soft(core.el!.scrollTop).toBe(1606);
    expect.soft(calls).toEqual([{ top: 1486, behavior: "instant" }]);
    expect.soft(landed).toBe(0);
    expect(core.landing).toBe(false);
    expect(core.jump).toBeNull();
  });

  it("lands at the target and reports once when nothing interrupts", () => {
    const { core, calls, frames } = world();
    let landed = 0;
    landOn(core, "a", () => {
      landed += 1;
    });
    drain(frames, 3);
    expect(calls).toEqual([{ top: 1486, behavior: "instant" }]);
    expect(landed).toBe(1);
  });
});
