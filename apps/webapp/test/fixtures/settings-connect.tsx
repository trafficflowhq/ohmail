import { createElement as h } from "react";
import type { Root } from "react-dom/client";
import { act, fireEvent, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { MailGround, mailSettings, mailStages, NO_PANE_PARTS } from "@ohmail/app/mail";
import type { ConsentWire, FirstRunWire, HostContract } from "@ohmail/app/host";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import { fakeAddress } from "../../../../packages/app/test/support/fake-window.js";
import { fakeMail } from "../../../../packages/app/test/reader/support/mail.js";
import { fakePane, ok } from "../../../../packages/app/test/mailboxes/pane/support.js";
import { MailFrame } from "../../app/shell/browser-mail";
import { TextFromIntl } from "../../app/shell/LocaleContext";
import messages from "../../messages/en.json";
import deMessages from "../../messages/de.json";

export async function openSettingsConnect(
  host: HTMLDivElement, root: Root, locale: "en" | "de" = "en",
): Promise<HTMLDivElement> {
  const [{ WEB_MAIL_PARTS }, { webConnectWire }] = await Promise.all([
    import("../../app/(product)/mailbox/mail-parts"),
    import("../../app/(product)/mailbox/connect-wire"),
  ]);
  const account = "connect-fixture";
  const settings = mailSettings({ ...NO_PANE_PARTS, mailboxes: WEB_MAIL_PARTS.paneParts.mailboxes });
  const steps = mailStages(WEB_MAIL_PARTS.stageParts);
  const allow = ok({ emailVerified: true, access: null });
  const { wire } = fakePane({ list: [ok([])], allowance: [allow] });
  const connect = webConnectWire({ owner: () => account, returned: "page" });
  const firstRun = {
    ai: "unset", probe: connect.probe, connect: connect.connect,
    organize: async () => "stored", complete: async () => {}, setAiEnabled: async () => {},
    probeReason: () => null, probeMessage: () => null,
  } as unknown as FirstRunWire;
  const consent = { state: async () => ({
    seedConfirmedAt: new Date(Date.UTC(2026, 10, 1)).toISOString(),
    dormancyDays: 60, blockRemoteImagesAt: null, loadTrackingPixelsAt: null,
    onboardingCompletedAt: new Date(Date.UTC(2026, 10, 2)).toISOString(), screeningBaselineAt: null,
  }) } as unknown as ConsentWire;
  const engine = Object.assign(fakeMail([]).engine, { storeCoverage: () => ({ state: "unknown" as const }) });
  const { host: testHost } = fakeHost({
    engine, service: "managed", scope: account, account, above: MailGround,
    address: fakeAddress("#/settings/mailboxes"), places: { settings }, stages: steps,
    features: { mailboxes: { name: "mailboxes", render: () => null } },
    mailboxes: async () => [], wires: { mailboxes: wire, connect, firstRun, consent },
  });
  const frame: HostContract = {
    ...testHost, capabilities: { ...testHost.capabilities, firstRunDoor: "cloud", mailboxes: "here" },
  };
  const words = locale === "de" ? deMessages : messages;
  await act(async () => {
    root.render(h(NextIntlClientProvider, {
      locale, messages: words, timeZone: "UTC",
      children: h(TextFromIntl, {
        children: h(ThemeProvider, { children: h(ToastHost, { children: h(MailFrame, { host: frame }) }) }),
      }),
    }));
  });
  await within(host).findByRole("region", { name: words.settings.mailboxes });
  // The page's own press stands at its foot, outside the scrolled region.
  const add = await within(host).findByRole("button", { name: words.mailboxes.connect });
  await act(async () => { fireEvent.click(add); });
  const dialog = await within(host).findByRole<HTMLDivElement>("dialog");
  await within(dialog).findByRole("button", { name: words.providerPicker.otherShort });
  return dialog;
}

export const addressField = (el: HTMLElement) => within(el).queryByRole<HTMLInputElement>("textbox", {
  name: (name) => [messages.onboarding.address, deMessages.onboarding.address].includes(name),
});
export const serverField = (el: HTMLElement, kind: "imap" | "smtp") => within(el).queryByRole<HTMLInputElement>("textbox", {
  name: (name) => [messages, deMessages].some((words) => words.onboarding[`${kind}Host`] === name),
});
export const secretField = (el: HTMLElement) => within(el).queryByLabelText<HTMLInputElement>(/password|passwort/i);
