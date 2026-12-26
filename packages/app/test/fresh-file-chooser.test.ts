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

afterEach(cleanup);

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

function render(go: ReturnType<typeof vi.fn>) {
  const [host, calendarPort, commands, seed, slot, text] = fixture(go);
  const view = renderHook(() => useCalendarFileOpen(host, calendarPort, commands, seed, slot, text));
  return { seed, ...view };
}

function dropFile(detail: string) {
  act(() => {
    globalThis.dispatchEvent(new CustomEvent("ohmail:calendar-file", { detail }));
  });
}

it("keeps the chooser open while a file names more than one event", () => {
  const go = vi.fn();
  const { result } = render(go);
  dropFile("Planning,Review");
  expect(result.current.events?.map((event) => event.summary)).toEqual(["Planning", "Review"]);
  expect(go).not.toHaveBeenCalled();
});

it("closes the chooser when a later file names a single event", () => {
  const go = vi.fn();
  const { result, unmount } = render(go);
  dropFile("Planning,Review");
  dropFile("Workshop");
  expect(result.current.events).toBeNull();
  expect(go).toHaveBeenCalledTimes(1);
  unmount();
});

it("seeds the editor with the single event's name", () => {
  const go = vi.fn();
  const { seed, unmount } = render(go);
  dropFile("Planning,Review");
  dropFile("Workshop");
  expect(seed.current).toMatchObject({ title: "Workshop" });
  unmount();
});
