/** @vitest-environment jsdom */
/**
 * A view switch on a device that refuses to save: the pane says "Not saved." and the switch keeps its place.
 * A later switch the device accepts adds no second report.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { CalendarDeviceContext, CALENDAR_DEVICE_START } from "../../src/calsettings/device.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { ViewPane } from "../../src/calsettings/view/ViewPane.js";

vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({ calendars: [], connections: [] }),
  useSetupPort: () => "none",
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useCalendarSettings: () => ({ said: null, save: "none" }),
}));
vi.mock("../../src/calendar/zone-names.js", () => ({
  knownZones: () => [],
  zoneName: (key: string) => key,
}));

afterEach(cleanup);

const WORDS = { ...calsettingsEn } as unknown as Messages;
const PLAN: PaneBodyProps["plan"] = {
  size: "medium",
  short: false,
  pointer: "fine",
  device: "desktop",
  pose: null,
  rail: "icons",
  columns: 1,
  handles: false,
};

/** The pane in the frame's seat and the device's own seat, with the given refusing-then-accepting device. */
function tree(change: (patch: Record<string, unknown>) => boolean, report: (message: string) => void) {
  return (
    <FrameContext.Provider value={{ api: { report } } as unknown as FrameInner}>
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <CalendarDeviceContext.Provider value={{ settings: CALENDAR_DEVICE_START, change }}>
          <ViewPane plan={PLAN} keysHere />
        </CalendarDeviceContext.Provider>
      </TextProvider>
    </FrameContext.Provider>
  );
}

describe("a view switch the device cannot save", () => {
  it("reports once and leaves the switch where it was", () => {
    const change = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const report = vi.fn();
    render(tree(change, report));
    fireEvent.click(screen.getByRole("switch", { name: "Weekends" }));
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith({ weekends: false });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("Not saved.");
    expect(screen.getByRole("switch", { name: "Weekends" }).getAttribute("aria-checked")).toBe("true");
  });

  it("adds no second report for a switch the device accepts", () => {
    const change = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const report = vi.fn();
    render(tree(change, report));
    fireEvent.click(screen.getByRole("switch", { name: "Weekends" }));
    fireEvent.click(screen.getByRole("switch", { name: "Show declined events" }));
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenNthCalledWith(2, { showDeclined: false });
    expect(report).toHaveBeenCalledTimes(1);
  });
});
