"use client";

/**
 * The language control, as a context — the one thing Settings needs that neither host can give it directly.
 * `SettingsView` is shared and may not import `app/api-client` (the publish denies it); every other control there
 * takes an injected `ReactNode`, but the language row is the one control both surfaces genuinely have — a standalone
 * install has no account but still has a language, so a Cloud-injected node would leave the desktop with no selector.
 * So the ROW is shared and the PERSISTENCE is injected — a context, not a prop, because the provider sits at the root
 * and the row eleven levels down. Cloud: write the account (`PATCH /consent/settings`), then swap the catalogue;
 * desktop: swap the catalogue, `localStorage` is the whole persistence. Absent provider ⇒ `useAppLocale()` is `null`
 * ⇒ the row is not drawn — the honest degradation, and forty-odd provider-less unit tests keep working.
 */

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useLocale, useMessages, useTimeZone } from "next-intl";
import { TextProvider, useTextProvided } from "@ohmail/app/text";
import { activeFormatZone, setActiveFormatZone, type AppLocale } from "./locale";

export interface LocaleControls {
  /** The locale being rendered right now — what the selector shows as chosen. */
  locale: AppLocale;
  /** The offered set, in the order the selector draws them. */
  locales: readonly AppLocale[];
  /**
   * Switch. Resolves when the new catalogue is rendering; REJECTS when the account write failed,
   * in which case the locale has NOT changed — the same "resolve to what the database holds"
   * contract `useConsentState`'s setters keep, and for the same reason: a control that silently
   * did nothing is the failure a user cannot report.
   */
  setLocale: (next: AppLocale) => Promise<void>;
  /**
   * Apply the account's language without writing it back — the boot adoption, a separate verb so it
   * never PATCHes the value it just read. The HOST decides what it may move: on the Cloud the
   * account wins over what this browser remembered, except against a write this tab made (an older
   * read does not undo a press); an `install` host keeps a language it already holds and takes the
   * account's only while it holds none. Local-only either way. `AppShell` is the only caller.
   */
  adoptLocale: (next: AppLocale, holds?: () => boolean) => Promise<void>;
  /** A switch is in flight — the selector disables itself rather than queueing two. */
  busy: boolean;
  /**
   * How far the choice reaches, because the row says so and the two hosts differ. `account` — the
   * preference is written to the account and follows the person to every browser ("Applies to this
   * app everywhere you sign in"). `install` — `localStorage` IS the persistence: that is the
   * desktop on BOTH its doors — the Cloud adapter is aliased out of the bundle and `apiConfigured()`
   * is false, so even an install pointed at a hosted account writes the language nowhere but here;
   * the account-wide sentence was rendered there anyway, and it was false. REQUIRED rather than
   * defaulted: a default would have to be `account`, the claim that is wrong on the surface most
   * likely to be added next, and an absent field would select it silently.
   */
  scope: "account" | "install";
}

export const LocaleContext = createContext<LocaleControls | null>(null);

/** `null` where no host wired a provider — the demo's bare panes, and unit tests. */
export function useAppLocale(): LocaleControls | null {
  return useContext(LocaleContext);
}

/**
 * The machine's zone, read once for the render and re-read when the window comes back — a laptop that
 * travelled during a long focus change has a new zone by the time it is looked at. The register is
 * updated first, so a non-hook reader (`format.ts`) formats with the new zone on the same pass.
 */
function readSystemZone(): string {
  const next = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  // The register moves with the read, so a remount without a focus event leaves
  // row stamps in the old zone. Writes only in a browser; a server render stays read-only.
  if (typeof window !== "undefined" && next !== activeFormatZone()) {
    setActiveFormatZone(next);
  }
  return next;
}

export function useSystemTimeZone(): string {
  const [zone, setZone] = useState(readSystemZone);
  useEffect(() => {
    const refresh = (): void => {
      setZone(readSystemZone());
    };
    const shown = (): void => {
      if (document.visibilityState !== "hidden") refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", shown);
    };
  }, []);
  return zone;
}

/**
 * The frame's text reader, where the host brought none: over the catalogue, language and zone of the intl provider
 * the entry stands under. The hosts' locale shells bring their own (the web's knows when the catalogue is still on
 * its way); a mount with only the intl provider above gets this one.
 */
export function TextFromIntl({ children }: { children: ReactNode }): ReactNode {
  const provided = useTextProvided();
  const locale = useLocale();
  const messages = useMessages();
  const timeZone = useTimeZone() ?? "UTC";
  if (provided) return children;
  return (
    <TextProvider locale={locale === "de" ? "de" : "en"} messages={messages as Parameters<typeof TextProvider>[0]["messages"]} timeZone={timeZone}>
      {children}
    </TextProvider>
  );
}
