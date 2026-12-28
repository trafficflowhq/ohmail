import { deviceNoun } from "../../src/i18n/device";
import type { Locale, Messages } from "@ohmail/app/text";

export type LoadCatalogue = (locale: Locale) => Promise<Messages>;

export interface PageCatalogue {
  readonly locale: Locale;
  readonly messages: Messages;
  readonly load: LoadCatalogue;
}

/** The tree with every string leaf named as an iPad. */
function deviceTree(tree: Messages, locale: Locale): Messages {
  const out: Record<string, string | Messages> = {};
  for (const [key, value] of Object.entries(tree)) {
    out[key] = typeof value === "string" ? deviceNoun(value, locale) : deviceTree(value, locale);
  }
  return out;
}

/** Missing local file at startup. Keep the saved choice for the next launch. */
export async function openCatalogue(read: LoadCatalogue, locale: Locale, pad = false): Promise<PageCatalogue | null> {
  const load: LoadCatalogue = async (language) => {
    const messages = await read(language);
    if (!pad) return messages;
    let result = messages;
    for (const name of ["servers", "phoneDoor"] as const) {
      const part = result[name];
      if (typeof part === "object" && part !== null) {
        result = { ...result, [name]: deviceTree(part, language) };
      }
    }
    const settings = messages.phoneSettings;
    if (typeof settings === "object" && settings !== null) {
      const copy: Record<string, string | Messages> = { ...settings };
      for (const name of ["thisPhone", "companion"]) {
        const part = copy[name];
        if (typeof part === "object" && part !== null) copy[name] = deviceTree(part, language);
      }
      result = { ...result, phoneSettings: copy };
    }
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
