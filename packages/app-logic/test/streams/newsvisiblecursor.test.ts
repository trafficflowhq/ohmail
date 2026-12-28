/** @vitest-environment jsdom */
/**
 * A collapsed card cannot hold the cursor: the spy picks only cards that overlap the window, both in the
 * reading-line walk and in the end pin, and a held collapsed card loses the pin.
 */
import { describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";

interface World {
  core: StreamScrollCore;
  change: ReturnType<typeof vi.fn>;
  seen: string[];
  setCardBox(id: string, top: number, height: number): void;
}

function world(scrollTop: number, rects: [string, number, number][]): World {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 700 });
  el.scrollTop = scrollTop;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 500);
  const boxes = new Map<string, DOMRect>();
  const seen: string[] = [];
  const change = vi.fn((id: string) => seen.push(id));
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: (id: string) => {
      change(id);
    },
  });
  core.el = el;
  for (const [id, top, height] of rects) {
    const c = document.createElement("div");
    c.className = "card";
    c.setAttribute("data-id", id);
    boxes.set(id, new DOMRect(0, top, 200, height));
    c.getBoundingClientRect = () => boxes.get(id)!;
    el.appendChild(c);
  }
  return {
    core,
    change,
    seen,
    setCardBox(id: string, top: number, height: number) {
      boxes.set(id, new DOMRect(0, top, 200, height));
    },
  };
}

describe("news navigation stays on a visible card when another collapses", () => {
  it("a held collapsed card loses the pin and the walk picks the next visible card", () => {
    const w = world(80, [
      ["a", -40, 90],
      ["b", 50, 0],
      ["c", 50, 370],
    ]);
    w.core.held = "b";
    w.core.measure();
    w.core.spy();
    expect(w.core.held).toBe(null);
    expect(w.core.cur).toBe("c");
    expect(w.core.owed).toBe(false);
    expect(w.change).toHaveBeenCalledTimes(1);
    expect(w.seen).toEqual(["c"]);
  });

  it("the end pin walks back to the last visible card while the tail is collapsed", () => {
    const w = world(200, [
      ["a", -40, 480],
      ["b", 440, 0],
    ]);
    w.core.spy();
    expect(w.core.cur).toBe("a");
    expect(w.core.owed).toBe(false);
    w.setCardBox("b", 440, 60);
    w.core.spy();
    expect(w.core.cur).toBe("b");
  });
});
