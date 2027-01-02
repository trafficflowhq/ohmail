/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NONE } from "@ohmail/app/host";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import { letter, page, search, settle, wideWindow } from "./search-world.js";
import type { SearchBeside } from "../../../../packages/app/src/search/beside.js";

/**
 * WHEN THE ANSWER IS EMPTY AND THE PLACE PICKED IS EXACTLY THE PROVIDER'S OWN JUNK FOLDER, the empty answer says
 * where those letters can be read instead of saying no copy is kept. Everywhere else — another place, another path
 * that only ends in Junk, a shelf this build cannot open, an account whose mailboxes disagree — the sentence stands
 * as it stands today.
 */
type Words = Record<string, string>;
const EN: Words = en.search;
const DE: Words = de.search;

const ONE = letter({ id: "harbour-one", subject: "Harbour Museum visit" });
/** The provider's Junk, this app's own Spam shelf, and a path whose leaf is Junk too. */
const PLACES = async () => [
  { folder: "Junk", count: 0 },
  { folder: "ohmail/Quarantine", count: 0 },
  { folder: "Archives/Junk", count: 0 },
];
const READABLE: Partial<SearchBeside> = {
  people: () => [],
  junk: { named: "Junk", path: "Junk" },
  junkReadable: true,
};

const say = (words: string): boolean => (document.body.textContent ?? "").includes(words);
const type = async (w: Words, q: string) => {
  await act(async () => {
    fireEvent.change(screen.getByRole("textbox", { name: w.aria }), { target: { value: q } });
  });
};
/** The chip a pressed place wears, which is also the way back to the list. */
const chip = (w: Words) => new RegExp(`^${w.facetPlaceSelected.split("{name}")[0]}`);
const take = async (w: Words, name: RegExp | string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: w.facetPlace }));
  });
  const menu = screen.getByRole("menu", { name: w.facetPlace });
  await act(async () => {
    fireEvent.click(within(menu).getByText(name));
  });
  await screen.findByRole("button", { name: chip(w) });
};
/** Let the pressed place go again through the chip that carries it. */
const letGo = async (w: Words) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: chip(w) }));
  });
  await screen.findByRole("button", { name: w.facetPlace });
};
async function mount(
  w: Words,
  side: Partial<SearchBeside>,
  lang: "en" | "de" = "en",
): Promise<void> {
  await search([ONE], {
    store: page([]),
    side,
    lang,
    searchBy: "people",
    searchPlaces: PLACES,
  });
  await type(w, "harbour museum");
  await settle();
}

beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("the empty answer under the provider's own Junk folder", () => {
  it("that very place is picked: it says where Spam is, not that no copy is kept", async () => {
    await mount(EN, READABLE);
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).not.toBeNull();
    await take(EN, "Junk");
    expect(say(EN.nothingMatched)).toBe(true);
    expect(screen.getAllByText("Spam is in the Screener")).toHaveLength(1);
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).toBeNull();
  }, 60_000);

  it("another place, or another path that only ends in Junk, keeps the sentence as it is", async () => {
    await mount(EN, READABLE);
    await take(EN, /^spam$/);
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).not.toBeNull();

    await letGo(EN);
    await take(EN, "Archives/Junk");
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).not.toBeNull();
  }, 60_000);

  it("matches a nested provider path exactly", async () => {
    await mount(EN, { ...READABLE, junk: { named: "Junk", path: "Archives/Junk" } });
    await take(EN, "Junk");
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    await letGo(EN);
    await take(EN, "Archives/Junk");
    expect(screen.getAllByText("Spam is in the Screener")).toHaveLength(1);
  }, 60_000);

  it("an unreadable shelf keeps the sentence as it is", async () => {
    await mount(EN, { ...READABLE, junkReadable: false });
    await take(EN, "Junk");
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).not.toBeNull();
  }, 60_000);

  it("different provider paths with the same name keep the ordinary sentence", async () => {
    await mount(EN, { ...READABLE, junk: { named: "Junk" } });
    await take(EN, "Junk");
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).not.toBeNull();
  }, 60_000);

  it("an account that names no one folder is left alone, hint and sentence alike", async () => {
    await mount(EN, { people: () => [], junk: NONE, junkReadable: true });
    await take(EN, "Junk");
    expect(screen.queryByText("Spam is in the Screener")).toBeNull();
    expect(screen.queryByText(EN.saidJunkNamed.replace("{folder}", "Junk"))).toBeNull();
  }, 60_000);

  it("in German the same place says where Spam lies, in its own words", async () => {
    await mount(DE, READABLE, "de");
    await take(DE, "Junk");
    expect(screen.getAllByText("Spam liegt im Screener")).toHaveLength(1);
    expect(screen.queryByText(DE.saidJunkNamed.replace("{folder}", "Junk"))).toBeNull();
    expect(say(DE.nothingMatched)).toBe(true);
  }, 60_000);
});