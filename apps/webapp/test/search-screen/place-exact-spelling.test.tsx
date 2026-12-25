/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, page, search, settle, wideWindow, type Asked } from "./search-world.js";

/**
 * WHEN TWO FOLDER NAMES COLLAPSE TO THE SAME SEARCH WORD, `in:` picks the exact spelling: the folder whose displayed
 * name matches the words as written (ignoring case) wins over one that only matches with its spaces dropped.
 */
const SPACED = letter({ id: "spaced-team", subject: "Glaze notes", folder: "Team A" });
const TIGHT = letter({ id: "tight-team", subject: "Glaze notes", folder: "TeamA" });
const PEOPLE = { people: () => [] };

const box = () => screen.getByRole("textbox", { name: "Search" });
const type = async (q: string) => {
  await act(async () => {
    fireEvent.change(box(), { target: { value: q } });
  });
};
const pages = (asked: Asked[]) => asked.filter((a) => a.opts.parts === "page");

beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("the exact spelling of a place", () => {
  it("in:teama picks TeamA, whether Team A comes first or last", async () => {
    const first = await search([SPACED, TIGHT], {
      store: page([SPACED, TIGHT]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [
        { folder: "Team A", count: 1 },
        { folder: "TeamA", count: 1 },
      ],
    });
    await type("glaze");
    await settle();
    await type("glaze in:teama ");
    await settle(200);
    expect(pages(first.asked).at(-1)).toMatchObject({
      q: "glaze",
      opts: { filters: { folder: "TeamA" } },
    });
    cleanup();

    const last = await search([SPACED, TIGHT], {
      store: page([SPACED, TIGHT]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [
        { folder: "TeamA", count: 1 },
        { folder: "Team A", count: 1 },
      ],
    });
    await type("glaze");
    await settle();
    await type("glaze in:teama ");
    await settle(200);
    expect(pages(last.asked).at(-1)).toMatchObject({
      q: "glaze",
      opts: { filters: { folder: "TeamA" } },
    });
  });

  it("with only Team A, in:TEAMA still picks that folder", async () => {
    const world = await search([SPACED], {
      store: page([SPACED]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [{ folder: "Team A", count: 1 }],
    });
    await type("glaze");
    await settle();
    await type("glaze in:TEAMA ");
    await settle(200);
    expect(pages(world.asked).at(-1)).toMatchObject({
      q: "glaze",
      opts: { filters: { folder: "Team A" } },
    });
  });

  it("an in: that names no folder leaves its token in the field", async () => {
    const world = await search([SPACED], {
      store: page([SPACED]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [{ folder: "Team A", count: 1 }],
    });
    await type("glaze in:missing ");
    await settle(200);
    expect(box()).toHaveProperty("value", "glaze in:missing ");
    expect(pages(world.asked).at(-1)?.opts.filters?.folder).toBeUndefined();
  });
});