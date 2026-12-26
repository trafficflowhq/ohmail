/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarNoticeChoices } from "@ohmail/client-engine";
// No portal for the menu: the real Slot still shows the open state, Menu renders nothing.
vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return { ...actual, Menu: () => null };
});
import { NotificationsPane, notificationsState } from "../../src/settings/notifications/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import notifyEn from "../../messages/settings-notifications.en.json" with { type: "json" };

const WORDS: Messages = { settings: settingsEn.settings, ...notifyEn } as Messages;

const choicesOf = (minute: number, summary: boolean): CalendarNoticeChoices => ({
  cal_alert: false,
  cal_invitation: true,
  cal_change: true,
  cal_answer: false,
  cal_found: false,
  cal_summary: summary,
  showTitles: true,
  widgetTitles: true,
  summaryAt: minute,
});

const set = vi.fn();

const pane = (minute: number, summary: boolean) => (
  <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
    <NotificationsPane
      model={{ ...notificationsState(), carries: ["cal_summary"] }}
      calendar={{ set, choices: choicesOf(minute, summary) }}
    />
  </TextProvider>
);

const timeButton = () => screen.getByRole("button", { name: "07:00 · Daily summary time" });

afterEach(() => {
  cleanup();
  set.mockClear();
});

describe("summary popup reset", () => {
  it("closes the open time menu when the summary switch is turned off and back on", () => {
    const view = render(pane(420, true));
    fireEvent.click(timeButton());
    expect(timeButton().getAttribute("aria-expanded")).toBe("true");
    view.rerender(pane(420, false));
    expect(screen.queryByRole("button", { name: "07:00 · Daily summary time" })).toBeNull();
    view.rerender(pane(420, true));
    expect(timeButton().getAttribute("aria-expanded")).toBe("false");
    expect(set).not.toHaveBeenCalled();
    fireEvent.click(timeButton());
    expect(timeButton().getAttribute("aria-expanded")).toBe("true");
  });
});
