/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountLifecycle } from "../../app/api-client";
import { NONE } from "@ohmail/app/host";
import { OhmailEngine } from "@ohmail/client-engine";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { forgetOwner, rememberOwner } from "@ohmail/app-logic/storage/owner-cookie";
import type { SubscriptionModel } from "@ohmail/app/account";
import { fillOver, TextProvider, type Messages } from "@ohmail/app/text";
import { useSubscription } from "../../../../packages/app/src/account/subscription/index.js";
import { ThemeProvider, ToastHost } from "@ohmail/ui";
import { mailSettings, MailStateMount, NO_PANE_PARTS } from "@ohmail/app/mail";
import { ConsentContext, useConsentState } from "@ohmail/app-logic/consent";
import { fakeHost, NO_ENGINE } from "../../../../packages/app/test/support/fake-host.js";
import { fakeAddress } from "../../../../packages/app/test/support/fake-window.js";
import ownDe from "../../../../packages/app/messages/account-subscription.de.json";
import ownEn from "../../../../packages/app/messages/account-subscription.en.json";
import { de, en, json, OFFLINE, published, refusal, serve, settle, type Server } from "./storage-harness";
import { NEAR, OFFER, open } from "./storage-fixtures";

/**
 * SETTINGS › SUBSCRIPTION OVER THE WEB'S OWN FILLING (`subscription-door.ts`): the address is made by the press and
 * never by the mount; it leaves in this tab with no referrer; no address takes the pane away; a mint that threw is
 * said; the address itself is in no node, no model and no log; the standing is the access answer the shell holds,
 * for the account it hands in. Plans only carry prices supplied in that answer.
 */

const MINT = "POST /api/account/manage-link";
const PAGE = "https://pay.example.com/manage/t-subscription";

let server: Server;
let access: Record<string, unknown> = open(NEAR);
let drawnModel: SubscriptionModel | null = null;
beforeEach(() => {
  access = open(NEAR);
  drawnModel = null;
  server = serve(() => access);
});
afterEach(() => {
  cleanup();
  forgetOwner();
  server.restore();
});

const TEXT: Readonly<Record<"en" | "de", Messages>> = {
  en: { ...en, ...ownEn } as Messages,
  de: fillOver({ ...en, ...ownEn } as Messages, { ...de, ...ownDe } as Messages),
};
function Words({ lang = "en", children }: { readonly lang?: "en" | "de"; readonly children: ReactNode }) {
  return (
    <NextIntlClientProvider locale={lang} messages={lang === "en" ? en : de} timeZone="UTC">
      <TextProvider locale={lang} messages={TEXT[lang]} timeZone="UTC">
        {children}
      </TextProvider>
    </NextIntlClientProvider>
  );
}

async function filled(withdraw: () => void = () => {}, scope: string | null = null) {
  const { useSubscriptionDoor } = await import("../../app/(product)/mailbox/subscription-door");
  return renderHook(() => useSubscriptionDoor(scope, withdraw), { wrapper: Words });
}
/** The mounted Settings place and the web section the host offers with its access answer. */
async function mounted(withdraw: () => void = () => {}, account?: string, lang: "en" | "de" = "en") {
  const [{ useSubscriptionDoor }, { MailFrame }, { WEB_PANE_PARTS }, { MountedSubscriptionSection, SubscriptionSection }] = await Promise.all([
    import("../../app/(product)/mailbox/subscription-door"),
    import("../../app/shell/browser-mail"),
    import("../../app/(product)/mailbox/pane-parts"),
    import("../../app/(product)/mailbox/SubscriptionSection"),
  ]);
  if (account) rememberOwner(account);
  await published();
  server.forget();
  const { host } = fakeHost({
    scope: account ?? "subscription-test",
    account,
    engine: account ? new OhmailEngine({ adapter: new FixturesAdapter() }) : NO_ENGINE,
    above: account ? MailStateMount : NONE,
    service: "managed",
    address: fakeAddress("#/settings/billing"),
    places: { settings: mailSettings({
      ...NO_PANE_PARTS,
      billing: WEB_PANE_PARTS.billing,
      billingHasFoot: WEB_PANE_PARTS.billingHasFoot,
    }) },
    features: {
      subscription: {
        name: "subscription",
        render: (sheet) => account
          ? <MountedSubscriptionSection onNowhere={withdraw} sheet={sheet} />
          : <SubscriptionSection onNowhere={withdraw} sheet={sheet} />,
      },
    },
  });
  function SubscriptionFrame() {
    const consent = useConsentState(false, host.session.scope, NONE);
    drawnModel = useSubscription(useSubscriptionDoor(null, withdraw));
    return <ConsentContext.Provider value={consent}><MailFrame host={host} /></ConsentContext.Provider>;
  }
  await (await import("@ohmail/app/mail")).prepareWriting();
  const view = render(
    <Words lang={lang}>
      <ThemeProvider>
        <ToastHost>
          <SubscriptionFrame />
        </ToastHost>
      </ThemeProvider>
    </Words>,
  );
  await screen.findByRole("button", { name: (lang === "en" ? en : de).settings.subscriptionManage });
  return view;
}
const press = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: en.settings.subscriptionManage }));
  });
  await settle();
};

