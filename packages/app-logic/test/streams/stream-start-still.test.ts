/** @vitest-environment jsdom */
/**
 * Jumping to the top of a nearby card stays instant when motion is reduced, whether the
 * card wears the marker itself or the system asks for less motion. Nothing else changes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { landOn } from "../../src/streams/stream-scroll-land.js";

interface ScrollCall {
  top: number;
  behavior: ScrollBehavior;
}

function world(): { core: StreamScrollCore; calls: ScrollCall[] } {
  const calls: ScrollCall[] = [];
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 1800 });
  el.scrollTo = (options?: ScrollToOptions) => {
    calls.push({ top: options?.top ?? 0, behavior: options?.behavior ?? "auto" });
  };
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("data-id", "a");
  card.getBoundingClientRect = () => new DOMRect(0, 240, 200, 80);
  el.appendChild(card);
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: () => {},
  });
  core.el = el;
  return { core, calls };
}

/** The frames the landing would run are stubbed away: only the jump itself matters here. */
function stubFrames(): void {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
}

function fly(core: StreamScrollCore): void {
  landOn(core, "a");
  cancelAnimationFrame(core.anchor);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("landOn respects reduced motion", () => {
  it("jumps at once for a card marked for reduced motion when the system asks nothing", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    stubFrames();
    const { core, calls } = world();
    core.el?.setAttribute("data-rm", "1");
    fly(core);
    expect(calls).toEqual([{ top: 226, behavior: "instant" }]);
  });

  it("jumps at once when the system asks for reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    stubFrames();
    const { core, calls } = world();
    fly(core);
    expect(calls).toEqual([{ top: 226, behavior: "instant" }]);
  });

  it("still glides smoothly when neither the card nor the system asks for less motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    stubFrames();
    const { core, calls } = world();
    fly(core);
    expect(calls).toEqual([{ top: 226, behavior: "smooth" }]);
  });
});
