import type { Locale, Messages } from "@ohmail/app/text";

export type LoadCatalogue = (locale: Locale) => Promise<Messages>;

export interface PageCatalogue {
  readonly locale: Locale;
  readonly messages: Messages;
  readonly load: LoadCatalogue;
}

/** Missing local file at startup. Keep the saved choice for the next launch. */
export async function openCatalogue(load: LoadCatalogue, locale: Locale): Promise<PageCatalogue | null> {
  try {
    return { load, locale, messages: await load(locale) };
  } catch {
    const other = locale === "de" ? "en" : "de";
    const messages = await load(other).catch(() => null);
    return messages && { load, locale: other, messages };
  }
}
