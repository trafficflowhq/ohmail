/** @vitest-environment jsdom */
/**
 * THE STRIP ASKS ONLY FOR ITS ONE WEEK: the marks work out the occurrences of what is drawn, so the strip must not
 * pay for the whole month's six weeks.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { CalendarMiniMonth } from "../../src/calendar/CalendarMiniMonth.js";
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const faces = vi.hoisted(() => vi.fn(() => null));

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  const frame = () => ({
    host: { wires: { calendar: { holdProposal: null, held: () => null } } },
    route: { place: "week" },
    plan: { device: "phone" },
  });
  return { ...real, useFrame: frame as unknown as typeof real.useFrame };
});

vi.mock("../../src/calendar/where.js", async (load) => {
  const real = await load<typeof import("../../src/calendar/where.js")>();
  return {
    ...real,
    useSources: (() => null) as unknown as typeof real.useSources,
    useFaces: faces,
  };
});

const WORDS = calendarEn as unknown as Messages;
const ANCHOR = "2026-12-23";
const TODAY = "2026-12-23";

function tree(mode: "rail" | "strip") {
  return (
    <CalendarDeviceContext.Provider
      value={{ settings: { ...CALENDAR_DEVICE_START, weekends: true }, change: () => true }}
    >
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarMiniMonth anchor={ANCHOR} today={TODAY} weekStart={0} mode={mode} onPick={() => undefined} />
      </TextProvider>
    </CalendarDeviceContext.Provider>
  );
}

afterEach(cleanup);

describe("the strip's mark span", () => {
  it("the strip asks for its own week only", () => {
    render(tree("strip"));
    const call = faces.mock.calls.at(-1);
    expect(call?.[2]).toEqual({ first: "2026-12-21", last: "2026-12-27" });
    expect(screen.getAllByRole("gridcell")).toHaveLength(7);
    expect(screen.getByRole("gridcell", { name: /23/ })).toBeDefined();
  });

  it("the rail keeps the whole month of six weeks", () => {
    faces.mockClear();
    render(tree("rail"));
    const call = faces.mock.calls.at(-1);
    expect(call?.[2]).toEqual({ first: "2026-11-30", last: "2027-01-10" });
    expect(screen.getAllByRole("gridcell")).toHaveLength(42);
  });
});
