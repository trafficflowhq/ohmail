/** @vitest-environment jsdom */
/**
 * THE SUMMARY ROW'S DETAIL: the daily summary counts as a calendar result like the alerts, only when the
 * device carries the kind and holds the choice on; every other calendar choice off leaves it the single word.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NotificationsContext, useNotificationSummary } from "../../src/settings/notifications/summary.js";
import { notificationsState } from "../../src/settings/notifications/states.js";
import type { NotificationsModel } from "../../src/settings/notifications/model.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import notifyEn from "../../messages/settings-notifications.en.json" with { type: "json" };
import notifyDe from "../../messages/settings-notifications.de.json" with { type: "json" };

const WORDS: Record<"en" | "de", Messages> = {
  en: notifyEn as Messages,
  de: notifyDe as Messages,
};

const state = (over: Partial<NotificationsModel>): NotificationsModel => ({
  ...notificationsState(),
  ...over,
});

const OFF_CALENDAR = {
  cal_alert: false,
  cal_invitation: false,
  cal_change: false,
  cal_answer: false,
  cal_found: false,
} as const;

function summary(model: NotificationsModel, locale: "en" | "de" = "en") {
  return renderHook(() => useNotificationSummary(), {
    wrapper: ({ children }) => (
      <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
        <NotificationsContext.Provider value={model}>{children}</NotificationsContext.Provider>
      </TextProvider>
    ),
  });
}

afterEach(cleanup);

describe("the daily summary in the summary row's detail", () => {
  it("names the daily summary when it is the only carried and enabled calendar result", () => {
    const model = state({
      carries: ["cal_summary"],
      calendarChoices: { ...OFF_CALENDAR, cal_summary: true },
    });
    expect(summary(model).result.current).toEqual({ value: "On", detail: "The daily summary" });
    expect(summary(model, "de").result.current).toEqual({ value: "An", detail: "Tagesübersicht" });
  });

  it("lists alerts before the daily summary when the device carries and enables both", () => {
    const model = state({
      carries: ["cal_alert", "cal_summary"],
      calendarChoices: { ...OFF_CALENDAR, cal_alert: true, cal_summary: true },
    });
    expect(summary(model).result.current).toEqual({
      value: "On",
      detail: "Alerts · The daily summary",
    });
    expect(summary(model, "de").result.current).toEqual({
      value: "An",
      detail: "Erinnerungen · Tagesübersicht",
    });
  });

  it("keeps the detail empty when the daily summary is carried but off or absent", () => {
    const off = state({
      carries: ["cal_summary"],
      calendarChoices: { ...OFF_CALENDAR, cal_summary: false },
    });
    expect(summary(off).result.current?.detail).toBeUndefined();
    const absent = state({ carries: ["cal_summary"], calendarChoices: { ...OFF_CALENDAR } });
    expect(summary(absent).result.current?.detail).toBeUndefined();
  });
});
