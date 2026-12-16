"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Answer, StorageDoor, StorageWord } from "@ohmail/app/account";
import type { StorageAddon } from "@ohmail/app/account/storage";
import { ApiError, account, accessFeedFor, accessStorage, apiConfigured, onAccessFeed } from "../../api-client";
import { SELF_HOST_BUILD } from "../../hello";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { storageFiguresOf, formatStoragePrice, type StorageSaying } from "../../shell/storage-state";
import { activeFormatZone } from "../../shell/locale";
import { leaveForManagePage } from "./manage-navigation";

export { storageFiguresOf, type StorageRoster, type StorageSaying } from "../../shell/storage-state";

/** The change's answer from the server's: an address leaves; none, or any refusal but the two read here, is "failed". */
async function changeOver(
  lang: "de" | "en", expectedOwner: string | null | undefined, addon?: StorageAddon,
): Promise<Answer<"left", StorageWord>> {
  try {
    const url = (await account.manageLinkChange({ lang, ...(addon ? { addon } : {}) }, expectedOwner))?.url;
    if (typeof url === "string" && url.length > 0) {
      leaveForManagePage(url, activeFormatZone());
      return { ok: true, value: "left" };
    }
    return { ok: false, word: "failed" };
  } catch (err) {
    const code = err instanceof ApiError && err.status === 403 ? err.code : null;
    // Every `step_up_required` asks the factor: the group's machine says a second one as the refusal it is.
    if (code === "step_up_required") return { ok: false, word: "factor" };
    return { ok: false, word: code === "email_unverified" ? "unverified" : "failed" };
  }
}

/**
 * THE WEB'S STORAGE DOOR. The figures are the access answer this tab already holds for the account the shell hands
 * in (`host.session.scope`), never one read from the browser's jar, and nothing is asked to draw them. The switch
 * writes `PATCH /account/storage {mail}` and, once taken, asks the access answer fresh. The change mints the page
 * that may change the plan (`POST /account/manage-link/change`) and leaves for it in this tab with no
 * referrer: the address never leaves this file.
 */
export function useStorageDoor(scope: string | null, owner: string | null | undefined = scope ?? undefined): StorageDoor {
  const t = useTranslations("settings");
  const locale = useLocale();
  const lang = locale === "de" ? "de" : "en";
  const roster = useMailboxFacts();
  const entry = useSyncExternalStore(onAccessFeed, () => accessFeedFor(scope), () => null);
  const facts = useMemo(
    () => (SELF_HOST_BUILD || !apiConfigured() ? null : accessStorage(entry?.answer)),
    [entry],
  );
  const figures = useMemo(() => {
    if (facts === null) return null;
    const price: StorageSaying["price"] = (amount, offer) =>
      t(offer.interval === "year" ? "storagePriceYear" : "storagePriceMonth", {
        price: formatStoragePrice(amount, offer.currency, locale),
      });
    return storageFiguresOf(facts, { locale, roster, price });
  }, [facts, locale, roster, t]);
  const signal = useMemo(() => ({ read: () => figures, subscribe: () => () => {} }), [figures]);
  const setMail = useCallback(async (on: boolean): Promise<boolean> => {
    try {
      await account.storage({ mail: on }, owner);
    } catch {
      return false;
    }
    void account.access({ fresh: true }).catch(() => {
      /* the switch holds what was written */
    });
    return true;
  }, [owner]);
  const change = useCallback((addon?: StorageAddon) => changeOver(lang, owner, addon), [lang, owner]);
  return useMemo(() => ({ figures: signal, setMail, change }), [signal, setMail, change]);
}
