import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { TextProvider, type Messages } from "@ohmail/app/text";

import { tellShellLanguage } from "./shell-language.js";
import { LocaleContext, useAppLocale, useSystemTimeZone, type LocaleControls } from "../../webapp/app/shell/LocaleContext.js";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  LOCALES,
  readStoredLocale,
  rememberLocale,
  setActiveCatalog,
  type AppLocale,
} from "../../webapp/app/shell/locale.js";
import { onLocalStorageChanged } from "@ohmail/app-logic/storage/durable";

// Two labels embedded in each entry, available even if both chunk reads fail.
declare const __OHMAIL_LANGUAGE_RECOVERY__: Record<AppLocale, { title: string; action: string }>;

// Vite filters and fills each local file before it is packaged.
async function loadWholeCatalog(locale: AppLocale): Promise<Messages> {
  const file = locale === "de" ? await import("../../webapp/messages/de.json") : await import("../../webapp/messages/en.json");
  return file.default as Messages;
}

// Resolve the stored language before mounting the frame. Both files ship with the
// window. If one is unavailable, use the other without overwriting the preference.
async function openCatalogue(locale: AppLocale) {
  try {
    return { locale, messages: await loadWholeCatalog(locale) };
  } catch {
    const other: AppLocale = locale === "en" ? "de" : "en";
    return { locale: other, messages: await loadWholeCatalog(other) };
  }
}

const preferred = readStoredLocale() ?? DEFAULT_LOCALE;
const initial = await openCatalogue(preferred).catch(() => null);

/** The controls this provider stands, read where a window's host record hands them to the frame. */
export { useAppLocale };

export function DesktopLocale({ children }: { children: ReactNode }) {
  if (!initial) {
    const recovery = __OHMAIL_LANGUAGE_RECOVERY__[preferred];
    return (
      <div className="gate" lang={preferred}>
        <div className="gate-card">
          <h1>{recovery.title}</h1>
          <button onClick={() => window.location.reload()}>{recovery.action}</button>
        </div>
      </div>
    );
  }
  return <LoadedLocale initial={initial}>{children}</LoadedLocale>;
}

function LoadedLocale({ initial, children }: {
  initial: { locale: AppLocale; messages: Messages };
  children: ReactNode;
}) {
  const [{ locale, messages }, setCatalogue] = useState(initial);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void tellShellLanguage(locale);
  }, [locale]);

  /* The non-hook register, set during render for `format.ts` — see `LocaleShell`'s note, which
     carries the whole argument for why this is not an effect. */
  const last = useRef<Messages | null>(null);
  if (last.current !== messages) {
    last.current = messages;
    setActiveCatalog(locale, messages);
  }

  /* `<html lang>` on the same pass, not in an effect — see `LocaleShell`'s note for the whole
     argument. It matters more here than there: the attribute selects the action bar's per-locale
     breakpoints (`shell/action-bar.css`), and this shell has no server render to make the first
     paint agree, so an effect meant a German launch painted German labels against the English
     rungs for a frame. Idempotent and guarded, exactly like the register above. */
  const lastLang = useRef<string | null>(null);
  if (lastLang.current !== locale) {
    lastLang.current = locale;
    document.documentElement.lang = locale;
  }

  /* THE INSTALL'S LANGUAGE STANDS. The hosted door's consent read carries the account's language
     and the shared shell adopts it — but this host writes the language nowhere else, so an adopted
     account answer put back every press of English and returned at each launch. A language this
     install holds (pressed here, or adopted once) outranks the account; an empty install takes it. */
  const holds = useRef<boolean | null>(null);
  if (holds.current === null) holds.current = readStoredLocale() !== null;

  const request = useRef(0);
  const apply = useCallback(async (next: AppLocale, automatic = false): Promise<void> => {
    const current = ++request.current;
    setBusy(true);
    try {
      const messages = await loadWholeCatalog(next);
      if (request.current !== current) return;
      // A language stored while this automatic load was in flight outranks it; a press always applies.
      if (automatic && readStoredLocale() !== null) return;
      holds.current = true;
      rememberLocale(next);
      setCatalogue({ locale: next, messages });
    } finally {
      if (request.current === current) setBusy(false);
    }
  }, []);
  const adopt = useCallback(async (next: AppLocale): Promise<void> => {
    if (holds.current || readStoredLocale() !== null) return;
    // Automatic adoption has no caller to display a failure. Keep the installed language.
    await apply(next, true).catch(() => undefined);
  }, [apply]);

  /* ANOTHER WINDOW'S CHANGE FOLLOWS. A reader opened in its own window never saw the press; the
     storage event is its only news. Nothing is stored, adopted or announced here — the window that
     stored already did that; this one only paints what is there now. A press made in the meantime
     moves `request`, so this answer gives way to it. */
  useEffect(() => {
    let active = true;
    const stop = onLocalStorageChanged((key) => {
      if (key !== LOCALE_STORAGE_KEY) return;
      const next = readStoredLocale();
      if (next === null || next === locale) return;
      const taken = request.current;
      void loadWholeCatalog(next).then(
        (messages) => {
          if (!active || request.current !== taken) return;
          if (readStoredLocale() !== next) return;
          holds.current = true;
          setCatalogue({ locale: next, messages });
        },
        () => {
          /* The catalogue stays as it stands: a failed read is not a language change. */
        },
      );
    });
    return () => {
      active = false;
      stop();
    };
  }, [locale]);

  const controls = useMemo<LocaleControls>(
    () => ({
      locale,
      locales: LOCALES,
      /* No account write on either verb: this build has none. The press applies; the adoption
         applies only to an install that holds no language yet. */
      setLocale: apply,
      adoptLocale: adopt,
      busy,
      /* THIS INSTALL, and on the hosted door too. The header above states why: the Cloud adapter is
         aliased out of this bundle and `apiConfigured()` is false, so `localStorage` is not a
         fallback for an account preference — it IS the preference. The shared row said "applies to
         this app everywhere you sign in" here, which promised a sync no code performs. */
      scope: "install" as const,
    }),
    [locale, apply, adopt, busy],
  );

  const zone = useSystemTimeZone();
  return (
    <LocaleContext.Provider value={controls}>
      <IntlProvider
        locale={locale}
        messages={messages}
        timeZone={zone}
      >
        {/* The frame's reader, over the same catalogue, language and zone as the intl provider (`@ohmail/app/text`). */}
        <TextProvider locale={locale} messages={messages} timeZone={zone}>
          {children}
        </TextProvider>
      </IntlProvider>
    </LocaleContext.Provider>
  );
}
