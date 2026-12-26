import { deviceNoun } from "../../src/i18n/device";
import type { Locale, Messages } from "@ohmail/app/text";

export type LoadCatalogue = (locale: Locale) => Promise<Messages>;

export interface PageCatalogue {
  readonly locale: Locale;
  readonly messages: Messages;
  readonly load: LoadCatalogue;
}

/** Missing local file at startup. Keep the saved choice for the next launch. */
export async function openCatalogue(read: LoadCatalogue, locale: Locale, pad = false): Promise<PageCatalogue | null> {
  const load: LoadCatalogue = async (language) => {
    const messages = await read(language);
    if (!pad) return messages;
    let result = messages;
    const devices = messages.accountDevices;
    if (typeof devices === "object" && devices !== null && typeof devices.thisPhone === "string") {
      result = { ...result, accountDevices: { ...devices, thisPhone: deviceNoun(devices.thisPhone, language) } };
    }
    const notices = messages.settingsNotifications;
    if (typeof notices === "object" && notices !== null && typeof notices.calendarPhoneNoticeKinds === "string") {
      result = {
        ...result,
        settingsNotifications: {
          ...notices,
          calendarPhoneNoticeKinds: deviceNoun(notices.calendarPhoneNoticeKinds, language),
        },
      };
    }
    const cal = messages.calsettings;
    const held = typeof cal === "object" && cal !== null ? cal : {};
    const mail = held.mail;
    if (typeof mail === "object" && mail !== null && typeof mail.phoneOfferNote === "string") {
      result = {
        ...result,
        calsettings: { ...held, mail: { ...mail, phoneOfferNote: deviceNoun(mail.phoneOfferNote, language) } },
      };
    }
    return result;
  };
  try {
    return { load, locale, messages: await load(locale) };
  } catch {
    const other = locale === "de" ? "en" : "de";
    const messages = await load(other).catch(() => null);
    return messages && { load, locale: other, messages };
  }
}
