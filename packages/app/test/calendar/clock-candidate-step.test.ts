import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { timePickerHandlers } from "../../src/calendar/time-picker-handlers.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";

const draft: EventDraft = {
  title: "A",
  day: "2026-12-25",
  endDay: null,
  from: "09:00",
  to: "10:00",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

function press(key: "ArrowDown" | "ArrowUp" | "Enter", isComposing: boolean, to = draft.to) {
  const change = vi.fn<(edit: Partial<EventDraft>) => void>();
  const setMenu = vi.fn();
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key,
    nativeEvent: { isComposing },
    preventDefault,
    stopPropagation,
    currentTarget: {} as HTMLInputElement,
  } as unknown as KeyboardEvent<HTMLInputElement>;
  const anchor = { kind: "time", field: "to", anchor: {} as HTMLElement };
  timePickerHandlers({ ...draft, to }, "UTC", anchor, setMenu, change).timeKey("to", event);
  return { change, setMenu, preventDefault, stopPropagation };
}

describe("clock field keeps the time still while choosing a candidate", () => {
  it("ignores a composing arrow and enter", () => {
    const down = press("ArrowDown", true);
    expect(down.change).toHaveBeenCalledTimes(0);
    expect(down.setMenu).toHaveBeenCalledTimes(0);
    expect(down.preventDefault).toHaveBeenCalledTimes(0);
    expect(down.stopPropagation).toHaveBeenCalledTimes(0);
    const enter = press("Enter", true);
    expect(enter.change).toHaveBeenCalledTimes(0);
    expect(enter.setMenu).toHaveBeenCalledTimes(0);
    expect(enter.preventDefault).toHaveBeenCalledTimes(0);
    expect(enter.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("steps the end to 10:15 and consumes the key when not composing", () => {
    const { change, setMenu, preventDefault, stopPropagation } = press("ArrowDown", false);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change.mock.calls[0]![0].to).toBe("10:15");
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(setMenu).toHaveBeenCalledTimes(0);
  });

  it.each(["13:3", "25:00", ""])("makes no time of %j, and keeps the key from what lies around", (to) => {
    for (const key of ["ArrowDown", "ArrowUp"] as const) {
      const { change, setMenu, preventDefault, stopPropagation } = press(key, false, to);
      expect(change).toHaveBeenCalledTimes(0);
      expect(setMenu).toHaveBeenCalledTimes(0);
      expect(preventDefault).toHaveBeenCalledTimes(1);
      expect(stopPropagation).toHaveBeenCalledTimes(1);
    }
  });
});