describe("the door's answers to the press (each read in the shipped section's order)", () => {
  const cases: [string, Response | typeof OFFLINE, string, boolean][] = [
    ["an address leaves", json({ url: PAGE }), "left", false],
    ["an empty address is no page here", json({ url: "" }), "nowhere", true],
    ["an answer without an address is no page here", json({}), "nowhere", true],
    ["a 404 is no page here", refusal(404, "not_found"), "nowhere", true],
    ["an address not confirmed could not open", refusal(403, "email_unverified"), "failed", false],
    ["the server broke", refusal(500, "internal"), "failed", false],
    ["no server answered", OFFLINE, "failed", false],
  ];
  for (const [what, answer, outcome, withdrawn] of cases) {
    it(what, async () => {
      const withdraw = vi.fn();
      server.answer(MINT, answer);
      const { result } = await filled(withdraw);
      let got: unknown = null;
      await act(async () => {
        got = await result.current.manage();
      });
      expect(got).toBe(outcome);
      expect(withdraw).toHaveBeenCalledTimes(withdrawn ? 1 : 0);
      expect(server.on(MINT).map((s) => s.body)).toEqual([{ lang: "en" }]);
      expect(server.left).toEqual(outcome === "left" ? [{ href: PAGE, rel: "noreferrer", target: "" }] : []);
    });
  }

  it("carries the plan and the interval it was handed, and drops what their closed sets do not hold", async () => {
    server.answer(MINT, json({ url: PAGE }), json({ url: PAGE }));
    const { result } = await filled();
    await act(async () => {
      await result.current.manage({ plan: "plus", interval: "year" });
      await result.current.manage({ plan: "gold", interval: "decade" } as never);
    });
    expect(server.on(MINT).map((s) => s.body)).toEqual([{ lang: "en", plan: "plus", interval: "year" }, { lang: "en" }]);
  });

  it("opens the page in this screen's language and time zone", async () => {
    const { useSubscriptionDoor } = await import("../../app/(product)/mailbox/subscription-door");
    const { setActiveFormatZone } = await import("../../app/shell/locale");
    const page = new URL("/manage", PAGE);
    server.answer(MINT, json({ url: page.href }));
    setActiveFormatZone("Europe/Zurich");
    try {
      const { result } = renderHook(() => useSubscriptionDoor(null, () => {}), {
        wrapper: ({ children }) => <Words lang="de">{children}</Words>,
      });
      await act(async () => {
        await result.current.manage();
      });
      expect(server.on(MINT).map((s) => s.body)).toEqual([{ lang: "de" }]);
      page.searchParams.set("timeZone", "Europe/Zurich");
      expect(server.left.map((link) => link.href)).toEqual([page.href]);
    } finally {
      setActiveFormatZone(null);
    }
  });

  it("has no read of the plans before the matching access answer", async () => {
    const { result } = await filled();
    expect(result.current.plans).toBe(NONE);
  });
});

