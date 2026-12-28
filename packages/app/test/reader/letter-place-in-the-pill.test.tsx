/** @vitest-environment jsdom */
/**
 * THE FOOT AND THE SEARCH ROW NAME ONE PLACE: a letter that lies in Spam is said to lie there by both, whatever its
 * sender's rule says; the rule stands in the menu, where its place is checked.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { letterFolder, placeLabel } from "@ohmail/app-logic/text/format";
import type { Folder } from "@ohmail/wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader, READER_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const SCREENER = { ...READER_PLACE, id: "screener", body: "screener" } as const;

function open(folder: string, lang: "en" | "de" = "en") {
  const seed = letter("seed", { folder: folder as Folder });
  const rule = {
    id: "news",
    kind: "sender",
    match: seed.from.address,
    destination: "ohmail/News",
    enabled: true,
    priority: 0,
    provenance: "manual",
    subjectContains: null,
    bodyContains: null,
  };
  const made = mountReader({
    letters: [seed],
    open: seed.id,
    lang,
    rows: { "rule:news": rule },
    host: { places: { ohbox: READER_PLACE, screener: SCREENER } },
  });
  const place = screen.getByRole("toolbar").querySelector<HTMLButtonElement>('[data-id="place"]')!;
  return { ...made, seed, place, who: seed.from.address };
}

describe("the place in the pill", () => {
  it.each([
    ["ohmail/Quarantine", "Spam"],
    ["ohmail/Receipts", "Receipts"],
    ["Projects/Light", "Light"],
  ])("a letter in %s says %s, while its sender goes to News", (folder, word) => {
    const { seed, place, who } = open(folder);
    expect(place.textContent!.startsWith(word), "the word on the button").toBe(true);
    expect(word, "the search row's word").toBe(placeLabel(letterFolder(seed, null)!));
    expect(place.getAttribute("aria-label")).toBe(`${word} · ${who} goes to News`);
    expect(place.dataset.tip, "the tooltip stays short").toBe(`${who} goes to News`);
    act(() => {
      fireEvent.click(place);
    });
    const menu = screen.getByRole("menu", { name: `${who} goes to` });
    expect(within(menu).getByRole("menuitemradio", { checked: true }).textContent).toContain("News");
  });

  it("a letter where its sender's mail goes says that place once", () => {
    const { place, who } = open("ohmail/News");
    expect(place.textContent).toContain("News");
    expect(place.getAttribute("aria-label")).toBe(`${who} goes to News`);
  });
});

describe("the place that already has the dot", () => {
  const press = async (who: string) => {
    const menu = screen.getByRole("menu", { name: `${who} goes to` });
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitemradio", { checked: true }));
    });
  };

  it("brings this letter there and writes no rule; Undo takes it back", async () => {
    const { place, who, seed, mail } = open("ohmail/Quarantine");
    fireEvent.click(place);
    await press(who);
    expect(mail.mutations).toEqual([{ kind: "move", messageId: seed.id, folder: "ohmail/News" }]);
    expect(Object.values({ ...localStorage }).join(), "no rule waits either").not.toContain("makeRule");
    const said = screen.getAllByRole("status").map((s) => s.textContent ?? "");
    expect(said.some((line) => line.includes("1 letter from Ben Kiln moved to News"))).toBe(true);
    mail.patch(seed.id, { folder: "ohmail/News" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    });
    expect(mail.mutations.slice(1)).toEqual([
      { kind: "move", messageId: seed.id, folder: "ohmail/Quarantine", from: "ohmail/News" },
    ]);
  });

  it("does nothing where the letter already lies there", async () => {
    const { place, who, mail } = open("ohmail/News");
    fireEvent.click(place);
    await press(who);
    expect(mail.mutations).toEqual([]);
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });
});

describe("where a letter lies", () => {
  const m = { id: "a", folder: "ohmail/Quarantine" };
  it("is where the lists show it, else its folder; History is no folder", () => {
    expect(letterFolder(m, null)).toBe("ohmail/Quarantine");
    expect(letterFolder(m, new Map())).toBe("ohmail/Quarantine");
    expect(letterFolder(m, new Map([["a", "INBOX"]]))).toBe("INBOX");
    expect(letterFolder(m, new Map([["a", null]]))).toBeNull();
  });
});
