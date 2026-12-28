/** @vitest-environment jsdom */
/**
 * A scrollbar drag during a distant jump takes over: the landing cancels and reports nothing.
 * Without the drag, the same flight ends on the fallback correction and reports once.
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
  el.scrollTo = (options?: ScrollToOptions) => {
    const behavior = options?.behavior ?? "auto";
    calls.push({ top: options?.top ?? 0, behavior });
    // Only an instant jump has moved the pane; a smooth request is still on its way.
    if (behavior === "instant") el.scrollTop = options?.top ?? 0;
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
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  return { core, calls, frames };
}

function drain(frames: Frame[], count: number): void {
  for (let i = 0; i < count && frames.length > 0; i += 1) frames.shift()?.(0);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a scrollbar drag takes over a distant jump", () => {
  it("cancels the flight and reports nothing when a drag moves the pane mid-air", () => {
    const { core, calls, frames } = world();
    let landed = 0;
    const bump = () => {
      landed += 1;
    };
    landOn(core, "a", bump, "center");
    expect(calls).toEqual([
      { top: 1040, behavior: "instant" },
      { top: 1290, behavior: "smooth" },
    ]);
    core.el!.scrollTop = 700;
    drain(frames, 12);
    expect.soft(core.el!.scrollTop).toBe(700);
    expect.soft(calls).toEqual([
      { top: 1040, behavior: "instant" },
      { top: 1290, behavior: "smooth" },
    ]);
    expect.soft(landed).toBe(0);
    expect(core.landing).toBe(false);
    expect(core.jump).toBeNull();
  });

  it("lands at the target and reports once when nothing interrupts", () => {
    const { core, calls, frames } = world();
    let landed = 0;
    const bump = () => {
      landed += 1;
    };
    landOn(core, "a", bump, "center");
    drain(frames, 12);
    expect.soft(calls).toEqual([
      { top: 1040, behavior: "instant" },
      { top: 1290, behavior: "smooth" },
      { top: 1290, behavior: "instant" },
    ]);
    expect.soft(core.el!.scrollTop).toBe(1290);
    expect.soft(landed).toBe(1);
  });
});
