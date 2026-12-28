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

/* One dated event on the first day shown, and two all-day columns hit at x = 100 and 200. */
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
  return result.current;
}

const pt = (type: string, x: number) =>
  Object.assign(new MouseEvent(type, { clientX: x, clientY: 50 }), {
    pointerId: 1,
    pointerType: "mouse",
  });

function pressDown(x: number) {
  const { drag, suppressClick } = setupDrag();
  const local = vi.fn();
  type Drag = Parameters<typeof drag>;
  const press = { button: 0, currentTarget: cells[0], target: cells[0], nativeEvent: pt("pointerdown", x) };
  act(() => drag(face as unknown as Drag[0], press as unknown as Drag[1], local));
  const opens = () => {
    const click = { detail: 1, target: cells[0], preventDefault: vi.fn(), stopPropagation: vi.fn() };
    suppressClick(click as unknown as Parameters<typeof suppressClick>[0]);
    return !click.stopPropagation.mock.calls.length;
  };
  return Object.assign(local, { opens });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "elementsFromPoint");
  view?.remove();
});

describe("Escape ends the press before the pointer moves", () => {
  it("cancels the move, so the release commits nothing", () => {
    const local = pressDown(100);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => document.dispatchEvent(event));
    const key = event.defaultPrevented;
    expect(key).toBe(true);
    act(() => document.dispatchEvent(pt("pointermove", 200)));
    expect(view?.querySelector('[data-drag="lifted"]')).toBe(null);
    act(() => document.dispatchEvent(pt("pointerup", 200)));
    expect(local).not.toHaveBeenCalled();
  });

  it("lets the release on the same event open nothing", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
    act(() => document.dispatchEvent(pt("pointerup", 100)));
    expect(local.opens()).toBe(false);
  });

  it("without Escape a plain press opens the event", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(pt("pointerup", 100)));
    expect(local.opens()).toBe(true);
  });

  it("without Escape the same press and release still move the event one day", () => {
    const local = pressDown(100);
    act(() => document.dispatchEvent(pt("pointermove", 200)));
    act(() => document.dispatchEvent(pt("pointerup", 200)));
    expect(local).toHaveBeenCalledTimes(1);
    expect(local).toHaveBeenCalledWith({ kind: "time", days: 1, minutes: 0 });
  });
});
