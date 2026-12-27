/** @vitest-environment jsdom */
/**
 * A zero-height window or an unmounted card box shows nothing: the spy keeps the cursor and emits nothing,
 * and the measured range never counts a card whose box has no height.
 */
import { describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";

interface World {
  core: StreamScrollCore;
  change: ReturnType<typeof vi.fn>;
  setPortHeight(height: number): void;
  setCardBox(id: string, top: number, height: number): void;
}

function world(): World {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 2500 });
  let portHeight = 0;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, portHeight);
  const boxes = new Map<string, DOMRect>();
  for (const id of ["a", "b"]) {
    const c = document.createElement("div");
    c.className = "card";
    c.setAttribute("data-id", id);
    boxes.set(id, new DOMRect(0, 0, 200, 0));
    c.getBoundingClientRect = () => boxes.get(id)!;
    el.appendChild(c);
  }
  const change = vi.fn();
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: change,
  });
  core.el = el;
  return {
    core,
    change,
    setPortHeight(height: number) {
      portHeight = height;
    },
    setCardBox(id: string, top: number, height: number) {
      boxes.set(id, new DOMRect(0, top, 200, height));
    },
  };
}

describe("a hidden column does not switch to the last letter", () => {
  it("a spy at zero height keeps the cursor and emits nothing", () => {
    const w = world();
    w.core.cur = "a";
    w.core.spy();
    expect(w.core.cur).toBe("a");
    expect(w.change).not.toHaveBeenCalled();
    expect(w.core.owed).toBe(false);
  });

  it("measure counts a zero-height card box as off screen", () => {
    const w = world();
    w.setPortHeight(500);
    w.setCardBox("a", 0, 250);
    w.setCardBox("b", 250, 0);
    w.core.measure();
    expect(w.core.range).toEqual({ newestSeenId: "a", bottomVisibleId: "a" });
    w.setCardBox("b", 250, 80);
    w.core.measure();
    expect(w.core.range.bottomVisibleId).toBe("b");
  });
});
