/** @vitest-environment jsdom */
/** The batch count is said in the language on screen when the presses land, not the language of the first press. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { useAdd } from "../../src/frommail/use-found.js";
import eventEn from "../../messages/event.en.json" with { type: "json" };
import eventDe from "../../messages/event.de.json" with { type: "json" };
import frommailEn from "../../messages/frommail.en.json" with { type: "json" };
import frommailDe from "../../messages/frommail.de.json" with { type: "json" };
const fx = vi.hoisted(() => ({ report: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: { entries: () => [] } } } }),
  useReport: () => fx.report,
}));
vi.mock("../../src/frame/room.js", () => ({ usePressWhereOn: () => undefined }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../src/calsettings/device.js", () => ({ useCalendarDevice: () => undefined }));
vi.mock("../../src/calsettings/settings-read.js", () => ({ useCalendarSettings: () => ({ said: null }) }));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: [], tones: new Map() }),
}));
let changeLocale!: (next: Locale) => void;
function TextShelf({ children }: { children: ReactNode }) {
  const [locale, set] = useState<Locale>("en");
  changeLocale = set;
  const messages = locale === "de" ? { ...eventDe, ...frommailDe } : { ...eventEn, ...frommailEn };
  return (
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      {children}
    </TextProvider>
  );
}
const rows = [
  { id: "row one", fields: { title: "row one" }, alreadyOn: null },
  { id: "row two", fields: { title: "row two" }, alreadyOn: null },
];
const reading = {
  rows,
  pending: 2,
  today: "2026-12-27",
  target: null,
  choices: [{ id: "c" }],
  toneOf: () => null,
  onCalendar: () => null,
} as unknown as NonNullable<Parameters<typeof useAdd>[1]>;
function portWith(press: ReturnType<typeof vi.fn>): CalendarPort {
  return {
    newId: () => "made",
    press,
    flush: () => Promise.resolve(),
    verdict: () => ({ kind: "taken" }),
  } as unknown as CalendarPort;
}
function held() {
  let settle!: (value: { key: string }) => void;
  const promise = new Promise<{ key: string }>((done) => {
    settle = done;
  });
  return { promise, settle };
}
describe("Add reports the batch in the language on screen at landing", () => {
  beforeEach(() => fx.report.mockClear());
  afterEach(cleanup);

  it("the batch count turns German while the first press is out", async () => {
    const first = held();
    const press = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue({ key: "b" });
    const { result } = renderHook(() => useAdd(portWith(press), reading), { wrapper: TextShelf });
    let done!: Promise<void>;
    act(() => {
      done = result.current.add(reading.rows, "c");
    });
    act(() => changeLocale("de"));
    await act(async () => {
      first.settle({ key: "a" });
      await done;
    });
    expect(press).toHaveBeenCalledTimes(2);
    expect(fx.report.mock.calls).toEqual([["2 Termine hinzugefügt"]]);
  });

  it("a single event in German says the single word", async () => {
    const press = vi.fn().mockResolvedValue({ key: "a" });
    const { result } = renderHook(() => useAdd(portWith(press), reading), { wrapper: TextShelf });
    act(() => changeLocale("de"));
    await act(async () => {
      await result.current.add([reading.rows[0]], "c");
    });
    expect(press).toHaveBeenCalledTimes(1);
    expect(fx.report.mock.calls).toEqual([["Termin hinzugefügt"]]);
  });
});
