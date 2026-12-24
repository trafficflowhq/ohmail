/** @vitest-environment jsdom */
/**
 * A PERSON's CARD IN THE HEAD OFFERS WHAT TODAY's POPOVER DID (the switch's point 65; by RULING-JOIN J-1 an act does
 * what today's did): Copy the address, the stored form, where the host hands the reader a clipboard; Everything from and
 * to this address, the address place at that person, where the host mounts that place; and Write. Each withheld
 * where its door is none. The Screener's rows on the card are the Screener's mount's.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailStateContext, type MailboxFacts, type MailStateBinding } from "@ohmail/app-logic/mail-state";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import type { Folder, RuleEntity } from "@ohmail/wire";
import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };
import type { PlaceEntry } from "../../src/frame/contract.js";
import { letter, mountReader, READER_PLACE, WRITE_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const ADDRESS_PLACE: PlaceEntry = {
  id: "address",
  body: "address",
  rail: null,
  panes: { kind: "wide", Wide: () => <p>everything with one address</p> },
};

/** A letter with a Cc person whose domain is internationalized: the stored form is its A-label. */
const CC = { name: "Ada", address: "ada@xn--bcher-kva.example" };

function openCard(
  host: Parameters<typeof mountReader>[0]["host"] = {},
  copy?: (text: string) => Promise<boolean>,
) {
  const made = mountReader({
    letters: [letter("m1", { cc: [CC] })],
    open: "m1",
    host,
    ...(copy ? { parts: { copy } } : {}),
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Ada" }));
  });
  return { ...made, card: () => screen.queryByRole("dialog", { name: "Options for Ada" }) };
}

describe("a person's card in the letter's head", () => {
  it("copies the person's stored address through the clipboard the host hands the reader, and closes", async () => {
    const copied: string[] = [];
    const { card } = openCard({}, async (text: string) => {
      copied.push(text);
      return true;
    });
    expect(card()).not.toBeNull();
    await act(async () => {
      fireEvent.click(within(card()!).getByRole("button", { name: "Copy address" }));
    });
    expect(copied).toEqual([CC.address]);
    expect(card(), "the card closed").toBeNull();
  });

  it("offers no Copy where the host hands the reader no clipboard", () => {
    const { card } = openCard();
    expect(card()).not.toBeNull();
    expect(within(card()!).queryByRole("button", { name: "Copy address" })).toBeNull();
  });

  it("leads to everything from and to that person, at the address place, where the host mounts it", () => {
    const { card, address } = openCard({
      places: { ohbox: READER_PLACE, write: WRITE_PLACE, address: ADDRESS_PLACE },
    });
    act(() => {
      fireEvent.click(within(card()!).getByRole("menuitem", { name: "Everything from and to this address" }));
    });
    expect(decodeURIComponent(address.read())).toBe(`#/address/${CC.address}`);
    expect(card(), "the card closed").toBeNull();
  });

  it("offers no way to the address place where the host mounts none; Write stands either way", () => {
    const { card } = openCard();
    expect(
      within(card()!).queryByRole("menuitem", { name: "Everything from and to this address" }),
    ).toBeNull();
    expect(within(card()!).getByRole("menuitem", { name: "Write" })).toBeTruthy();
  });
});

function openSenderCard(locale: "en" | "de", stopped = false) {
  const seed = letter("seed");
  const sibling = "other-mailbox";
  const rule: RuleEntity = {
    id: "sender-news",
    kind: "sender",
    match: seed.from.address,
    destination: "ohmail/News",
    subjectContains: null,
    bodyContains: null,
    enabled: true,
    priority: 0,
    provenance: "manual",
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: seed.updatedAt,
    updatedAt: seed.updatedAt,
  };
  const mailboxes = [seed.mailboxId, sibling].map((id): MailboxFacts => {
    const reader = stopped && id === sibling;
    return {
      id,
      status: "connected",
      address: seed.to[0]!.address,
      createdAt: seed.updatedAt,
      initialImportCompletedAt: seed.updatedAt,
      organizeConsentedAt: seed.updatedAt,
      errorCode: null,
      disabledReason: null,
      syncBlockedReason: null,
      syncBlockedSince: null,
      lastSyncAt: seed.updatedAt,
      organizerRole: reader ? "reader" : "organizer",
      organizerState: reader ? "stopped" : null,
      organizedBy: reader ? { kind: "local", name: "Office computer", since: seed.updatedAt } : null,
      organizerChecked: true,
    };
  });
  mountReader({
    letters: [
      seed,
      ...["first-news", "second-news"].map((id) => letter(id, { mailboxId: sibling, folder: "ohmail/News" })),
    ],
    open: seed.id,
    size: "phone",
    lang: locale,
    rows: { ["rule:" + rule.id]: rule },
    host: {
      places: { ohbox: READER_PLACE, screener: { ...READER_PLACE, id: "screener", body: "screener" } },
    },
    wrapper: ({ children }) => (
      <MailStateContext.Provider value={{ mailboxes } as MailStateBinding}>
        {children}
      </MailStateContext.Provider>
    ),
  });
  return async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Ben Kiln / }));
    });
    return within(screen.getByRole("dialog", { name: /Ben Kiln$/ }));
  };
}

