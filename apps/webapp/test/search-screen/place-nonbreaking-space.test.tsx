/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letter, page, search, wideWindow, type Asked } from "./search-world.js";

/**
 * A FOLDER NAME WITH A NONBREAKING SPACE: `in:` matches it where the typed word collapses every gap, as it does with
 * an ordinary space. Where the exact spelling exists too, that one still wins.
 */
const WIDE = " ";
const NARROW = " ";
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

const pickBy = async (folder: string) => {
  const row = letter({ id: "glazed-team", subject: "Glaze notes", folder });
  const world = await search([row], {
    store: page([row]),
    side: PEOPLE,
    searchBy: "people",
    searchPlaces: async () => [{ folder, count: 1 }],
  });
  vi.useFakeTimers();
  await type("glaze");
  await advance(800);
  await type("glaze in:teama ");
  await advance(800);
  expect(pages(world.asked).at(-1)).toMatchObject({
    q: "glaze",
    opts: { filters: { folder } },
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

describe("a place whose name holds a nonbreaking space", () => {
  it("in:teama picks the folder named with a wide nonbreaking gap", async () => {
    await pickBy(`Team${WIDE}A`);
  });

  it("in:teama picks the folder named with a narrow nonbreaking gap", async () => {
    await pickBy(`Team${NARROW}A`);
  });

  it("where the exact spelling also exists, in:teama still picks TeamA", async () => {
    const wide = letter({ id: "glazed-team", subject: "Glaze notes", folder: `Team${WIDE}A` });
    const tight = letter({ id: "tight-team", subject: "Glaze notes", folder: "TeamA" });
    const world = await search([wide, tight], {
      store: page([wide, tight]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [
        { folder: `Team${WIDE}A`, count: 1 },
        { folder: "TeamA", count: 1 },
      ],
    });
    vi.useFakeTimers();
    await type("glaze");
    await advance(800);
    await type("glaze in:teama ");
    await advance(800);
    expect(pages(world.asked).at(-1)).toMatchObject({
      q: "glaze",
      opts: { filters: { folder: "TeamA" } },
    });
  });
});