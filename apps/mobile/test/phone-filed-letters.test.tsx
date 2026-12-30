/** @vitest-environment jsdom */
/**
 * WHAT THE SCREENER FILED BY ITSELF, IN THE PHONE'S SETTINGS: the phone's Screener pane asks its host for the list and
 * draws it with its way back, as the web and the desktop do.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { mount } from "./_rendered-dom";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { NONE, type DeviceNotifications, type HostContract } from "@ohmail/app/host";
import { phoneHost, type PhoneSupplies } from "../web/src/host";
import { PhoneScreenerPane } from "../web/src/settings-panes";
import { EngineContext, type EngineBinding } from "@ohmail/app-logic/engine";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { FrameContext, type FrameInner } from "../../../packages/app/src/frame/commands.js";
import settingsEn from "../../../packages/app/messages/settings.en.json";
import screenerEn from "../../../packages/app/messages/screener.en.json";
import settingsScreenerEn from "../../../packages/app/messages/settings-screener.en.json";
import sharedEn from "../../../packages/app/messages/shared.en.json";

const WORDS = {
  ...(settingsEn as Messages), ...(screenerEn as Messages),
  ...(settingsScreenerEn as Messages), ...(sharedEn as Messages),
};

const mounted: Array<{ unmount(): void }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
  document.body.innerHTML = "";
  localStorage.clear();
});

/** The one filed letter the account holds, as the server's page answers it. */
const PAGE = {
  items: [{
    messageId: "m-1", from: "Nordwind Billing", subject: "Your invoice",
    to: "ohmail/News", filedAt: "2026-12-28T09:00:00.000Z", why: null, brand: null,
  }],
  more: false,
  max: 100,
};

function draw(node: Parameters<typeof mount>[0]): { el: HTMLElement } {
  const view = mount(node);
  mounted.push(view);
  return view;
}

/** The pane's views are loaded apart: wait until `text` stands. */
const shows = (el: HTMLElement, text: string) =>
  vi.waitFor(
    async () => {
      await act(async () => undefined);
      expect(el.textContent).toContain(text);
    },
    { timeout: 10_000 },
  );
const press = (el: HTMLElement, name: string) =>
  act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === name)!.click());

/** The providers the pane's hooks read, each answered; the pane under test is the real one. */
function providers(host: HostContract, children: Parameters<typeof mount>[0]) {
  const engine = { named: "engine" } as unknown as HostContract["engine"];
  const binding = { engine, demo: false, serverDemo: false } as unknown as EngineBinding;
  const consent = {
    known: true, suggestionConsentKnown: true, autoSuggest: false, autoSuggestAt: null,
    autoUnsubscribe: false, standalone: false, autoActStorable: false, autoAct: false,
    canChangeSuggestions: () => false, setAutoSuggest: async () => undefined,
    setBlockAutoUnsubscribe: async () => undefined,
  } as never;
  const mailState = { mailboxes: [] } as never;
  const frame = {
    api: { host, commands: { go: () => undefined }, report: () => undefined },
  } as unknown as FrameInner;
  const inner = createElement(EngineContext.Provider, { value: binding },
    createElement(MailStateContext.Provider, { value: mailState },
      createElement(ConsentContext.Provider, { value: consent },
        createElement(FrameContext.Provider, { value: frame }, children))));
  return createElement(TextProvider, { locale: "en", timeZone: "UTC", messages: WORDS, children: inner });
}

const supplies = (mailFetch: PhoneSupplies["mailFetch"]): PhoneSupplies => ({
  signOut: async () => undefined,
  notifications: { named: "notifications" } as unknown as DeviceNotifications,
  frame: {
    places: NONE, stages: NONE, reader: NONE, above: NONE, overs: NONE,
    address: NONE, window: NONE, appearance: NONE, recover: NONE, calendar: NONE,
  } as unknown as PhoneSupplies["frame"],
  mailFetch,
  signals: {
    linkIn: NONE, posture: NONE, insets: NONE, keyboard: NONE, back: NONE, wake: NONE,
  } as unknown as PhoneSupplies["signals"],
});

describe("the phone's Screener settings", () => {
  const hostOver = (mailFetch: (path: string, init?: RequestInit) => Promise<Response>) =>
    phoneHost(
      { named: "engine" } as unknown as HostContract["engine"],
      {
        setting: "managed",
        scope: "phone-scope",
        accountId: "acct-1",
        build: { version: "2.0.0", commit: "abc" },
      },
      supplies(mailFetch as PhoneSupplies["mailFetch"]),
    );

  it("lists what was filed by itself, and puts a letter back through the host", async () => {
    const asked: string[] = [];
    let left = PAGE.items;
    const view = draw(
      providers(
        hostOver(async (path, init) => {
          asked.push(`${init?.method ?? "GET"} ${path}`);
          if (path === "/screener/auto-filed") return Response.json({ ...PAGE, items: left });
          if (init?.method === "POST") {
            left = [];
            return Response.json({ putBack: ["m-1"], requested: [] });
          }
          return Response.json({}, { status: 503 });
        }),
        createElement(PhoneScreenerPane),
      ),
    );
    await shows(view.el, "Filed automatically");
    expect(asked).toEqual(["GET /screener/auto-filed"]);
    await press(view.el, "Review");
    await shows(view.el, "Nordwind Billing · Your invoice · in News");
    await press(view.el, "Put back");
    await shows(view.el, "1 message goes back to your Screener");
    expect(asked.filter((line) => line.startsWith("POST"))).toEqual(["POST /screener/auto-filed/undo"]);
    expect(view.el.textContent).not.toContain("Nordwind Billing");
  });

  it("shows no list where the host cannot be asked", async () => {
    const view = draw(providers(hostOver(async () => Response.json({}, { status: 503 })), createElement(PhoneScreenerPane)));
    await shows(view.el, "Suggest for new senders");
    expect(view.el.textContent).not.toContain("Filed automatically");
  });
});
