/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCalendarFileOpen } from "../src/frame/calendar-file-open.js";

vi.mock("@ohmail/app-logic/calendar", () => ({
  ICS_PARSE_MAX_CHARS: 1000,
  clockOf: vi.fn(() => "12:00"),
  parseIcsEvents: vi.fn((text: string) => text.split(",").map((summary) => ({ summary, start: {} }))),
  viewOnlyOf: vi.fn(() => false),
}));

vi.mock("../src/frame/calendar-file.js", () => ({
  calendarFileDay: vi.fn(() => "2026-12-08"),
  calendarFileSeed: vi.fn((event: { summary: string }) => ({ title: event.summary })),
}));

afterEach(() => {
  cleanup();
  delete (globalThis as { __ohmailCalendarFile?: unknown }).__ohmailCalendarFile;
});

function fixture(go: ReturnType<typeof vi.fn>) {
  const host = {
    engine: {
      store: {
        entries: (name: string) => (name === "calendar" ? [{ entity: { shown: true } }] : []),
      },
    },
  };
  return [
    host,
    {},
    { go },
    { current: null },
    { report: vi.fn() },
    (key: string) => key,
  ] as unknown as Parameters<typeof useCalendarFileOpen>;
}

// The desktop's offer: hold the text on the global, then dispatch it as an event.
function offer(text: string) {
  act(() => {
    (globalThis as { __ohmailCalendarFile?: string }).__ohmailCalendarFile = text;
    globalThis.dispatchEvent(new CustomEvent("ohmail:calendar-file", { detail: text }));
  });
}

it("stays closed when the language changes after a dismissed dropped file", () => {
  const go = vi.fn();
  const args = fixture(go);
  const view = renderHook(() => useCalendarFileOpen(...args));
  offer("Planning,Review");
  expect(view.result.current.events?.map((event) => event.summary)).toEqual(["Planning", "Review"]);
  act(() => view.result.current.cancel());
  args[5] = (key: string) => `x ${key}`;
  view.rerender(() => useCalendarFileOpen(...args));
  expect(view.result.current.events).toBeNull();
  expect(go).not.toHaveBeenCalled();
  view.unmount();
});

it("stays closed when only a held startup file was there", () => {
  const go = vi.fn();
  const args = fixture(go);
  (globalThis as { __ohmailCalendarFile?: string }).__ohmailCalendarFile = "Planning,Review";
  const view = renderHook(() => useCalendarFileOpen(...args));
  expect(view.result.current.events?.map((event) => event.summary)).toEqual(["Planning", "Review"]);
  act(() => view.result.current.cancel());
  args[5] = (key: string) => `x ${key}`;
  view.rerender(() => useCalendarFileOpen(...args));
  expect(view.result.current.events).toBeNull();
  expect(go).not.toHaveBeenCalled();
  view.unmount();
});
