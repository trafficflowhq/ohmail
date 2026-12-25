/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarNoticeChoices } from "@ohmail/client-engine";
import { NotificationsPane, notificationsState } from "../../src/settings/notifications/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import notifyDe from "../../messages/settings-notifications.de.json" with { type: "json" };
import notifyEn from "../../messages/settings-notifications.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Record<"en" | "de", Messages> = {
  en: { settings: settingsEn.settings, ...notifyEn } as Messages,
  de: { settings: settingsDe.settings, ...notifyDe } as Messages,
};

// The same choices the client engine's calendarChoicesOf would give from { cal_summary: true,
// summaryAt: minute } with no phone: every kind at its start value, summary forced on.
const choicesOf = (minute: number): CalendarNoticeChoices => ({
  cal_alert: false,
  cal_invitation: true,
  cal_change: true,
  cal_answer: false,
  cal_found: false,
  cal_summary: true,
  showTitles: true,
  widgetTitles: true,
  summaryAt: minute,
});

const pane = (locale: "en" | "de", minute: number) => (
  <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
    <NotificationsPane
      model={{ ...notificationsState(), carries: ["cal_summary"] }}
      calendar={{ set: vi.fn(), choices: choicesOf(minute) }}
    />
  </TextProvider>
);

afterEach(cleanup);

describe("summary clock name", () => {
  it("names the time button with its clock, and follows the locale and the chosen minute", () => {
    const view = render(pane("en", 420));
    const english = screen.getByRole("button", { name: "07:00 · Daily summary time" });
    expect(english.getAttribute("aria-expanded")).toBe("false");
    expect(english.textContent).toBe("07:00");
    view.rerender(pane("de", 540));
    const german = screen.getByRole("button", { name: "09:00 · Uhrzeit der Tagesübersicht" });
    expect(german.getAttribute("aria-expanded")).toBe("false");
    expect(german.textContent).toBe("09:00");
  });
});
