/** @vitest-environment jsdom */
/**
 * THE PHONE'S SUBSCRIPTION PANE IN THE DAYS AFTER A TRIAL: nobody has paid yet, so no payment can be overdue. It says
 * what the web says of the same account.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TextProvider } from "@ohmail/app/text";
import { layoutPlan } from "@ohmail/app/frame";
import subscriptionEn from "../../../packages/app/messages/account-subscription.en.json";
import subscriptionDe from "../../../packages/app/messages/account-subscription.de.json";
import phoneEn from "../../../packages/app/messages/phone.en.json";
import phoneDe from "../../../packages/app/messages/phone.de.json";
import frameEn from "../../../packages/app/messages/frame.en.json";
import frameDe from "../../../packages/app/messages/frame.de.json";
import { accountDataPanes } from "../web/src/account-data-panes";
import type { Bridge } from "../web/src/bridge";

const PHONE = layoutPlan({ width: 390, height: 850, pointer: "coarse", posture: "flat", reducedMotion: false });

const WORDS = {
  en: { ...frameEn, ...subscriptionEn, ...phoneEn },
  de: { ...frameDe, ...subscriptionDe, ...phoneDe },
};

afterEach(cleanup);

it.each([
  { locale: "en" as const, state: "grace", says: "Trial ended" },
  { locale: "de" as const, state: "grace", says: "Testphase abgelaufen" },
  { locale: "en" as const, state: "past_due", says: "Payment overdue" },
  { locale: "de" as const, state: "past_due", says: "Zahlung überfällig" },
])("$state in $locale: $says", async ({ locale, state, says }) => {
  const access = { metered: true, access: "open", lifecycle: { state, graceUntil: "2027-01-04T00:00:00.000Z" } };
  const bridge = {
    request: async () => ({ status: 200, headers: [], body: { as: "text", text: JSON.stringify(access) } }),
  } as unknown as Bridge;
  const Billing = accountDataPanes(bridge, { setting: "managed", scope: "fixture" }).billing;
  if (typeof Billing !== "function") throw new Error("no Subscription pane");
  const pane = render(
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="UTC">
      <Billing plan={PHONE} keysHere />
    </TextProvider>,
  );
  expect(await pane.findByText(says)).toBeTruthy();
});
