/** @vitest-environment jsdom */
/**
 * A refusal reported after a language change speaks the language now on screen: the words for a failed save are
 * picked when the failure lands, not when the step was drawn in the old language.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { CalendarsStep, DefaultStep } from "../../src/calsetup/AfterSteps.js";
import { calendarRecord, connectionRecord, setupPort } from "./world.js";

const { report, lang } = vi.hoisted(() => ({ report: vi.fn(), lang: { current: "en" } }));
vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useReport: () => report,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => {
    const fixed = lang.current;
    return Object.assign((key: string) => `${fixed}/${key}`, { rich: () => null });
  },
}));

type CalendarsProps = Parameters<typeof CalendarsStep>[0];
type DefaultProps = Parameters<typeof DefaultStep>[0];
const mirror = { calendars: [calendarRecord()], connections: [connectionRecord()] };

function deferred<T>() {
  let refuse!: (why: unknown) => void;
  const promise = new Promise<T>((_, fail) => {
    refuse = fail;
  });
  return { promise, refuse };
}

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  report.mockClear();
  lang.current = "en";
});
afterEach(cleanup);

describe("a refusal in the language on screen", () => {
  it("reports the calendars switch failure in the language after a change", async () => {
    const hold = deferred<void>();
    const props = {
      mirror: { ...mirror, tones: new Map(), eventsOn: () => 0 },
      connection: "conn-1",
      port: setupPort(async () => ["caldav"], { setCalendar: vi.fn(() => hold.promise) }),
      way: "caldav",
      close: null,
      again: vi.fn(),
      next: vi.fn(),
      keepGoing: vi.fn(),
      out: vi.fn(),
    } as unknown as CalendarsProps;
    const view = render(<CalendarsStep {...props} />);
    fireEvent.click(screen.getByRole("switch"));
    lang.current = "de";
    view.rerender(<CalendarsStep {...props} />);
    await act(async () => hold.refuse(new Error("no")));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("de/calendars.notSaved");
  });

  it("reports the default save failure in the language after a change, and in English without one", async () => {
    const step = (saved: Promise<CalendarSettingsWire>) => {
      const next = vi.fn();
      const props = {
        mirror,
        connection: "conn-1",
        port: setupPort(async () => ["caldav"], { saveSettings: vi.fn(() => saved) }),
        next,
      } as unknown as DefaultProps;
      return { next, props, view: render(<DefaultStep {...props} />) };
    };
    const hold = deferred<CalendarSettingsWire>();
    const first = step(hold.promise);
    fireEvent.click(screen.getByRole("button", { name: "en/continue" }));
    lang.current = "de";
    first.view.rerender(<DefaultStep {...first.props} />);
    await act(async () => hold.refuse(new Error("no")));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("de/default.notSaved");
    expect(first.next).not.toHaveBeenCalled();
    cleanup();

    lang.current = "en";
    const hold2 = deferred<CalendarSettingsWire>();
    const second = step(hold2.promise);
    fireEvent.click(screen.getByRole("button", { name: "en/continue" }));
    await act(async () => hold2.refuse(new Error("no")));
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith("en/default.notSaved");
    expect(second.next).not.toHaveBeenCalled();
  });
});
