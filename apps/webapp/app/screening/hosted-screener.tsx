"use client";

import { useTranslations } from "next-intl";
import { useConsent } from "@ohmail/app-logic/consent";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { hasLiveMailbox, useSeedOfferHere } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import { useFrame } from "@ohmail/app/frame";
import { ScreenerPane, screenerOffers } from "@ohmail/app/settings/screener";
import { useScreenerLearningSettings, useScreenerWindowSetting, useSuggestionSettings, useUnsubscribeSetting } from "@ohmail/app/settings/browser";
import { useScreeningPreference, useFiledLetters } from "../(product)/mailbox/use-screening-preferences";

/** The Screener pane over the host's own screening wires: the web's pane and the desktop's hosted connection. */
export function useHostedPreference() {
  const { host } = useFrame();
  return useScreeningPreference(host.wires.screening);
}

export function HostedScreenerPane({ ohbox }: Pick<ReturnType<typeof useHostedPreference>, "ohbox">) {
  const { host } = useFrame();
  const offers = screenerOffers(host);
  const consent = useConsent();
  const { mailboxes } = useMailState();
  const seed = useSeedOfferHere();
  const unsubscribe = useUnsubscribeSetting();
  const window = useScreenerWindowSetting();
  const learning = useScreenerLearningSettings();
  const t = useTranslations("seed");
  const filed = useFiledLetters(host.wires.autoFiled);
  const suggestions = useSuggestionSettings(offers.suggest === "priced" || host.capabilities.suggest === "pressed", host.capabilities.service === "managed", host.capabilities.rulesMarked);
  return <ScreenerPane model={{
    ohbox: ohbox && { ...ohbox, holdLeave: (ask) => host.device.address.holdLeave(ask, "#/settings/screener") },
    filed, ...suggestions, ownSuggest: null, learning,
    window,
    unsubscribe,
    review: offers.review && seed && consent.known && hasLiveMailbox(mailboxes) === true ? {
      said: { label: t("settingsLabel"), body: t("reopenBody"), action: t("reopenAction") }, open: seed.reopen,
    } : null,
  }} />;
}
