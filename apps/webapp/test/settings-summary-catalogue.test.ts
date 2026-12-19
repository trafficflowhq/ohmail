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

it.each(["en", "de"] as const)("keeps %s device notes short and explicit about pairing", async (locale) => {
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
    phone.backup.out,
  ]) {
    expect(line).toMatch(/^[^.!?]{1,85}\.$/);
  }
  // Where mail may be backed up, pairing still has an unconditional exclusion.
  expect(phone.backup).toEqual(locale === "en" ? {
    out: "Backups exclude local mail and pairing.",
    in: "Backups can include local mail. Pairing is excluded.",
    unknown: "Mail backup status is unknown. Pairing is excluded.",
  } : {
    out: "Backups enthalten weder lokale Mails noch die Kopplung.",
    in: "Backups können lokale Mails enthalten. Die Kopplung ist ausgeschlossen.",
    unknown: "Ob das Backup lokale Mails enthält, ist unbekannt. Die Kopplung ist ausgeschlossen.",
  });
});
