/** @vitest-environment jsdom */
/**
 * Settings on one column: the down key enters at the first visible row. The calendar accounts stand under the
 * calendar heading — after the mail sections — even where the menu list puts them first.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PANE_IDS, type SettingsPane, type SettingsPanes } from "../../src/settings/contract.js";
import { paneOf } from "../../src/settings/facts.js";
import { NONE } from "../../src/host/index.js";
import { SettingsList, type SettingsPartProps } from "../../src/settings/SettingsList.js";

const zone = vi.hoisted(() => ({ go: vi.fn(), useSettingsZone: vi.fn() }));

vi.mock("../../src/settings/keyboard.js", () => ({ useSettingsZone: zone.useSettingsZone }));
vi.mock("../../src/settings/SettingsMenu.js", () => ({ SettingsMenu: () => null }));
vi.mock("../../src/settings/PaneColumn.js", () => ({ PaneColumn: () => null }));
vi.mock("../../src/frame/ProductSwitch.js", () => ({ ProductSwitch: () => null }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { capabilities: { products: "both" } }, commands: {} }),
  useSelectionBar: () => {},
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

/** The account row a calendar-on host adds to the mail Settings menu. */
const calAccounts: SettingsPane = {
  id: "calaccounts",
  group: "calendar",
  icon: "calendar",
  label: { namespace: "calsettings", key: "accounts.title" },
  listed: () => true,
  Body: () => null,
};
vi.mock("../../src/calsettings/panes.js", () => ({ useCalendarPanes: () => [calAccounts] }));

const PANES = Object.fromEntries(
  PANE_IDS.map((id) => [
    id,
    id === "general" || id === "notifications" ? paneOf(id, { Body: () => null }) : NONE,
  ]),
) as SettingsPanes;

const props = (place: "settings" | "calsettings"): SettingsPartProps =>
  ({
    route: { place, sub: null, open: null, stage: null, words: {} },
    plan: {
      size: "medium",
      short: false,
      pointer: "coarse",
      device: "phone",
      pose: null,
      rail: "dock",
      columns: 1,
      handles: false,
    },
    keysHere: true,
    panes: PANES,
    beside: { startAt: null, go: zone.go },
  }) as unknown as SettingsPartProps;

afterEach(() => {
  cleanup();
  zone.useSettingsZone.mockClear();
});

const orderedIds = (call: number) =>
  (zone.useSettingsZone.mock.calls[call]?.[0] as readonly SettingsPane[]).map((pane) => pane.id);

describe("settings keyboard order on one column", () => {
  it("starts at general while the mail Settings also list the calendar accounts", () => {
    render(<SettingsList {...props("settings")} />);
    expect(orderedIds(0)).toEqual(["general", "notifications", "calaccounts"]);
    expect(zone.useSettingsZone.mock.calls[0]?.[1]).toBe(null);
    expect(zone.useSettingsZone.mock.calls[0]?.[2]).toBe(true);
  });

  it("starts at the calendar accounts where the place is the calendar's own settings", () => {
    const { rerender } = render(<SettingsList {...props("settings")} />);
    rerender(<SettingsList {...props("calsettings")} />);
    expect(orderedIds(1)).toEqual(["calaccounts", "general", "notifications"]);
    expect(zone.useSettingsZone.mock.calls[1]?.[1]).toBe(null);
    expect(zone.useSettingsZone.mock.calls[1]?.[2]).toBe(true);
  });
});
