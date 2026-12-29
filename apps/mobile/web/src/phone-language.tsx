import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { PageCatalogue } from "./page-catalogue";
import { TextProvider, useLocale, useTextLookup, useTimeZone, type Locale } from "@ohmail/app/text";
import { setFormatWords, type FormatWords } from "@ohmail/app-logic/text";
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
      <TextProvider locale={locale} messages={messages} timeZone={timeZone}>
        <PhoneFormat>{children}</PhoneFormat>
      </TextProvider>
    </Language.Provider>
  );
}

/** Hands the rows' words register the phone language and zone before the first render reads them. */
function PhoneFormat({ children }: { readonly children: ReactNode }) {
  const locale = useLocale();
  const timeZone = useTimeZone();
  const lookup = useTextLookup();
  const words = useMemo<FormatWords>(
    () => ({
      locale: () => locale,
      zone: () => timeZone,
      translatorOf: (namespace) => {
        const t = lookup(namespace);
        return (key, values) => (t.has(key) ? t(key, values) : "");
      },
    }),
    [locale, timeZone, lookup],
  );
  setFormatWords(words);
  useLayoutEffect(() => {
    setFormatWords(words);
    return () => setFormatWords(null);
  }, [words]);
  return <>{children}</>;
}

export const usePhoneLanguage = () => useContext(Language);
