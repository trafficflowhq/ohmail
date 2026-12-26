/** @vitest-environment jsdom */
/**
 * A failed hour step reports in the language on screen when the save settles, not the one the button was pressed in.
 */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };
import { TextProvider, type Messages } from "../../src/text/index.js";
import { useReport } from "../../src/frame/commands.js";
import { Hours } from "../../src/calsettings/view/Hours.js";

vi.mock("../../src/frame/commands.js", () => ({ useReport: vi.fn() }));

const SAID: CalendarSettingsWire = {
  enabledAt: "2026-11-01T08:00:00.000Z",
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: 360,
  dayToMinute: 1320,
  newEventsCalendarId: "cal-1",
};

type Locale = "en" | "de";

const messagesOf = (locale: Locale): Messages =>
  (locale === "en" ? calsettingsEn : calsettingsDe) as unknown as Messages;

const tree = (locale: Locale, save: () => Promise<boolean>): ReactNode => (
  <TextProvider locale={locale} messages={messagesOf(locale)} timeZone="UTC">
    <Hours said={SAID} save={save} step />
  </TextProvider>
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("a failed hour step", () => {
  it("reports in German after the screen switched to German", async () => {
    const report = vi.fn();
    vi.mocked(useReport).mockReturnValue(report);
    let settle = (done: boolean) => void done;
    const save = () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      });
    const view = render(tree("en", save));
    fireEvent.click(screen.getAllByRole("button", { name: "An hour earlier" })[0]!);
    view.rerender(tree("de", save));
    expect(screen.getAllByRole("button", { name: "Eine Stunde früher" })).toHaveLength(2);
    await act(async () => {
      settle(false);
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("Nicht gespeichert.");
  });

  it("stays quiet when the save succeeded after the switch", async () => {
    const report = vi.fn();
    vi.mocked(useReport).mockReturnValue(report);
    let settle = (done: boolean) => void done;
    const save = () =>
      new Promise<boolean>((resolve) => {
        settle = resolve;
      });
    const view = render(tree("en", save));
    fireEvent.click(screen.getAllByRole("button", { name: "An hour earlier" })[0]!);
    view.rerender(tree("de", save));
    await act(async () => {
      settle(true);
    });
    expect(report).not.toHaveBeenCalled();
  });
});
