/** @vitest-environment jsdom */
/**
 * The jump deadline lives on the monotonic clock: a wall-clock correction must not end
 * the landing's protection early, nor keep it alive past its flight.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { landOn } from "../../src/streams/stream-scroll-land.js";

let wallNow = 100000;
let perfNow = 0;

function world(): { core: StreamScrollCore; changes: string[] } {
  wallNow = 100000;
  perfNow = 0;
  const changes: string[] = [];
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 500 });
  Object.defineProperty(el, "scrollHeight", { value: 1800 });
  el.scrollTo = () => {};
  el.getBoundingClientRect = () => new DOMRect(0, 0, 200, 500);
  const card = (id: string, y: number): HTMLElement => {
    const node = document.createElement("div");
    node.className = "card";
    node.setAttribute("data-id", id);
    node.getBoundingClientRect = () => new DOMRect(0, y, 200, 80);
    el.appendChild(node);
    return node;
  };
  card("a", 0);
  card("b", 680);
  const core = new StreamScrollCore({
    card: { base: "card", attr: "data-id", pending: "pending" },
    onCurrentChange: (id) => changes.push(id),
  });
  core.el = el;
  return { core, changes };
}

/** The frames the landing would run are stubbed away: only the jump itself matters here. */
function stubFrames(): void {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
}

function clocks(): void {
  vi.spyOn(Date, "now").mockImplementation(() => wallNow);
  vi.spyOn(performance, "now").mockImplementation(() => perfNow);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the jump deadline survives clock corrections", () => {
  it("holds the chosen letter when the wall clock jumps forward", () => {
    stubFrames();
    clocks();
    const { core, changes } = world();
    landOn(core, "b");
    wallNow += 5000;
    perfNow += 20;
    core.spy();
    expect(core.cur).toBe("b");
    expect(changes).toEqual([]);
  });

  it("lets the protection end when the monotonic clock passes the deadline", () => {
    stubFrames();
    clocks();
    const { core } = world();
    landOn(core, "b");
    wallNow -= 5000;
    perfNow += 1600;
    core.spy();
    expect(core.cur).toBe("a");
    expect(core.jump).toBeNull();
  });

  it("holds the chosen letter while both clocks advance", () => {
    stubFrames();
    clocks();
    const { core, changes } = world();
    landOn(core, "b");
    wallNow += 20;
    perfNow += 20;
    core.spy();
    expect(core.cur).toBe("b");
    expect(changes).toEqual([]);
  });
});
