import { expect, it } from "vitest";
import { loadWholeCatalog } from "../i18n/catalog";

it.each([
  ["en", "Connecting", "Alerts", "Week numbers", "Off"],
  ["de", "Verbindet", "Erinnerungen", "Kalenderwochen", "Aus"],
] as const)("loads %s Settings summaries from the runtime catalogue", async (locale, mailbox, alerts, weekNumbers, off) => {
  const words = await loadWholeCatalog(locale);
  expect(words).toMatchObject({
    settingsMenu: { mailboxConnecting: mailbox },
    settingsNotifications: { shortAlerts: alerts },
    calsettings: { view: { weekNumbers, off } },
  });
});

it.each(["en", "de"] as const)("keeps %s device notes to one short sentence", async (locale) => {
  const words = await loadWholeCatalog(locale);
  const { mailboxes, phoneSettings } = words as typeof import("../messages/en.json");
  const phone = phoneSettings.onThisPhone;
  for (const line of [
    mailboxes.desktopManageOnWebWhy,
    mailboxes.desktopManageOnServerWhy,
    mailboxes.desktopManageOnHostWhy,
    mailboxes.desktopCopyIsACopy,
    phoneSettings.thisPhone.note.server,
    phone.forgetting,
    phone.keychainIos,
    ...Object.values(phone.backup),
  ]) {
    expect(line).toMatch(/^[^.!?]{1,85}\.$/);
  }
});
