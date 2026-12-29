/** @vitest-environment jsdom */
/**
 * When a step button reaches midnight, focus moves to the enabled neighbour in the same row.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { useReport } from "../../src/frame/commands.js";
import { Hours } from "../../src/calsettings/view/Hours.js";

vi.mock("../../src/frame/commands.js", () => ({ useReport: vi.fn() }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string) => key,
}));

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: 60,
  dayToMinute: 1380,
  newEventsCalendarId: "cal-1",
};

const save = async () => true;

const stepButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".oh-settingline button"));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("focus when the step reaches midnight", () => {
  it("hands focus to the enabled earlier button on the to row", () => {
    vi.mocked(useReport).mockReturnValue(vi.fn());
    const view = render(<Hours said={SAID} save={save} step />);
    const buttons = stepButtons();
    buttons[buttons.length - 1]!.focus();
    view.rerender(<Hours said={{ ...SAID, dayToMinute: 1440 }} save={save} step />);
    const after = stepButtons();
    expect((after[after.length - 1] as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(after[2]);
  });

  it("hands focus to the enabled later button on the from row", () => {
    vi.mocked(useReport).mockReturnValue(vi.fn());
    const view = render(<Hours said={SAID} save={save} step />);
    const buttons = stepButtons();
    buttons[0]!.focus();
    view.rerender(<Hours said={{ ...SAID, dayFromMinute: 0 }} save={save} step />);
    const after = stepButtons();
    expect((after[0] as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(after[1]);
  });

  it("keeps focus when the step stays enabled", () => {
    vi.mocked(useReport).mockReturnValue(vi.fn());
    const view = render(<Hours said={SAID} save={save} step />);
    const buttons = stepButtons();
    buttons[2]!.focus();
    view.rerender(<Hours said={{ ...SAID, dayToMinute: 1320 }} save={save} step />);
    const after = stepButtons();
    expect((after[2] as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(after[2]);
  });
});
