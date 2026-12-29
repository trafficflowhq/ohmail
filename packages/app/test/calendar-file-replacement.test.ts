/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCalendarFileOpen } from "../src/frame/calendar-file-open.js";

vi.mock("@ohmail/app-logic/calendar", () => ({
  ICS_PARSE_MAX_CHARS: 1000,
  clockOf: vi.fn(() => "12:00"),
  parseIcsEvents: vi.fn((text: string) =>
    text.startsWith("BEGIN:VCALENDAR") ? [] : text.split(",").map((summary) => ({ summary, start: {} })),
  ),
  viewOnlyOf: vi.fn(() => false),
}));

vi.mock("../src/frame/calendar-file.js", () => ({
  calendarFileDay: vi.fn(() => "2026-12-08"),
  calendarFileSeed: vi.fn((event: { summary: string }) => ({ title: event.summary })),
}));

afterEach(cleanup);

type Args = Parameters<typeof useCalendarFileOpen>;

function render(go: ReturnType<typeof vi.fn>) {
  const host = {
    engine: {
      store: { entries: (name: string) => (name === "calendar" ? [{ entity: { shown: true } }] : []) },
    },
  };
  const seed = { current: null };
  const slot = { report: vi.fn() };
  const args = [host, {}, { go }, seed, slot, (key: string) => key] as unknown as Args;
  const view = renderHook(() => useCalendarFileOpen(...args));
  return { seed, slot, ...view };
}
function dropFile(detail: string) {
  act(() => globalThis.dispatchEvent(new CustomEvent("ohmail:calendar-file", { detail })));
}

it("clears the stale choices when the next file cannot open", () => {
  const go = vi.fn();
  const { result, seed, slot } = render(go);
  const schedule = "Planning,Review";
  dropFile(schedule);
  expect(result.current.events?.map((event) => event.summary)).toEqual(["Planning", "Review"]);
  expect(go).not.toHaveBeenCalled();

  dropFile(["BEGIN:VCALENDAR", "VERSION:2.0", "END:VCALENDAR"].join("\r\n"));
  expect(slot.report).toHaveBeenLastCalledWith("file.invalid");
  expect(result.current.events).toBeNull();
  expect(go).not.toHaveBeenCalled();
  expect(seed.current).toBeNull();

  dropFile(schedule);
  dropFile("x".repeat(1001));
  expect(slot.report).toHaveBeenLastCalledWith("file.tooLarge");
  expect(result.current.events).toBeNull();
  expect(go).not.toHaveBeenCalled();
});
