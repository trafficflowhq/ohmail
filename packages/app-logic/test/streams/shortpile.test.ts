/** @vitest-environment jsdom */
/**
 * A pile that fits the pane (or one pixel over) must not let the end shortcut pin the last card while
 * scrollTop is still zero; the reading-line walk decides there.
 */
import { describe, expect, it } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";

interface World {
  core: StreamScrollCore;
  seen: string[];
}

function world(scrollHeight: number, scrollTop: number, rectA: DOMRect, rectB: DOMRect): World {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight });
  el.scrollTop = scrollTop;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 500);
  const seen: string[] = [];
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: (id: string) => {
      seen.push(id);
    },
  });
  core.el = el;
  const rects: [string, DOMRect][] = [
    ["a", rectA],
    ["b", rectB],
  ];
  for (const [id, rect] of rects) {
    const card = document.createElement("div");
    card.className = "card";
    card.setAttribute("data-id", id);
    card.getBoundingClientRect = () => rect;
    el.appendChild(card);
  }
  return { core, seen };
}

describe("the end shortcut only fires once the pile is really scrolled", () => {
  it("a pile that fits stays on the first card at scrollTop zero", () => {
    for (const scrollHeight of [500, 501]) {
      const w = world(scrollHeight, 0, new DOMRect(0, 0, 200, 160), new DOMRect(0, 180, 200, 160));
      w.core.spy();
      expect(w.core.cur).toBe("a");
      expect(w.seen[0]).toBe("a");
    }
  });

  it("a scrolled pile near its end still pins the last card", () => {
    const w = world(700, 200, new DOMRect(0, -200, 200, 360), new DOMRect(0, 180, 200, 320));
    w.core.spy();
    expect(w.core.cur).toBe("b");
    expect(w.seen[0]).toBe("b");
  });
});
