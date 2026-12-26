import { expect, it } from "vitest";
import type { Messages } from "@ohmail/app/text";
import { openCatalogue } from "../web/src/page-catalogue";
import enNotifications from "../../../packages/app/messages/settings-notifications.en.json";
import deNotifications from "../../../packages/app/messages/settings-notifications.de.json";
import enCalendar from "../../../packages/app/messages/calsettings.en.json";
import deCalendar from "../../../packages/app/messages/calsettings.de.json";

const merge: { en: Messages; de: Messages } = {
  en: { ...enNotifications, ...enCalendar },
  de: { ...deNotifications, ...deCalendar },
};

function branch(messages: Messages | undefined, name: string): Messages {
  const value = messages?.[name];
  return typeof value === "object" && value !== null ? value : {};
}

function leaf(source: Messages, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

const read = async (locale: "en" | "de") => merge[locale];

it("names the iPad in the calendar reminder and mail offer sentences", async () => {
  const page = await openCatalogue(read, "en", true);
  expect(leaf(branch(page?.messages, "settingsNotifications"), "calendarPhoneNoticeKinds")).toBe(
    "Only event reminders appear as notifications on this iPad.",
  );
  expect(leaf(branch(branch(page?.messages, "calsettings"), "mail"), "phoneOfferNote")).toBe(
    "Choose which mailboxes show calendar offers on this iPad.",
  );

  const german = await page?.load("de");
  expect(leaf(branch(german, "settingsNotifications"), "calendarPhoneNoticeKinds")).toBe(
    "Auf diesem iPad erscheinen nur Terminerinnerungen als Benachrichtigungen.",
  );
  expect(leaf(branch(branch(german, "calsettings"), "mail"), "phoneOfferNote")).toBe(
    "Wähle, aus welchen Postfächern Terminvorschläge auf diesem iPad erscheinen.",
  );
});

it("keeps the phone noun when the pad flag is off and the source text untouched", async () => {
  const page = await openCatalogue(read, "en", false);
  expect(leaf(branch(page?.messages, "settingsNotifications"), "calendarPhoneNoticeKinds")).toBe(
    "Only event reminders appear as notifications on this phone.",
  );
  expect(leaf(branch(branch(page?.messages, "calsettings"), "mail"), "phoneOfferNote")).toBe(
    "Choose which mailboxes show calendar offers on this phone.",
  );
  expect(enNotifications.settingsNotifications.calendarPhoneNoticeKinds).toBe(
    "Only event reminders appear as notifications on this phone.",
  );
  expect(enCalendar.calsettings.mail.phoneOfferNote).toBe(
    "Choose which mailboxes show calendar offers on this phone.",
  );
});