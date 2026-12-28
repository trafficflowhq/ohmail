/** @vitest-environment jsdom */
/**
 * When the proposal keeps the start of the meeting, the short clock alone cannot tell the reader
 * that the meeting now ends later, so the whole range must stand in its place.
 */
import { renderHook } from "@testing-library/react";
import { readerZones, type CalendarPort } from "@ohmail/app-logic/calendar";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  frame: { host: { engine: {} }, route: {}, commands: {} },
  report: vi.fn(),
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => mocks.frame,
  useReport: () => mocks.report,
}));
vi.mock("../../src/frame/route.js", () => ({ fragmentOf: () => "test-page" }));
vi.mock("../../src/calendar/own-addresses.js", () => ({ useCalendarOwnAddresses: () => [] }));
vi.mock("../../src/text/index.js", () => ({
  useTimeZone: () => "UTC",
  useLocale: () => "en",
  useText: () => (key: string, params?: Record<string, string>) =>
    params && params.day !== undefined ? `${params.day}, ${params.time}` : key,
}));

import { useEventProposals } from "../../src/calendar/use-event-proposals.js";

const port = {} as unknown as CalendarPort;
const zones = readerZones();
const faceData = {
  ref: { day: "2027-01-04" },
  start: { kind: "instant", epochMs: Date.parse("2027-01-04T09:00:00Z") },
  end: { kind: "instant", epochMs: Date.parse("2027-01-04T10:00:00Z") },
};

it("a proposal that keeps the start shows the whole new range", () => {
  const { result, unmount } = renderHook(() => useEventProposals(port, zones));
  const face = faceData as unknown as Parameters<typeof result.current.currentTime>[0];
  const times = {
    start: { kind: "instant", value: "20270104T090000Z" },
    end: { kind: "instant", value: "20270104T103000Z" },
  };
  expect(result.current.shortWhen(face, times, "2027-01-04")).toBe("Mon 4 Jan, 09:00–10:30");
  expect(result.current.currentTime(face)).toBe("09:00");
  unmount();
});

it("a proposal with a moved start still shows only the short clock", () => {
  const { result, unmount } = renderHook(() => useEventProposals(port, zones));
  const face = faceData as unknown as Parameters<typeof result.current.currentTime>[0];
  const times = {
    start: { kind: "instant", value: "20270104T110000Z" },
    end: { kind: "instant", value: "20270104T120000Z" },
  };
  expect(result.current.shortWhen(face, times, "2027-01-04")).toBe("11:00");
  unmount();
});
