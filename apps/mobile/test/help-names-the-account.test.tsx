/** @vitest-environment jsdom */
/**
 * THE ACCOUNT IN THE PHONE'S DIAGNOSTICS. A phone paired to a server stands behind a confirmed account, and the block a
 * person sends to support names it, as on the web and the desktop. A phone on its own names none.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { mount } from "./_rendered-dom";
import { TextProvider, type Messages } from "@ohmail/app/text";
import { NONE, type HostContract } from "@ohmail/app/host";
import { phoneHost, type PhoneSupplies } from "../web/src/host";
import { phoneHelpPane } from "../web/src/settings-panes";
import { EngineContext, type EngineBinding } from "@ohmail/app-logic/engine";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { WriteAbove } from "@ohmail/app/write";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import { FrameContext, type FrameInner } from "../../../packages/app/src/frame/commands.js";
import settingsEn from "../../../packages/app/messages/settings.en.json";
import sharedEn from "../../../packages/app/messages/shared.en.json";

const ACCOUNT = "3f2a9c1e-0b7d-4e55-9a10-2c3d4e5f6a7b";
const WORDS: Messages = { ...(settingsEn as Messages), ...(sharedEn as Messages) };

/** Assembled at run time: the address is what the block classifies and never writes. */
const MAILBOX = {
  id: "mb-1",
  address: ["ana", "example.net"].join("@"),
  status: "connected",
  errorCode: null,
  authKind: "password",
} as unknown as MailboxFacts;

const mounted: Array<{ unmount(): void }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
  document.body.innerHTML = "";
  localStorage.clear();
});

const drawn = (node: Parameters<typeof mount>[0]) => {
  const view = mount(node);
  mounted.push(view);
  return view;
};

const shows = (el: HTMLElement, text: string) =>
  vi.waitFor(
    async () => {
      await act(async () => undefined);
      expect(el.textContent).toContain(text);
    },
    { timeout: 10_000 },
  );

const supplies: PhoneSupplies = {
  signOut: async () => undefined,
  notifications: { named: "notifications" } as never,
  frame: {
    places: NONE, stages: NONE, reader: NONE, above: NONE, overs: NONE,
    address: NONE, window: NONE, appearance: NONE, recover: NONE, calendar: NONE,
  } as unknown as PhoneSupplies["frame"],
  mailFetch: (async () => Response.json({}, { status: 503 })) as PhoneSupplies["mailFetch"],
  signals: {
    linkIn: NONE, posture: NONE, insets: NONE, keyboard: NONE, back: NONE, wake: NONE,
  } as unknown as PhoneSupplies["signals"],
};

function providers(host: HostContract, children: Parameters<typeof mount>[0]) {
  const engine = { named: "engine" } as unknown as HostContract["engine"];
  const binding = { engine, demo: false, serverDemo: false } as unknown as EngineBinding;
  const consent = { known: true, faultReports: true } as never;
  const frame = { api: { host, commands: { go: () => undefined }, report: () => undefined } } as unknown as FrameInner;
  // The pane reads one thing from the composition above it: the press that opens the support mail.
  const writing = { writeSupport: () => undefined };
  const inner = createElement(
    EngineContext.Provider,
    { value: binding },
    createElement(MailStateContext.Provider, { value: { mailboxes: [MAILBOX] } as never },
      createElement(ConsentContext.Provider, { value: consent },
        createElement(FrameContext.Provider, { value: frame },
          createElement(WriteAbove, {
            writing: writing as never,
            beside: {} as never,
            children,
          })))),
  );
  return createElement(TextProvider, { locale: "en", timeZone: "UTC", messages: WORDS, children: inner });
}

describe("the phone's Help & contact", () => {
  it.each([
    ["managed", true],
    ["selfHosted", true],
    ["standalone", false],
  ] as const)("on a %s phone names the account: %s", async (setting, named) => {
    const host = phoneHost(
      { named: "engine" } as unknown as HostContract["engine"],
      { setting, scope: "phone-scope", accountId: ACCOUNT, build: { version: "2.1.28", commit: null } },
      supplies,
    );
    const view = drawn(providers(host, createElement(phoneHelpPane("android"))));
    await shows(view.el, "Diagnostics");
    expect(view.el.textContent!.includes(ACCOUNT)).toBe(named);
  });
});
