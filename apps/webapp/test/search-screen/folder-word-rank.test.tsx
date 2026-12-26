/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letter, page, search, wideWindow, type Asked } from "./search-world.js";

/**
 * THE CAPITALIZATION AND THE COMPOSITION OF A PLACE AN OPERATOR NAMES: the folder whose word is spelled exactly as
 * typed wins over one only its case away, and a name holding one composition matches the word typed in the other.
 */
const DECOMPOSED = "Büro";
const PEOPLE = { people: () => [] };

const box = () => screen.getByRole("textbox", { name: "Search" });
const type = async (q: string) => {
  await act(async () => {
    fireEvent.change(box(), { target: { value: q } });
  });
};
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const pages = (asked: Asked[]) => asked.filter((a) => a.opts.parts === "page");

const pickBy = async (typed: string, places: string[], chosen: string) => {
  const row = letter({ id: "glazed-team", subject: "Glaze notes", folder: chosen });
  const world = await search([row], {
    store: page([row]),
    side: PEOPLE,
    searchBy: "people",
    searchPlaces: async () => places.map((folder) => ({ folder, count: 1 })),
  });
  vi.useFakeTimers();
  await type("glaze");
  await advance(800);
  await type(`glaze in:${typed} `);
  await advance(800);
  expect(pages(world.asked).at(-1)).toMatchObject({
    q: "glaze",
    opts: { filters: { folder: chosen } },
  });
};

beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a place an operator names among folder spellings", () => {
  it("takes the folder whose word is spelled exactly as typed, over one only its case away", async () => {
    await pickBy("Tax", ["TAX", "Tax"], "Tax");
  });

  it("takes the decomposed folder when the word is typed in the composed form", async () => {
    await pickBy("Büro", [DECOMPOSED], DECOMPOSED);
  });

  it("keeps the tight spelling over one whose spaces collapse to the same word", async () => {
    await pickBy("teama", ["Team A", "TeamA"], "TeamA");
  });
});