it.each([
  ["en", "Now in 2 places", "2 messages"],
  ["de", "Jetzt an 2 Orten", "2 Nachrichten"],
] as const)(
  "counts places and the rule's filed mail in the phone reader (%s)",
  async (locale, places, filed) => {
    const open = openSenderCard(locale);
    const card = await open();
    expect(card.getByText(places)).toBeTruthy();
    const rule = card.getByText((locale === "en" ? en : de).screening.ruleAll);
    expect(rule.parentElement?.textContent).toContain(filed);
  },
);

it("keeps the phone reader's organizer notice about its open mailbox", async () => {
  const open = openSenderCard("en", true);
  const card = await open();
  expect(card.getByText(en.screening.ruleAll)).toBeTruthy();
  expect(card.queryByText(en.screening.orgNobody)).toBeNull();
});

/** A company's automatic address in News by an older rule of its own, and whoever else writes from its domain. */
function openBigexchange(others: readonly { address: string; folder: Folder }[] = []) {
  const from = { name: "Bigexchange", address: "do-not-reply@mail.bigexchange.example" };
  const letters = [
    ...["n1", "n2", "n3"].map((id) => letter(id, { from, folder: "ohmail/News" })),
    ...others.map(({ address, folder }, i) => letter(`o${i}`, { from: { name: null, address }, folder })),
  ];
  const rule = (id: string, match: string, destination: Folder): RuleEntity => ({
    id,
    kind: "sender",
    match,
    destination,
    subjectContains: null,
    bodyContains: null,
    enabled: true,
    priority: 0,
    provenance: "manual",
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: letters[0]!.updatedAt,
    updatedAt: letters[0]!.updatedAt,
  });
  const rules = [
    rule("older", from.address, "ohmail/News"),
    ...others.map(({ address, folder }, i) => rule(`other-${i}`, address, folder)),
  ];
  const { mail } = mountReader({
    letters,
    open: "n1",
    rows: Object.fromEntries(rules.map((r) => [`rule:${r.id}`, r])),
    host: {
      places: { ohbox: READER_PLACE, screener: { ...READER_PLACE, id: "screener", body: "screener" } },
    },
  });
  const press = async (control: HTMLElement) => act(async () => void fireEvent.click(control));
  return {
    press,
    rules: () => mail.mutations.filter((m) => m.kind === "rule_update" || m.kind === "rule_create"),
    moves: () => mail.mutations.flatMap((m) => (m.kind === "move" ? [[m.messageId, m.folder]] : [])),
    async wholeDomain() {
      await press(screen.getByRole("button", { name: /^Bigexchange / }));
      const card = within(screen.getByRole("dialog", { name: /Bigexchange$/ }));
      await press(card.getByRole("radio", { name: /^Everyone at @mail\.bigexchange\.example/ }));
      return card;
    },
  };
}

/** The window a press is held in, and its commit when the window closes. */
async function closeWindow() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(UNDO_MS + 500);
  });
}

describe("everyone at a sender's domain", () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  it("takes the sender's older rule along, after the Undo window and without a question", async () => {
    const { press, rules, wholeDomain } = openBigexchange();
    const card = await wholeDomain();
    expect(card.getByText("3 messages move")).toBeTruthy();
    expect(card.getByText("1 sender’s own rule").parentElement?.textContent).toBe(
      "News1 sender’s own rule3 messages",
    );
    await press(card.getByRole("radio", { name: "Screened out" }));
    expect(rules(), "nothing of the rule is sent while Undo stands").toEqual([]);
    await closeWindow();
    expect(rules()).toEqual([
      { kind: "rule_update", ruleId: "older", destination: "ohmail/Screened", applyRetro: true },
      {
        kind: "rule_create",
        ruleKind: "domain",
        match: "mail.bigexchange.example",
        destination: "ohmail/Screened",
        applyRetro: true,
      },
    ]);
  });

  it("takes a choice for the whole domain back with Undo: the letter returns and no rule is sent", async () => {
    const { press, rules, moves, wholeDomain } = openBigexchange();
    const card = await wholeDomain();
    await press(card.getByRole("radio", { name: "Screened out" }));
    expect(moves()).toEqual([["n1", "ohmail/Screened"]]);
    await press(screen.getByRole("button", { name: "Undo" }));
    await closeWindow();
    expect(moves().at(-1)).toEqual(["n1", "ohmail/News"]);
    expect(rules()).toEqual([]);
  });

  it("asks first about another sender's own rule, and keeps it unless told otherwise", async () => {
    const billing = { address: "billing@mail.bigexchange.example", folder: "ohmail/Receipts" as Folder };
    const { press, rules, wholeDomain } = openBigexchange([billing]);
    const card = await wholeDomain();
    await press(card.getByRole("radio", { name: "Screened out" }));
    const question = within(
      screen.getByRole("dialog", { name: "Screened out — 1 sender here has their own rule" }),
    );
    expect(question.getByRole("radio", { name: /^Keep their own rules 3 messages move$/ })).toHaveProperty(
      "ariaChecked",
      "true",
    );
    await press(question.getByRole("radio", { name: /4 messages move · Changes that rule too$/ }));
    await press(question.getByRole("button", { name: "File to Screened out" }));
    await closeWindow();
    expect(rules().map((m) => (m.kind === "rule_update" ? m.ruleId : m.kind))).toEqual([
      "older",
      "rule_create",
      "other-0",
    ]);
  });
});
