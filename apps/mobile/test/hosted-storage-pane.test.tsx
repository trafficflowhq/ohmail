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
