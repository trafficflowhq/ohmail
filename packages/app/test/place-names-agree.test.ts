import { describe, expect, it } from "vitest";
import actionDe from "../messages/action.de.json";
import folderDe from "../messages/folder.de.json";
import historyDe from "../messages/history.de.json";
import invitationsDe from "../messages/invitations.de.json";
import newsDe from "../messages/news.de.json";
import readerDe from "../messages/reader.de.json";
import receiptsDe from "../messages/receipts.de.json";
import screenerDe from "../messages/screener.de.json";
import searchDe from "../messages/search.de.json";
import sharedDe from "../messages/shared.de.json";
import sharedEn from "../messages/shared.en.json";

/**
 * A PLACE IS NAMED ONE WAY. Wherever a sentence names a list, it writes the name the sidebar gives it, the same way
 * in the field, the way back from Search, the shortcuts and the palette, and the notices.
 */
const PILES = { later: "Später", parked: "Geparkt", resurface: "Wieder auftauchen" } as const;
const quoted = (name: string) => `„${name}“`;

describe("German names Later, Parked and Resurface alike", () => {
  for (const [pile, name] of Object.entries(PILES)) {
    it(`writes ${name} in quotes in the field, its empty search and its counts`, () => {
      const find = sharedDe.quickFind;
      const id = pile as keyof typeof PILES;
      for (const line of [find.label[id], find.none[id], find.said[id], find.saidWide[id]])
        expect(line).toContain(quoted(name));
    });
  }

  it("writes each in quotes on the way back from Search and in the shortcuts", () => {
    const back = searchDe.search;
    const go = searchDe.shortcuts;
    expect([back.backToLater, back.backToParked, back.backToResurface]).toEqual([
      "Zurück zu „Später“",
      "Zurück zu „Geparkt“",
      "Zurück zu „Wieder auftauchen“",
    ]);
    expect([go.goLater, go.goParked, go.goResurface]).toEqual([
      "Zu „Später“",
      "Zu „Geparkt“",
      "Zu „Wieder auftauchen“",
    ]);
  });

  it("says a letter left Later the same way in the reader as in the Ohbox", () => {
    expect(readerDe.reader.toast.unqueued).toBe("Aus „Später“ entfernt");
  });
});

describe("German names the other lists alike on every way to them", () => {
  it("writes a noun's name bare, and a plural with its article, in the shortcuts as on the way back", () => {
    const back = searchDe.search;
    const go = searchDe.shortcuts;
    expect(go.goAction).toBe("Zu Aktion");
    expect(back.backToAction).toBe("Zurück zu Aktion");
    expect(go.goDrafts).toBe("Zu den Entwürfen");
    expect(back.backToDrafts).toBe("Zurück zu den Entwürfen");
    expect(go.goReceipts).toBe("Zu den Belegen");
    expect(back.backToReceipts).toBe("Zurück zu den Belegen");
  });
});

describe("an empty list says so in one wording", () => {
  it("German: every list with nothing in it says „Nichts hier“", () => {
    expect([
      actionDe.action.empty,
      newsDe.news.stream.empty,
      receiptsDe.receipts.stream.empty,
      folderDe.folder.emptyTitle,
      historyDe.history.emptyTitle,
      screenerDe.screener.place.empty.screened,
      screenerDe.screener.place.empty.spam,
    ]).toEqual(Array(7).fill("Nichts hier"));
  });

  it("German: the calendar's Invitations say it as the mail lists do", () => {
    expect(invitationsDe.invitations.empty).toBe("Nichts hier.");
  });
});

describe("a list's field tells a screen reader its count one way", () => {
  for (const [lang, said, place] of [
    ["en", sharedEn.quickFind.said, { action: "Action", tags: "Tags", drafts: "Drafts", history: "History" }],
    [
      "de",
      sharedDe.quickFind.said,
      { action: "Aktion", tags: "Tags", drafts: "Entwürfen", history: "der Historie" },
    ],
  ] as const)
    it(`${lang}: every list says the number and where, as the Ohbox does`, () => {
      for (const [id, name] of Object.entries(place))
        expect(said[id as keyof typeof place]).toBe(`{count} in ${name}`);
    });
  for (const [lang, wide, place] of [
    [
      "en",
      sharedEn.quickFind.saidWide,
      { action: "Action", tags: "Tags", drafts: "Drafts", history: "History" },
    ],
    [
      "de",
      sharedDe.quickFind.saidWide,
      { action: "Aktion", tags: "Tags", drafts: "Entwürfen", history: "der Historie" },
    ],
  ] as const)
    it(`${lang}: and the number elsewhere, as the Ohbox does`, () => {
      const elsewhere = lang === "en" ? "elsewhere" : "anderswo";
      for (const [id, name] of Object.entries(place))
        expect(wide[id as keyof typeof place]).toBe(`{count} in ${name}, {elsewhere} ${elsewhere}`);
    });
});