describe("the press over the real filling", () => {
  it.each([
    ["en", "Trial ended", "18 Aug 2026"],
    ["de", "Testphase abgelaufen", "18.08.2026"],
  ] as const)("shows the local calendar day of a past trial in %s", async (lang, ended, day) => {
    const { setActiveFormatZone } = await import("../../app/shell/locale");
    setActiveFormatZone("Europe/Zurich");
    access = {
      ...open(NEAR),
      lifecycle: { state: "trialing", closedReason: null, trialEndsAt: "2026-08-17T23:30:00.000Z" },
      trialProgress: { day: 14, total: 14 },
    };
    try {
      await mounted(undefined, undefined, lang);
      expect(screen.getAllByText(ended).length).toBeGreaterThan(0);
      expect(screen.getByText(day)).toBeTruthy();
      expect(screen.queryByText("14 of 14")).toBeNull();
    } finally {
      setActiveFormatZone(null);
    }
  });

  it("shows the offered plan prices and carries the chosen plan to checkout", async () => {
    access = { ...open(NEAR), trialProgress: { day: 6, total: 14 } };
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    expect(await screen.findByText("6 of 14")).toBeTruthy();
    expect(await screen.findByText("$15/month")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Monthly" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Yearly" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Plus/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Subscribe to Plus" }));
    });
    expect(server.on(MINT).map((request) => request.body)).toEqual([
      { lang: "en", plan: "plus", interval: "month" },
    ]);
  });

  it("shows one-time history suggestions from the offer for an eligible account", async () => {
    access = open({
      ...NEAR,
      offer: {
        ...OFFER,
        setupBoostEligible: true,
        plans: OFFER.plans.map((plan, index) => ({ ...plan, setupSuggestions: (index + 1) * 137 })),
      },
    });
    await mounted();
    for (const count of [137, 274, 411]) {
      expect(await screen.findByText(new RegExp(`${count} one-time history suggestions`))).toBeTruthy();
    }
  });

  it.each([
    ["en", "18 Aug 2026"],
    ["de", "18.08.2026"],
  ] as const)("carries the trial date's display zone to Manage and Add storage in %s", async (lang, day) => {
    const { setActiveFormatZone } = await import("../../app/shell/locale");
    const { bindApiOwner } = await import("../../app/api-client");
    const owner = "account-subscription";
    const zone = "Europe/Zurich";
    const page = new URL("/manage", PAGE);
    const change = "POST /api/account/manage-link/change";
    const messages = lang === "en" ? en : de;
    access = {
      ...open(NEAR),
      lifecycle: { state: "trialing", closedReason: null, trialEndsAt: new Date(Date.UTC(2026, 7, 17, 23, 30)).toISOString() },
    };
    server.answer(MINT, json({ url: page.href }));
    server.answer(change, json({ url: page.href }));
    bindApiOwner(owner);
    setActiveFormatZone(zone);
    try {
      await mounted(() => {}, owner, lang);
      expect(screen.getByText(day)).toBeTruthy();
      for (const name of [messages.settings.subscriptionManage, messages.settings.storageAddStorage]) {
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) }));
        });
      }
      expect(server.on(MINT).map((entry) => entry.body)).toEqual([{ lang }]);
      expect(server.on(change).map((entry) => entry.body)).toEqual([{ lang, addon: "storage" }]);
      expect(server.left.map(({ href }) => new URL(href).searchParams.get("timeZone"))).toEqual([zone, zone]);
    } finally {
      setActiveFormatZone(null);
      bindApiOwner(null);
    }
  });

  it("compares confirmed monthly and yearly prices with the plan's AI allowance", async () => {
    access = {
      ...open({ ...NEAR, offer: { ...OFFER, setupBoostEligible: true, comparisonPlans: [
        { plan: "solo", mailboxes: 2, storageBytes: 2_000_000_000, setupSuggestions: 3_000,
          monthlyCredits: 1_000, pricesMinor: { month: 900, year: 9_000 } },
        { plan: "plus", mailboxes: 5, storageBytes: 5_000_000_000, setupSuggestions: 6_000,
          monthlyCredits: 2_000, pricesMinor: { month: 1_500 } },
        { plan: "pro", mailboxes: 10, storageBytes: 10_000_000_000, setupSuggestions: 12_000,
          monthlyCredits: 4_000, pricesMinor: { month: 2_900, year: 29_000 } },
      ] } }),
      lifecycle: { state: "trialing", closedReason: null, trialEndsAt: "2026-08-17T23:30:00.000Z" },
    };
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    const plus = await screen.findByRole("radio", { name: /Plus/ });
    expect(await screen.findByText(/2,000 credits/i)).toBeTruthy();
    expect(screen.getByText(/6,000 one-time history suggestions/)).toBeTruthy();
    expect(screen.getByText("$15/month")).toBeTruthy();
    fireEvent.click(plus);
    fireEvent.click(screen.getByRole("button", { name: "Yearly" }));
    expect(screen.getByText("$290/year")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Plus/ }).textContent).not.toContain("$");
    expect(screen.queryByRole("button", { name: "Subscribe to Plus" })).toBeNull();
    expect((screen.getByRole("button", { name: "Subscribe" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Pro/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Subscribe to Pro" })); });
    expect(server.on(MINT).map((request) => request.body)).toEqual([{ lang: "en", plan: "pro", interval: "year" }]);
  });

  it("shows the yearly comparison when the account's monthly change card has no quoted plans", async () => {
    access = open({ ...NEAR, offer: { ...OFFER, plans: [], comparisonPlans: [
      { plan: "plus", mailboxes: 5, storageBytes: 5_000_000_000, setupSuggestions: 6_000,
        monthlyCredits: 2_000, pricesMinor: { year: 15_000 } },
    ] } });
    await mounted();
    expect(await screen.findByText("$150/year")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Monthly" })).toBeNull();
  });

  const SOLO_COMPARISON = [{
    plan: "solo", mailboxes: 2, storageBytes: 2_000_000_000, setupSuggestions: 3_000,
    monthlyCredits: 1_000, pricesMinor: { month: 900, year: 9_000 },
  }];
  const comparedTrial = (interval: "month" | "year", elapsed: boolean) => ({
    ...open({ ...NEAR, offer: { ...OFFER, interval, comparisonPlans: SOLO_COMPARISON } }),
    lifecycle: {
      state: "trialing", closedReason: null,
      trialEndsAt: new Date(Date.now() + (elapsed ? -1 : 1) * 7 * 86_400_000).toISOString(),
    },
  });

  it.each([
    ["month", "Monthly", "Yearly", "$9/month", "$90/year"],
    ["year", "Yearly", "Monthly", "$90/year", "$9/month"],
  ] as const)("keeps Subscribe on the running %s trial's interval while comparing", async (interval, own, other, ownPrice, otherPrice) => {
    access = comparedTrial(interval, false);
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    const subscribe = () => screen.getByRole<HTMLButtonElement>("button", { name: "Subscribe to Solo" });
    await screen.findByRole("radio", { name: /Solo/ });
    const solo = () => within(screen.getByRole("radio", { name: /Solo/ }));
    expect(solo().getByText(ownPrice)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: other }));
    expect(solo().getByText(otherPrice)).toBeTruthy();
    await act(async () => { fireEvent.click(subscribe()); });
    expect(server.on(MINT)).toEqual([]);
    expect(subscribe().disabled).toBe(true);
    expect(screen.getByText(`During your trial, you can only subscribe with ${own.toLowerCase()} billing.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: own }));
    expect(solo().getByText(ownPrice)).toBeTruthy();
    await act(async () => { fireEvent.click(subscribe()); });
    expect(server.on(MINT).map((request) => request.body)).toEqual([{ lang: "en", plan: "solo", interval }]);
  });

  it.each([["Monthly", "month"], ["Yearly", "year"]] as const)(
    "opens the chosen %s subscription after the trial expires", async (cadence, interval) => {
      access = comparedTrial("month", true);
      server.answer(MINT, json({ url: PAGE }));
      await mounted();
      fireEvent.click(await screen.findByRole("button", { name: cadence }));
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Subscribe to Solo" })); });
      expect(server.on(MINT).map((request) => request.body)).toEqual([{ lang: "en", plan: "solo", interval }]);
    },
  );

  it.each([
    { canChange: true, addonUnits: OFFER.addon.maxUnits - 1, offered: true },
    { canChange: false, addonUnits: 0, offered: false },
    { canChange: true, addonUnits: OFFER.addon.maxUnits, offered: false },
  ])("offers storage only when changes are allowed and room remains below the unit cap ($canChange, $addonUnits)", async ({ canChange, addonUnits, offered }) => {
    access = open({ ...NEAR, offer: { ...OFFER, canChange, current: { ...OFFER.current, addonUnits } } });
    await mounted(() => {}, "account-subscription");
    await settle();
    expect(screen.queryByRole("button", { name: new RegExp(`^${en.settings.storageAddStorage}`) }) !== null).toBe(offered);
    expect(server.sent).toEqual([]);
  });

  it.each([
    { interval: "year", amount: 12_000, price: "$120/year" },
    { interval: "month", amount: 1_000, price: "$10/month" },
  ])("shows the storage unit at $price on a yearly plan", async ({ interval, amount, price }) => {
    access = open({
      ...NEAR,
      offer: { ...OFFER, interval: "year", addon: { ...OFFER.addon, interval, amount } },
    });
    await mounted(() => {}, "account-subscription");
    await settle();
    expect(screen.getByText(price)).toBeTruthy();
    expect(screen.getByRole("button", { name: new RegExp(`^${en.settings.storageAddStorage}`) })).toBeTruthy();
  });

  const MAILBOX_UNIT = { amount: 300, maxUnits: 10 };
  it.each([
    [en.settings.storageAddStorage, "storage"],
    [ownEn.accountSubscription.addMailbox, "mailbox"],
  ])("%s sends the selected add-on to billing", async (name, addon) => {
    const change = "POST /api/account/manage-link/change";
    const owner = "account-subscription";
    const { bindApiOwner } = await import("../../app/api-client");
    access = open({ ...NEAR, offer: { ...OFFER, mailboxAddon: MAILBOX_UNIT } });
    server.answer(change, json({ url: PAGE }));
    bindApiOwner(owner);
    try {
      await mounted(() => {}, owner);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${name}`) })); });
      await settle();
      expect(server.on(change).map((s) => s.body)).toEqual([{ lang: "en", addon }]);
      expect(server.left).toEqual([{ href: PAGE, rel: "noreferrer", target: "" }]);
    } finally {
      bindApiOwner(null);
    }
  });

  it.each([
    { canChange: true, held: 0, offered: true },
    { canChange: true, held: MAILBOX_UNIT.maxUnits - 1, offered: true },
    { canChange: false, held: 0, offered: false },
  ])("offers one more mailbox at any count while changes are allowed ($canChange, $held held)", async ({ canChange, held, offered }) => {
    access = open({
      ...NEAR,
      offer: { ...OFFER, canChange, mailboxAddon: MAILBOX_UNIT, current: { ...OFFER.current, addonMailboxes: held } },
    });
    await mounted(() => {}, "account-subscription");
    await settle();
    expect(screen.queryByRole("button", { name: new RegExp(`^${ownEn.accountSubscription.addMailbox}`) }) !== null).toBe(offered);
    if (offered) expect(screen.getByText("+1 mailbox · $3/month")).toBeTruthy();
    expect(server.sent).toEqual([]);
  });

  it("Add an extra mailbox with storage at its cap: one change asked, the factor on refusal, and Cancel sends nothing more", async () => {
    const CHANGE = "POST /api/account/manage-link/change";
    access = open({
      ...NEAR,
      offer: {
        ...OFFER,
        mailboxAddon: MAILBOX_UNIT,
        current: { ...OFFER.current, addonUnits: OFFER.addon.maxUnits, addonMailboxes: 0 },
      },
    });
    const { bindApiOwner } = await import("../../app/api-client");
    const owner = "account-subscription";
    server.answer(CHANGE, refusal(403, "step_up_required"));
    server.answer("GET /api/auth/session", json({
      scope: "full",
      user: {
        userId: "user-under-test",
        accountId: owner,
        displayName: "Mila",
        emailVerified: true,
        twofaEnrolled: { webauthn: false, totp: true, recoveryCodes: false },
      },
    }));
    /* The client speaks for the account the pane draws, as a signed-in tab's does. */
    bindApiOwner(owner);
    try {
      await mounted(() => {}, owner);
      await settle();
      expect(screen.queryByRole("button", { name: new RegExp(`^${en.settings.storageAddStorage}`) })).toBeNull();
      server.forget();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${ownEn.accountSubscription.addMailbox}`) }));
      });
      await settle();
      expect(server.on(CHANGE).map((s) => s.body)).toEqual([{ lang: "en", addon: "mailbox" }]);
      const factor = await screen.findByRole("dialog", { name: en.stepUp.titleCode.replace(/\.$/, "") });
      await act(async () => {
        fireEvent.click(within(factor).getByRole("button", { name: en.stepUp.cancel }));
      });
      await settle();
      expect(screen.queryByRole("dialog", { name: en.stepUp.titleCode.replace(/\.$/, "") })).toBeNull();
      expect(server.sent.filter((s) => !s.line.startsWith("GET ")).map((s) => s.line)).toEqual([CHANGE]);
      expect(server.left).toEqual([]);
    } finally {
      bindApiOwner(null);
    }
  });

  it("says when every extra mailbox is added, and offers none", async () => {
    access = open({
      ...NEAR,
      offer: { ...OFFER, mailboxAddon: MAILBOX_UNIT, current: { ...OFFER.current, addonMailboxes: MAILBOX_UNIT.maxUnits } },
    });
    await mounted(() => {}, "account-subscription");
    await settle();
    expect(screen.queryByRole("button", { name: new RegExp(`^${ownEn.accountSubscription.addMailbox}`) })).toBeNull();
    expect(screen.getByText("All 10 extra mailboxes added")).toBeTruthy();
  });

  it("says the month's AI credits against the allowance, and the screening credits apart with their last day", async () => {
    const { dayStamp } = await import("../../app/shell/format");
    const until = "2027-02-01T12:00:00.000Z";
    access = {
      ...open(NEAR),
      lifecycle: { state: "active", closedReason: null },
      aiCredits: { remaining: 2_885, total: 4_000, setup: { remaining: 16_000, expiresAt: until } },
    };
    await mounted();
    await settle();
    expect(screen.getByText("2,885 of 4,000 left")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Screening credits" }).textContent).toContain("16,000 left");
    expect(
      screen.getByText(`Spent on Screener suggestions before your plan’s budget. Usable until ${dayStamp(until)}.`),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("18,885");
  });

  it("makes no address by being drawn, and asks nothing to draw the pane", async () => {
    await mounted();
    expect(screen.getByRole("button", { name: en.settings.subscriptionManage })).toBeTruthy();
    await settle();
    expect(server.sent).toEqual([]);
  });

  it("makes the address by the press, once, and leaves in this tab with no referrer", async () => {
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    await press();
    expect(server.sent.map((s) => [s.line, s.keys])).toEqual([[MINT, ["lang"]]]);
    expect(server.left).toEqual([{ href: PAGE, rel: "noreferrer", target: "" }]);
  });

  it("takes the pane away where no address came, and says nothing", async () => {
    const withdraw = vi.fn();
    server.answer(MINT, json({ url: "" }));
    await mounted(withdraw);
    await press();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(en.settings.subscriptionManageFailed);
    expect(server.left).toEqual([]);
  });

  it("says a mint that threw, and the next press makes the address again", async () => {
    server.answer(MINT, refusal(500, "internal"), json({ url: PAGE }));
    await mounted();
    await press();
    expect(document.body.textContent).toContain(en.settings.subscriptionManageFailed);
    await press();
    expect(server.on(MINT)).toHaveLength(2);
    expect(server.left).toEqual([{ href: PAGE, rel: "noreferrer", target: "" }]);
  });

  it("keeps the account page's address out of every node, the model and the log", async () => {
    const lines: unknown[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    );
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    await press();
    expect(server.left.map((l) => l.href)).toEqual([PAGE]);
    expect(document.documentElement.outerHTML).not.toContain("pay.example.com");
    expect(JSON.stringify(drawnModel)).not.toContain("pay.example.com");
    expect(JSON.stringify(lines)).not.toContain("pay.example.com");
    for (const spy of spies) spy.mockRestore();
  });

  it("asks no price and draws no price when the access answer has no offer", async () => {
    access = open({ ...NEAR, offer: null });
    server.answer(MINT, json({ url: PAGE }));
    await mounted();
    await press();
    expect(server.sent.filter((s) => s.line.includes("/account/plans"))).toEqual([]);
    expect(document.body.textContent).not.toMatch(/[$€£]/);
  });
});

describe("the standing, from the access answer the shell holds", () => {
  const lifecycle = (over: Partial<AccountLifecycle>): AccountLifecycle => ({ state: "active", closedReason: null, ...over });

  it("is each lifecycle's own, with the day said by the product's formatter", async () => {
    const { standingOf } = await import("../../app/(product)/mailbox/subscription-door");
    const { dayStamp } = await import("../../app/shell/format");
    const day = "2026-11-18T12:00:00.000Z";
    expect(standingOf(lifecycle({ state: "trialing", trialEndsAt: day }), undefined, Date.parse("2026-11-17"))).toEqual({ state: "trial", ends: dayStamp(day) });
    expect(standingOf(lifecycle({ state: "trialing", trialEndsAt: "soon" }))).toEqual({ state: "trial", ends: null });
    expect(standingOf(lifecycle({ state: "grace", graceUntil: day }))).toEqual({ state: "grace", until: dayStamp(day) });
    expect(standingOf(lifecycle({ state: "past_due", graceUntil: null }))).toEqual({ state: "overdue", until: null });
    expect(standingOf(lifecycle({ state: "active" }))).toEqual({ state: "active" });
    for (const [reason, why] of [
      ["trial_ended", "trialEnded"],
      ["canceled", "canceled"],
      ["unpaid", "unpaid"],
      ["suspended", "suspended"],
      [null, null],
    ] as const)
      expect(standingOf(lifecycle({ state: "closed", closedReason: reason }))).toEqual({ state: "closed", why });
    expect(standingOf(undefined)).toBeNull();
  });

  it("draws the standing, the mailboxes and what is stored, for the account the shell hands in alone", async () => {
    await published();
    const { result } = await filled();
    expect(result.current.status.read()).toMatchObject({
      standing: { state: "trial", ends: null },
      mailboxes: 2,
      storage: en.settings.storageOf.replace("{used}", "3.2 GB").replace("{limit}", "4 GB"),
    });
    cleanup();
    const other = await filled(() => {}, "someone-else");
    expect(other.result.current.status.read()).toBeNull();
  });

  it("has none to draw for an unmetered server or one that names no lifecycle", async () => {
    const { subscriptionStatusOf } = await import("../../app/(product)/mailbox/subscription-door");
    const stored = () => "stored";
    expect(subscriptionStatusOf({ metered: false }, stored, "en")).toBeNull();
    const { lifecycle: _, ...nameless } = open(NEAR);
    expect(subscriptionStatusOf(nameless as never, stored, "en")).toBeNull();
  });
});
