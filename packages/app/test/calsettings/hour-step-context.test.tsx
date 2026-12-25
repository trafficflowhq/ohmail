/** @vitest-environment jsdom */
/**
 * Each hour step button tells which row and which hour it moves: the same name twice cannot be told apart.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import { useReport } from "../../src/frame/commands.js";
import { Hours } from "../../src/calsettings/view/Hours.js";

vi.mock("../../src/frame/commands.js", () => ({ useReport: vi.fn() }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => {
    let node: unknown = (calsettingsEn as { calsettings: Record<string, unknown> }).calsettings;
    for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
    return typeof node === "string" ? node : key;
  },
}));

const VIEW_WORDS = calsettingsEn.calsettings.view as unknown as Record<string, string>;

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: 360,
  dayToMinute: 1320,
  newEventsCalendarId: "cal-1",
};

const save = async () => true;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the hour step buttons", () => {
  it("tells the row and the hour both step buttons move", () => {
    vi.mocked(useReport).mockReturnValue(vi.fn());
    render(<Hours said={SAID} save={save} step />);
    for (const name of [VIEW_WORDS.hourEarlier, VIEW_WORDS.hourLater]) {
      const buttons = screen.getAllByRole("button", { name: name! });
      expect(buttons).toHaveLength(2);
      expect(buttons.map((node) => node.getAttribute("aria-description"))).toEqual([
        "From 06:00",
        "To 22:00",
      ]);
      for (const node of buttons) expect(node.getAttribute("data-tip")).toBe(name);
    }
  });

  it("says the last hour on the to row's later button", () => {
    vi.mocked(useReport).mockReturnValue(vi.fn());
    render(<Hours said={{ ...SAID, dayToMinute: 1440 }} save={save} step />);
    const rows = document.querySelectorAll(".oh-settingline");
    expect(rows).toHaveLength(2);
    const later = within(rows[1] as HTMLElement).getByRole("button", { name: VIEW_WORDS.hourLater! });
    expect(later.getAttribute("aria-description")).toBe("To 24:00");
    expect((later as HTMLButtonElement).disabled).toBe(true);
  });
});
