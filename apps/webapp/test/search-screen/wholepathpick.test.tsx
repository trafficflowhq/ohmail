/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, page, search, wideWindow, type Asked } from "./search-world.js";

/**
 * `in:` also accepts a folder's full path when the folder shows only its leaf: with a single folder named by its path
 * in the inventory, the token that spells the whole path picks that folder; a path the inventory does not hold stays
 * words in the field.
 */
const BILLS = letter({ id: "bills-one", subject: "Glaze notes", folder: "Work/Bills" });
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

describe("a folder picked by its full path", () => {
  it("in:Work/Bills picks the folder shown as its leaf, and a missing path stays words", async () => {
    const world = await search([BILLS], {
      store: page([BILLS]),
      side: PEOPLE,
      searchBy: "people",
      searchPlaces: async () => [{ folder: "Work/Bills", count: 1 }],
    });
    await type("glaze");
    await waitFor(() => expect(pages(world.asked).length).toBeGreaterThan(0));
    await type("glaze in:Work/Bills ");
    await waitFor(() =>
      expect(pages(world.asked).at(-1)).toMatchObject({
        q: "glaze",
        opts: { filters: { folder: "Work/Bills" } },
      }),
    );
    expect(box()).toHaveProperty("value", "glaze ");

    await type("glaze in:Work/Missing ");
    expect(box()).toHaveProperty("value", "glaze in:Work/Missing ");
  });
});