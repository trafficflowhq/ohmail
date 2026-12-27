/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { useEventDrag } from "../../src/calendar/use-event-drag.js";

vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
}));
vi.mock("../../src/calendar/event-words.js", () => ({
  calendarInterval: () => "Lunch",
}));

type Hook = Parameters<typeof useEventDrag>;

/* One dated event on the first day shown, and three all-day columns hit at x = 100, 200, 300. */
const face = {
  id: "x",
  title: "Lunch",
  tone: "neutral",
  start: { kind: "date", year: 2026, month: 12, day: 1 },
  end: { kind: "date", year: 2026, month: 12, day: 2 },
};

let view: HTMLElement | undefined;
let cells: HTMLElement[];

function setupDrag() {
  view = document.createElement("div");
  view.className = "cal-body-view";
  cells = ["2026-12-01", "2026-12-02", "2026-12-03"].map((day) => {
    const cell = document.createElement("div");
    cell.dataset.calDropKind = "all-day";
    cell.dataset.calDropDay = day;
    view?.append(cell);
    return cell;
  });
  document.body.append(view);
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: (x: number) => (x === 100 || x === 200 || x === 300 ? [cells[(x - 100) / 100]] : []),
  });
  const { result } = renderHook(() =>
    useEventDrag({} as Hook[0], {} as Hook[1], "week", "UTC", readerZones(), "2026-12-01"),
  );
  return result.current.drag;
}

const pt = (type: string, x: number) =>
  Object.assign(new MouseEvent(type, { clientX: x, clientY: 50 }), {
    pointerId: 1,
    pointerType: "mouse",
  });

function pressDown(x: number) {
  const drag = setupDrag();
  const local = vi.fn();
  type Drag = Parameters<typeof drag>;
  const press = { button: 0, currentTarget: cells[0], target: cells[0], nativeEvent: pt("pointerdown", x) };
  act(() => drag(face as unknown as Drag[0], press as unknown as Drag[1], local));
  return local;
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "elementsFromPoint");
  view?.remove();
});

describe("a release saves the day that was shown", () => {
  it("though the pointer stands on another by then, without a movement in between", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(pt("pointermove", 200)));
    act(() => document.dispatchEvent(pt("pointerup", 300)));
    expect(local).toHaveBeenCalledTimes(1);
    expect(local).toHaveBeenCalledWith({ kind: "time", days: 1, minutes: 0 });
  });

  it("and nothing where the pointer was shown back on its own day", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(pt("pointermove", 200)));
    act(() => document.dispatchEvent(pt("pointermove", 100)));
    act(() => document.dispatchEvent(pt("pointerup", 100)));
    expect(local).not.toHaveBeenCalled();
  });

  it("stays a cancellation when the pointer leaves every column", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(pt("pointermove", 200)));
    act(() => document.dispatchEvent(pt("pointerup", 400)));
    expect(local).not.toHaveBeenCalled();
  });
});
