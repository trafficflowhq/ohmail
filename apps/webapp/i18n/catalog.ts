import type { AppLocale } from "../app/shell/locale";

export type Messages = { [key: string]: string | Messages };

// Webpack and the desktop message filter fill German over English at build time.
// Keep the imports separate so each locale has its own content-hashed file.
const catalogues: Record<AppLocale, () => Promise<{ default: unknown }>> = {
  en: () => import("../messages/en.json"),
  de: () => import("../messages/de.json"),
};

/** The first screen already has the right language. Let the shell retry a missing chunk. */
export async function loadWholeCatalog(locale: AppLocale): Promise<Messages> {
  return (await catalogues[locale]()).default as Messages;
}

/** Server renders and switches retain their English fallback on a failed German import. */
export async function loadCatalog(locale: AppLocale): Promise<Messages> {
  try {
    return await loadWholeCatalog(locale);
  } catch (error) {
    if (locale === "en") throw error;
    return loadWholeCatalog("en");
  }
}
