/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { scrollDrag } from "../../src/calendar/calendar-drag-target.js";

const point = (x: number): PointerEvent => ({ clientX: x, clientY: 100 }) as PointerEvent;

function setup() {
  const view = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.setAttribute("data-today-scroll", "");
  const column = document.createElement("div");
  column.setAttribute("data-cal-drop-kind", "time");
  scroller.append(column);
  view.append(scroller);
  const box = (left: number, top: number, width: number, height: number): DOMRect => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, width, height }),
  });
  scroller.getBoundingClientRect = () => box(0, 0, 400, 400);
  column.getBoundingClientRect = () => box(0, 0, 400, 400);
  const queue: { id: number; run: (now: number) => void }[] = [];
  const win = view.ownerDocument.defaultView;
  if (!win) throw new Error("no window");
  let nextId = 1;
  win.requestAnimationFrame = (run) => {
    const id = nextId++;
    queue.push({ id, run });
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const at = queue.findIndex((entry) => entry.id === id);
    if (at >= 0) queue.splice(at, 1);
  };
  const flush = (now: number) => {
    for (const entry of queue.splice(0)) entry.run(now);
  };
  return { view, flush };
}

describe("waiting at the edge of the day columns", () => {
  it("the wait starts over when the pointer crosses to the other edge", () => {
    const { view, flush } = setup();
    const steps: number[] = [];
    const refresh = vi.fn();
    const drag = scrollDrag(view, "time", refresh, (side) => steps.push(side));
    drag.move(point(5));
    flush(0);
    drag.move(point(395));
    flush(540);
    flush(550);
    flush(1089);
    expect(steps).toEqual([]);
    flush(1090);
    expect(steps).toEqual([1]);
    flush(1090);
    expect(steps).toEqual([1]);
    expect(refresh).toHaveBeenCalled();
  });

  it("a held edge keeps stepping and the stop ends them", () => {
    const { view, flush } = setup();
    const steps: number[] = [];
    const drag = scrollDrag(
      view,
      "time",
      () => {},
      (side) => steps.push(side),
    );
    drag.move(point(5));
    flush(0);
    drag.move(point(395));
    flush(540);
    flush(1090);
    flush(1640);
    expect(steps).toEqual([1, 1]);
    drag.move(point(200));
    flush(1700);
    drag.move(point(5));
    flush(1750);
    flush(2299);
    expect(steps).toEqual([1, 1]);
    flush(2300);
    expect(steps).toEqual([1, 1, -1]);
    drag.stop();
    flush(2900);
    flush(3500);
    expect(steps).toEqual([1, 1, -1]);
  });
});
