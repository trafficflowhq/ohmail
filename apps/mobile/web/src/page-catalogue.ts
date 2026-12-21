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
    const devices = messages.accountDevices;
    if (!pad || typeof devices !== "object" || typeof devices.thisPhone !== "string") return messages;
    return { ...messages, accountDevices: { ...devices, thisPhone: deviceNoun(devices.thisPhone, language) } };
  };
  try {
    return { load, locale, messages: await load(locale) };
  } catch {
    const other = locale === "de" ? "en" : "de";
    const messages = await load(other).catch(() => null);
    return messages && { load, locale: other, messages };
  }
}
