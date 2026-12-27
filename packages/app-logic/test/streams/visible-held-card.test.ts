/** @vitest-environment jsdom */
/**
 * After a fast scroll the mounted card sits above the window and the spy's reading is owed. Once the window
 * catches up and the held card stands in the port, that owed reading settles and the card may take keys.
 */
import { describe, expect, it } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";

interface World {
  core: StreamScrollCore;
  setCardTop(top: number): void;
  setPortHeight(height: number): void;
}

function world(): World {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 2500 });
  let portHeight = 500;
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, portHeight);
  let cardTop = -200;
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("data-id", "a");
  card.getBoundingClientRect = () => new DOMRect(0, cardTop, 200, 80);
  el.appendChild(card);
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: () => {},
  });
  core.el = el;
  return {
    core,
    setCardTop(top: number) {
      cardTop = top;
    },
    setPortHeight(height: number) {
      portHeight = height;
    },
  };
}

describe("the selected card takes keys once the window catches up", () => {
  it("a held card that appears in the port settles the owed reading", () => {
    const w = world();
    w.core.spy();
    expect(w.core.owed).toBe(true);
    expect(w.core.settledInReadView("a")).toBe(false);
    w.setCardTop(20);
    w.core.pin("a");
    w.core.spy();
    expect(w.core.cur).toBe("a");
    expect(w.core.owed).toBe(false);
    expect(w.core.settledInReadView("a")).toBe(true);
  });

  it("a port without layout keeps the reading owed", () => {
    const w = world();
    w.core.spy();
    expect(w.core.owed).toBe(true);
    w.setPortHeight(0);
    w.core.pin("a");
    w.core.spy();
    expect(w.core.owed).toBe(true);
    expect(w.core.settledInReadView("a")).toBe(false);
  });
});
