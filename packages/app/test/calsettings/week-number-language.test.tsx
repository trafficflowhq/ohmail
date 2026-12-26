/** @vitest-environment jsdom */
/**
 * A week numbers save that settles after the screen changed language reports in the language now on screen.
 */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { PaneBodyProps } from "../../src/settings/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { useCalendarSettings } from "../../src/calsettings/settings-read.js";
import { ViewPane } from "../../src/calsettings/view/ViewPane.js";

vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({ calendars: [], connections: [] }),
  useSetupPort: () => "none",
}));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useCalendarSettings: vi.fn(),
}));
vi.mock("../../src/calendar/zone-names.js", () => ({
  knownZones: () => [],
  zoneName: (key: string) => key,
}));

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: 360,
  dayToMinute: 1320,
  newEventsCalendarId: "cal-1",
};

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

const tree = (locale: "en" | "de", report: (message: string) => void): ReactNode => (
  <FrameContext.Provider value={{ api: { report } } as unknown as FrameInner}>
    <TextProvider
      locale={locale}
      timeZone="UTC"
      messages={(locale === "en" ? calsettingsEn : calsettingsDe) as unknown as Messages}
    >
      <ViewPane plan={PLAN} keysHere />
    </TextProvider>
  </FrameContext.Provider>
);

/** The pane with a server save that stays open until the test settles it. */
function deferredSave() {
  let settle = (done: boolean) => void done;
  const save = vi.fn(() => new Promise<boolean>((resolve) => void (settle = resolve)));
  return { save, settle: (done: boolean) => settle(done) };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a week numbers save the server refuses", () => {
  it("reports in German after the screen switched to German", async () => {
    const report = vi.fn();
    const { save, settle } = deferredSave();
    vi.mocked(useCalendarSettings).mockReturnValue({ said: SAID, save });
    const view = render(tree("en", report));
    fireEvent.click(screen.getByRole("switch", { name: "Week numbers" }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ weekNumbers: true });
    view.rerender(tree("de", report));
    expect(screen.getByRole("switch", { name: "Kalenderwochen" })).toBeDefined();
    await act(async () => settle(false));
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("Nicht gespeichert.");
  });

  it("stays quiet when the save succeeded after the switch", async () => {
    const report = vi.fn();
    const { save, settle } = deferredSave();
    vi.mocked(useCalendarSettings).mockReturnValue({ said: SAID, save });
    const view = render(tree("en", report));
    fireEvent.click(screen.getByRole("switch", { name: "Week numbers" }));
    view.rerender(tree("de", report));
    await act(async () => settle(true));
    expect(report).not.toHaveBeenCalled();
  });
});
