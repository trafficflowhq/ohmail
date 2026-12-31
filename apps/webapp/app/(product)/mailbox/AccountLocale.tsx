"use client";

/**
 * The account half of the language preference — the account pane’s seam, one context deeper. `LocaleShell` owns the
 * local half (`localStorage`, the cookie, the catalogue swap) and sits above `/login` and `/join`, so it cannot write
 * an account; this component sits inside the Cloud shell, which supplies the account and its live guard.
 */

/**
 * A DECORATOR, not a second provider: it re-publishes `LocaleShell`'s controls with two methods replaced — `setLocale`
 * becomes "write the account, then apply" and `adoptLocale` refuses an answer older than that write, so there is
 * exactly one piece of state. Server first, not arbitrary:
 * `PATCH /consent/settings` happens BEFORE the catalogue swaps, and a failure rejects with the interface unchanged —
 * swap-then-undo would put the app in German for a second and leave the reader unable to say what their setting is;
 * the same rule every `consent-state.ts` setter keeps (resolve to what the database holds, never what the click
 * hoped).
 */

import { useMemo, useRef, type ReactNode } from "react";
import { LocaleContext, useAppLocale, type LocaleControls } from "../../shell/LocaleContext";
import { normalizeLocale, type AppLocale } from "../../shell/locale";
import { consent as consentApi } from "../../api-client";

type AccountLocaleProps = { children: ReactNode } & (
  | { owner?: undefined; ownerHolds?: never }
  | { owner: string | null; ownerHolds: (owner: string) => boolean }
);

export function AccountLocale({ children, owner, ownerHolds }: AccountLocaleProps) {
  const outer = useAppLocale();
  /* What this tab last wrote to the account, as its echo applied it. The shell adopts from its own
     consent read, which still holds the account's PREVIOUS answer until the next re-ask (and a boot
     read can land after the write): re-adopting that answer put German back on the first press of
     English, with the account already on English. It can also be a later choice made on another
     device. So an answer that disagrees with this tab's own write is asked for once more, and moves
     the page only where the account still says it; until a write, adoption is untouched. */
  const written = useRef<{ owner: string | undefined; value: AppLocale } | null>(null);

  const controls = useMemo<LocaleControls | null>(() => {
    if (outer === null) return null;
    const holds = () => owner === undefined || (owner !== null && ownerHolds(owner));
    return {
      ...outer,
      scope: "account",
      setLocale: async (next: AppLocale): Promise<void> => {
        // Apply the stored preference after the account write succeeds.
        if (!holds()) throw new Error("The account has changed");
        const stored = await consentApi.setLocale(next, owner ?? undefined);
        // Older servers echoed null for English.
        const applied = normalizeLocale(stored) ?? "en";
        written.current = { owner: owner ?? undefined, value: applied };
        await outer.adoptLocale(applied, holds);
      },
      adoptLocale: async (next: AppLocale): Promise<void> => {
        const own = written.current;
        if (own && own.owner === owner && next !== own.value) {
          const now = await consentApi.state(owner ?? undefined).catch(() => null);
          if (written.current !== own || !holds() || normalizeLocale(now?.locale) !== next) return;
          written.current = null;
        }
        await outer.adoptLocale(next, holds);
      },
    };
  }, [outer, owner, ownerHolds]);

  /* No outer provider means no locale machinery at all — the demo's bare mount in a unit test.
     Rendering children unwrapped is the same honest degradation `useAppLocale` returning null is:
     no selector, English, nothing broken. */
  if (controls === null) return <>{children}</>;
  return <LocaleContext.Provider value={controls}>{children}</LocaleContext.Provider>;
}
