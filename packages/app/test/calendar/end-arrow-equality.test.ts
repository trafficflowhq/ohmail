import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { timePickerHandlers } from "../../src/calendar/time-picker-handlers.js";
import { draftTimes, type EventDraft } from "../../src/calendar/event-draft.js";

const base: EventDraft = {
  title: "A",
  day: "2026-12-25",
  endDay: null,
  from: "09:00",
  to: "09:15",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

function pressEnd(draft: EventDraft, key: "ArrowUp" | "ArrowDown") {
  const change = vi.fn<(edit: Partial<EventDraft>) => void>();
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const event = {
    key,
    preventDefault,
    stopPropagation,
    currentTarget: {} as HTMLInputElement,
  } as unknown as KeyboardEvent<HTMLInputElement>;
  timePickerHandlers(draft, "UTC", null, vi.fn(), change).timeKey("to", event);
  expect(preventDefault).toHaveBeenCalledTimes(1);
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenCalledTimes(1);
  return { ...draft, ...change.mock.calls[0]![0] };
}

describe("end arrow at the start clock", () => {
  it("steps past the equal start when the end day is the same explicit day", () => {
    const merged = pressEnd({ ...base, endDay: "2026-12-25" }, "ArrowUp");
    expect(merged.to).toBe("08:45");
    expect(merged.endDay).toBeNull();
    expect(draftTimes(merged, "UTC").minutes).toBe(1425);
  });

  it("steps past the equal start when the end day is missing", () => {
    const merged = pressEnd(base, "ArrowUp");
    expect(merged.to).toBe("08:45");
    expect(merged.endDay).toBeNull();
    expect(draftTimes(merged, "UTC").minutes).toBe(1425);
  });

  it("keeps an explicit later end day at the equal start clock", () => {
    const merged = pressEnd({ ...base, endDay: "2026-12-26" }, "ArrowUp");
    expect(merged.to).toBe("09:00");
    expect(merged.endDay).toBe("2026-12-26");
    expect(draftTimes(merged, "UTC").minutes).toBe(1440);
  });

  it("steps past the equal start downward", () => {
    const merged = pressEnd({ ...base, to: "08:45" }, "ArrowDown");
    expect(merged.to).toBe("09:15");
    expect(draftTimes(merged, "UTC").minutes).toBe(15);
  });
});
