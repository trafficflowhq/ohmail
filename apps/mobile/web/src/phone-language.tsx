import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { PageCatalogue } from "./page-catalogue";
import { TextProvider, type Locale } from "@ohmail/app/text";
import type { GeneralSettingsProps } from "@ohmail/app/settings/browser";

type Choice = "en" | "de" | null;
export interface PhoneLanguageDoor {
  readonly choice: Choice;
  set(next: Choice): Promise<Locale>;
}

const Language = createContext<GeneralSettingsProps["language"]>(null);

export function PhoneLanguage({ door, catalogue, timeZone, children }: {
  readonly door: PhoneLanguageDoor;
  readonly catalogue: PageCatalogue;
  readonly timeZone: string;
  readonly children: ReactNode;
}) {
  const [{ locale, choice, messages }, setLanguage] = useState({
    locale: catalogue.locale, choice: door.choice, messages: catalogue.messages,
  });
  const [busy, setBusy] = useState(false);
  const languages = useMemo(() => ({
    value: choice ?? "system",
    choices: ["system", "en", "de"],
    local: true,
    busy,
    async set(next: string) {
      if (next !== "system" && next !== "en" && next !== "de") return;
      const choice = next === "system" ? null : next;
      setBusy(true);
      try {
        // Check an explicit choice before saving it. Only native can resolve System.
        const selected = choice && await catalogue.load(choice);
        const locale = await door.set(choice);
        const messages = selected && locale === choice ? selected : await catalogue.load(locale);
        setLanguage({ locale, choice, messages });
      } finally {
        setBusy(false);
      }
    },
  }), [busy, catalogue, choice, door]);
  // Screen readers pronounce by the document root's language: it follows the resolved locale, never the pending choice.
  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <Language.Provider value={languages}>
      <TextProvider locale={locale} messages={messages} timeZone={timeZone}>{children}</TextProvider>
    </Language.Provider>
  );
}

export const usePhoneLanguage = () => useContext(Language);
