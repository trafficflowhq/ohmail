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
type DragFn = ReturnType<typeof setupDrag>;
const face = {
  id: "x",
  start: { kind: "date", year: 2026, month: 12, day: 1 },
  end: { kind: "date", year: 2026, month: 12, day: 2 },
};

let view: HTMLElement | undefined, cells: HTMLElement[];
function setupDrag() {
  view = document.createElement("div");
  view.className = "cal-body-view";
  cells = ["2026-12-01", "2026-12-02"].map((day) => {
    const cell = document.createElement("div");
    cell.dataset.calDropKind = "all-day";
    cell.dataset.calDropDay = day;
    view?.append(cell);
    return cell;
  });
  document.body.append(view);
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: (x: number) => (x === 100 || x === 200 ? [cells[(x - 100) / 100]] : []),
  });
  const { result } = renderHook(() =>
    useEventDrag({} as Hook[0], {} as Hook[1], "week", "UTC", readerZones(), "2026-12-01"),
  );
  return result.current.drag;
}

const pointer = (type: string, x: number, id: number, primary: boolean) =>
  Object.assign(new MouseEvent(type, { clientX: x, clientY: 50, bubbles: true }), {
    pointerId: id,
    pointerType: "touch",
    isPrimary: primary,
  });

function press(drag: DragFn, cell: HTMLElement, x: number, id: number, primary: boolean) {
  const local = vi.fn();
  const ev = {
    button: 0,
    pointerType: "touch",
    isPrimary: primary,
    currentTarget: cell,
    target: cell,
    nativeEvent: pointer("pointerdown", x, id, primary),
  };
  act(() => drag(face as never, ev as never, local));
  return local;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "elementsFromPoint");
  view?.remove();
});

describe("two fingers cannot move an appointment", () => {
  it("a second finger on another cell cancels the first touch drag", () => {
    vi.useFakeTimers();
    const drag = setupDrag();
    const first = press(drag, cells[0], 100, 1, true);
    act(() => document.dispatchEvent(pointer("pointerdown", 200, 2, false)));
    act(() => press(drag, cells[1], 200, 2, false));
    act(() => vi.advanceTimersByTime(421));
    expect([cells[0].dataset.drag, cells[1].dataset.drag]).toEqual([undefined, undefined]);
    expect(document.querySelector("[data-cal-range-held]")).toBeNull();
    act(() => document.dispatchEvent(pointer("pointermove", 200, 1, true)));
    act(() => document.dispatchEvent(pointer("pointerup", 200, 1, true)));
    act(() => document.dispatchEvent(pointer("pointermove", 100, 2, false)));
    act(() => document.dispatchEvent(pointer("pointerup", 100, 2, false)));
    expect(first).not.toHaveBeenCalled();
  });

  it("one lone finger still moves the event one day on release", () => {
    vi.useFakeTimers();
    const drag = setupDrag();
    const only = press(drag, cells[0], 100, 1, true);
    act(() => vi.advanceTimersByTime(421));
    act(() => document.dispatchEvent(pointer("pointermove", 200, 1, true)));
    act(() => document.dispatchEvent(pointer("pointerup", 200, 1, true)));
    expect(only).toHaveBeenCalledTimes(1);
    expect(only).toHaveBeenCalledWith({ kind: "time", days: 1, minutes: 0 });
  });
});
