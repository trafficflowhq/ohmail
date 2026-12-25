"use client";

import { useState, type ReactNode } from "react";
import { LOCALES, type AppLocale } from "@ohmail/app-logic/text/locale";
import { Seg } from "@ohmail/ui/base";
import type { HostLanguage } from "../host/device.js";
import { NONE, type None } from "../host/contract.js";

/** The quiet language choice shared by the account doors and the first-run stage. */
export function LanguageSwitch({ language }: { language: HostLanguage | None | null }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (language === null || language === NONE || language.setLocale === undefined) return null;
  const changing = busy || language.busy === true;
  const choose = (next: AppLocale): void => {
    if (changing || next === language.locale) return;
    setFailed(false);
    setBusy(true);
    // The setter may throw before it returns a promise; catch covers both.
    void (async () => {
      try {
        await language.setLocale!(next);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    })();
  };
  const nameOf = (locale: AppLocale): string => (locale === "de" ? "Deutsch" : "English");
  return (
    <div aria-busy={changing}>
      <Seg
        label={language.languageAria ?? "Language"}
        value={language.locale}
        disabled={changing}
        fit="tight"
        quiet
        onChange={(next) => choose(next as AppLocale)}
        options={LOCALES.map((locale) => ({
          value: locale,
          label: locale.toUpperCase(),
          ariaLabel: `${locale.toUpperCase()} · ${nameOf(locale)}`,
          title: nameOf(locale),
        }))}
      />
      {failed ? <p role="alert">{language.languageFailed ?? "Couldn't save that — try again."}</p> : null}
    </div>
  );
}
