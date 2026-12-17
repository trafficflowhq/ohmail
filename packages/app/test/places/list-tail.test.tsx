// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import draftsEn from "../../messages/drafts.en.json" with { type: "json" };
import draftsDe from "../../messages/drafts.de.json" with { type: "json" };
import newsEn from "../../messages/news.en.json" with { type: "json" };
import newsDe from "../../messages/news.de.json" with { type: "json" };
import actionEn from "../../messages/action.en.json" with { type: "json" };
import actionDe from "../../messages/action.de.json" with { type: "json" };
import receiptsEn from "../../messages/receipts.en.json" with { type: "json" };
import receiptsDe from "../../messages/receipts.de.json" with { type: "json" };
import { letter, WORDS } from "../reader/support/mail.js";
import { hitAt } from "../streams/registered-world.js";
import { LIST_WORDS, listFrame } from "./list-seat.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

const date = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString();
const current = letter("current", { subject: "Kiln schedule", date: date(10), placeDecided: true });
const receipt = letter("receipt", { subject: "Invoice", folder: "ohmail/Receipts", date: date(10) });

for (const [lang, older, search, messages] of [
  ["en", "Older mail", "Older in Search", { ...frameEn, ...draftsEn, ...newsEn, ...actionEn, ...receiptsEn }],
  [
    "de",
    "Ältere Mails",
    "Ältere in der Suche",
    { ...frameDe, ...draftsDe, ...newsDe, ...actionDe, ...receiptsDe },
  ],
] as const) {
  function visit(place: string, letters: (typeof current)[], archive?: typeof current) {
    const { host } = listFrame({
      first: "#/" + place,
      letters,
      engine: () => ({
        storePagesAvailable: () => Boolean(archive),
        listOlderAvailable: () => Boolean(archive),
        storeCoverage: () => ({ state: "partial" }),
        pageStore: async () => ({ state: "ready", items: [archive] }),
        listOlder: async () => ({ state: "ready", items: [archive] }),
      }),
      also: () => ({ search: hitAt("receipts", "receipt") }),
    });
    render(
      <TextProvider locale={lang} messages={{ ...LIST_WORDS, ...WORDS[lang], ...messages }} timeZone="UTC">
        <Frame host={host} />
      </TextProvider>,
    );
  }

  it("Action ends after its own rows even with older History mail in " + lang, () => {
    visit("action", [
      { ...receipt, needsAction: { reason: "Confirm", deadline: null } },
      letter("past", { date: date(8) }),
    ]);
    expect(screen.getAllByText("Invoice").length).toBeGreaterThan(0);
    expect(screen.queryByText(older, { exact: false })).toBeNull();
  });

  it.each([10, 11])("Ohbox has no older link for day %i in " + lang, (day) => {
    visit("ohbox", [current, { ...receipt, date: date(day) }]);
    expect(screen.getAllByText("Kiln schedule").length).toBeGreaterThan(0);
    expect(screen.queryByText(older, { exact: false })).toBeNull();
  });

  it("Ohbox offers History for earlier mail in " + lang, () => {
    visit("ohbox", [current, { ...receipt, date: date(9) }]);
    expect(screen.getByText(older, { exact: false })).toBeTruthy();
  });

  it("keeps the end clear when the archive has no earlier letter in " + lang, async () => {
    visit("ohbox", [current], { ...receipt, date: date(10) });
    expect((await screen.findAllByText("Kiln schedule")).length).toBeGreaterThan(0);
    expect(screen.queryByText(older, { exact: false })).toBeNull();
  });

  it("offers History for mail only in the archive in " + lang, async () => {
    visit("ohbox", [current], { ...receipt, date: date(8) });
    expect(await screen.findByText(older, { exact: false })).toBeTruthy();
  });

  it("offers Search for an earlier receipt in " + lang, async () => {
    visit("receipts", [receipt], { ...receipt, id: "earlier", date: date(8) });
    expect(await screen.findByRole("button", { name: search })).toBeTruthy();
  });

  it("Receipts has no older link for an older inbox letter in " + lang, () => {
    visit("receipts", [receipt, { ...current, date: date(8) }]);
    expect(screen.getAllByText("Invoice").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: search })).toBeNull();
  });
}
