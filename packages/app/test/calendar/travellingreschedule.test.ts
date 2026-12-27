/** @vitest-environment jsdom */
import { readerZones, type ShownOccurrence } from "@ohmail/app-logic/calendar";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLaterLetters } from "../../src/calendar/use-later-letters.js";

/**
 * A device that changes its own offset while the page stands: the move must be said on the clock the
 * device shows now, and the words of the letters worked out again under the new zone rules.
 */
const words = vi.hoisted(() => vi.fn());
const zone = vi.hoisted(() => ({ name: "UTC" }));
const mirror = vi.hoisted(() => ({ stampOf: () => 1 }));

vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => mirror,
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, values?: { when?: string }) => values?.when ?? key,
  useLocale: () => "en",
  useTimeZone: () => zone.name,
}));
vi.mock("@ohmail/app-logic/calendar/invitations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/calendar/invitations")>()),
  laterWordsIn: () => words,
}));

const realOptions = new Intl.DateTimeFormat().resolvedOptions();
let restore: (() => void) | null = null;

afterEach(() => {
  cleanup();
  words.mockReset();
  restore?.();
  restore = null;
  zone.name = "UTC";
});

/** The device's own zone: its clock reading and the zone rules move together. */
function device(name: string) {
  restore?.();
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ ...realOptions, timeZone: name });
  restore = () => spy.mockRestore();
  zone.name = name;
}

const occurrence = {
  calendar: { connectionId: "c" },
  record: {},
  key: "k",
  occurrence: { start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) } },
} as unknown as ShownOccurrence;

it("says a move on the clock the device shows after it changed its offset", () => {
  words.mockReturnValue({
    letter: "l",
    cancelled: false,
    start: { kind: "instant", value: "20261226T110000Z" },
  });
  device("UTC");
  const view = renderHook(() => useLaterLetters(new Map()));
  expect(view.result.current?.(occurrence)?.text).toBe("11:00");
  device("+05:30");
  view.rerender();
  expect(view.result.current?.(occurrence)?.text).toBe("16:30");
});

it("works the words of the letters out again when the zone rules change", async () => {
  const real = await vi.importActual<typeof import("@ohmail/app-logic/calendar/invitations")>(
    "@ohmail/app-logic/calendar/invitations",
  );
  const still = { stampOf: () => 1, list: () => [] } as unknown as Parameters<typeof real.laterWordsIn>[0];
  device("UTC");
  const before = readerZones();
  expect(real.laterWordsIn(still, before)).toBe(real.laterWordsIn(still, before));
  device("+05:30");
  const after = readerZones();
  expect(after).not.toBe(before);
  expect(real.laterWordsIn(still, after)).not.toBe(real.laterWordsIn(still, before));
});
