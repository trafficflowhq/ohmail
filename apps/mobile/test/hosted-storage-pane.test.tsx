/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { layoutPlan } from "@ohmail/app/frame";
import { TextProvider } from "@ohmail/app/text";
import settingsEn from "../../../packages/app/messages/settings.en.json";
import settingsDe from "../../../packages/app/messages/settings.de.json";
import phoneEn from "../../../packages/app/messages/phone.en.json";
import phoneDe from "../../../packages/app/messages/phone.de.json";
import accountEn from "../../../packages/app/messages/account-subscription.en.json";
import accountDe from "../../../packages/app/messages/account-subscription.de.json";
import frameEn from "../../../packages/app/messages/frame.en.json";
import frameDe from "../../../packages/app/messages/frame.de.json";
import { accountDataPanes } from "../web/src/account-data-panes";
import type { Bridge } from "../web/src/bridge";

const en = { ...frameEn, ...accountEn, ...phoneEn, ...settingsEn };
const de = { ...frameDe, ...accountDe, ...phoneDe, ...settingsDe };
const plan = layoutPlan({ width: 390, height: 850, pointer: "coarse", posture: "flat", reducedMotion: false });

afterEach(cleanup);

describe.each([
  { locale: "en", messages: en, head: "Your storage is full.", line: "Some letters’ text stays on your mail server." },
  { locale: "de", messages: de, head: "Dein Speicher ist voll.", line: "Der Text einiger Nachrichten bleibt auf deinem Mailserver." },
] as const)("hosted phone Storage in $locale", ({ locale, messages, head, line }) => {
  it("shows the full state and where to change the plan", async () => {
    const access = {
      metered: true, access: "open",
      lifecycle: { state: "trialing", closedReason: null },
      storage: { usedBytes: 999, limitBytes: 1_000, card: "full", emptyingNow: true, withheldOnArrival: 2 },
    };
    const bridge = {
      request: async (_kind: string, ask: { path: string }) => ({
        status: 200, headers: [], body: {
          as: "text", text: JSON.stringify(ask.path === "/account/access" ? access : { items: [] }),
        },
      }),
    } as unknown as Bridge;
    const Storage = accountDataPanes(bridge, { setting: "managed", scope: "fixture" }).storage;
    if (typeof Storage !== "function") throw new Error("Storage pane is unavailable");
    const page = render(<TextProvider locale={locale} messages={messages} timeZone="UTC">
      <Storage plan={plan} keysHere />
    </TextProvider>);
    expect(await page.findByText(head)).toBeTruthy();
    expect(page.getByText(line)).toBeTruthy();
    expect(page.getByText(messages.settings.storageManageAtSite)).toBeTruthy();
  });
});

it("shares the phone's access read across Subscription, Storage and AI", async () => {
  const words = { ...en, ...(await import("../../../packages/app/messages/settings-menu.en.json")).default, ...(await import("../../../packages/app/messages/settings-ai.en.json")).default };
  let reads = 0;
  const bridge = {
    request: async () => {
      reads++;
      return { status: 200, headers: [], body: { as: "text", text: JSON.stringify({
        metered: true, access: "open", lifecycle: { state: "active" }, aiEnabled: false,
        storage: { usedBytes: 300, limitBytes: 1000, offer: { current: { plan: "solo" }, interval: "year" } },
      }) } };
    },
  } as unknown as Bridge;
  const parts = accountDataPanes(bridge, { setting: "managed", scope: "fixture" });
  function Rows() {
    const plan = parts.useBillingSummary?.();
    const storage = parts.useStorageSummary?.();
    const ai = parts.useAiSummary?.();
    return <div>{[plan?.value, plan?.detail, storage?.value, ai?.value].filter(Boolean).join(" · ")}</div>;
  }
  const page = render(<TextProvider locale="en" messages={words} timeZone="UTC"><parts.Above><Rows /></parts.Above></TextProvider>);
  expect(page.container.textContent).toBe("");
  expect(await page.findByText("Solo · Yearly · 30% · Off")).toBeTruthy();
  expect(reads).toBe(1);
});

it.each([
  ["en", 12_844_000_000, "99%"], ["de", 12_844_000_000, "99 %"], ["en", 12_884_901_888, "100%"], ["en", 12_999_000_000, "100%"], ["en", 0, "0%"],
] as const)("the Storage row in %s at %i bytes of 12 GB says %s: never full while there is room", async (locale, usedBytes, said) => {
  const bridge = { request: async () => ({ status: 200, headers: [], body: { as: "text", text: JSON.stringify({
    metered: true, access: "open", storage: { usedBytes, limitBytes: 12_884_901_888 },
  }) } }) } as unknown as Bridge;
  const parts = accountDataPanes(bridge, { setting: "managed", scope: "fixture" });
  const Row = () => <div>{parts.useStorageSummary?.()?.value ?? ""}</div>;
  const page = render(<TextProvider locale={locale} messages={locale === "de" ? de : en} timeZone="UTC"><parts.Above><Row /></parts.Above></TextProvider>);
  expect((await page.findByText(/%/)).textContent?.replace(/\u00a0/g, " ")).toBe(said);
});
