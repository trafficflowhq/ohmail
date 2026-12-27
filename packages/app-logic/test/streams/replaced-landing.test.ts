/** @vitest-environment jsdom */
/**
 * A replacement pin supersedes an old jump's destination: the flight cancels and reports nothing.
 * With the pin left in place, the same flight corrects the shift and lands.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { landOn } from "../../src/streams/stream-scroll-land.js";

interface ScrollCall {
  top: number;
  behavior: ScrollBehavior;
}

type Frame = (time: number) => void;

function world(): {
  core: StreamScrollCore;
  calls: ScrollCall[];
  frames: Frame[];
  move: (id: string, y: number) => void;
} {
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
  const tops = new Map<string, number>([
    ["a", 1500],
    ["b", 1600],
  ]);
  for (const id of ["a", "b"]) {
    const card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-id", id);
    card.getBoundingClientRect = () => new DOMRect(0, (tops.get(id) ?? 0) - el.scrollTop, 200, 80);
    el.appendChild(card);
  }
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
  return { core, calls, frames, move: (id, y) => tops.set(id, y) };
}

function drain(frames: Frame[], count: number): void {
  for (let i = 0; i < count && frames.length > 0; i += 1) frames.shift()?.(0);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a replacement pin takes over the jump", () => {
  it("cancels the old flight when a fresh pin replaces its destination", () => {
    const { core, frames, move } = world();
    let landed = 0;
    landOn(core, "a", () => {
      landed += 1;
    });
    expect(core.el!.scrollTop).toBe(1486);
    core.pin("b");
    move("a", 1560);
    drain(frames, 5);
    expect.soft(core.el!.scrollTop).toBe(1486);
    expect.soft(landed).toBe(0);
    expect.soft(core.cur).toBe("b");
    expect.soft(core.landing).toBe(false);
    expect(core.jump).toBeNull();
  });

  it("lands and reports once when the pin stays", () => {
    const { core, frames, move } = world();
    let landed = 0;
    landOn(core, "a", () => {
      landed += 1;
    });
    move("a", 1560);
    drain(frames, 5);
    expect(core.el!.scrollTop).toBe(1546);
    expect(landed).toBe(1);
  });
});
