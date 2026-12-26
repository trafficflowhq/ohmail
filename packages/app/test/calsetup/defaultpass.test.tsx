/** @vitest-environment jsdom */
/**
 * WHILE THE DEFAULT CALENDAR SAVES, THE STEP HOLDS ITS ONE SAVE: a second press starts nothing, only the matching
 * promise may advance or report, unmounting before the save ends takes the step out of the way of next, and a refusal
 * releases a fresh attempt.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { DefaultStep } from "../../src/calsetup/AfterSteps.js";
import { UPDATED, calendarRecord, connectionRecord, setupPort } from "./world.js";

const { report } = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useReport: () => report,
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () => Object.assign((key: string) => key, { rich: () => null }),
}));

type StepProps = Parameters<typeof DefaultStep>[0];

function deferred() {
  let settle!: () => void;
  let refuse!: (why: unknown) => void;
  const promise = new Promise<CalendarSettingsWire>((done, fail) => {
    settle = () =>
      done({
        enabledAt: UPDATED,
        secondZone: null,
        weekNumbers: false,
        dayFromMinute: null,
        dayToMinute: null,
        newEventsCalendarId: null,
      });
    refuse = fail;
  });
  return { promise, settle, refuse };
}

function step() {
  const attempts = [deferred(), deferred()];
  let index = 0;
  const save = vi.fn(() => attempts[index++].promise);
  const next = vi.fn();
  const props = {
    mirror: { calendars: [calendarRecord()], connections: [connectionRecord()] },
    connection: "conn-1",
    port: setupPort(async () => ["caldav"], { saveSettings: save }),
    next,
  } as unknown as StepProps;
  const view = render(<DefaultStep {...props} />);
  return {
    save,
    next,
    attempts,
    unmount: view.unmount,
    press: () => fireEvent.click(screen.getByRole("button", { name: "continue" })),
  };
}

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  report.mockClear();
});
afterEach(cleanup);

describe("the default step's one save", () => {
  it("starts one save for two presses and does not advance after unmount", async () => {
    const { save, next, attempts, press, unmount } = step();
    press();
    press();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ newEventsCalendarId: "cal-1" });
    await act(async () => {
      unmount();
      attempts[0].settle();
    });
    expect(next).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it("reports a refusal once and lets a fresh press save again", async () => {
    const { save, next, attempts, press } = step();
    press();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => attempts[0].refuse(new Error("no")));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("default.notSaved");
    expect(next).not.toHaveBeenCalled();
    press();
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => attempts[1].settle());
    expect(next).toHaveBeenCalledTimes(1);
  });
});
