/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { focusQuickField } from "../../src/place-list/QuickFind.js";
import { at, msg, ohbox, PHONE } from "../ohbox/ohbox-world.js";
import { wideWindow } from "../ohbox/setup.js";

beforeEach(wideWindow);
afterEach(() => {
  cleanup();
  forgetQuick();
});

const rows = () => ({
  newForYou: [
    msg({ id: "a", from: "Giulia Rossi", subject: "Re: Glaze order", date: at(10) }),
    msg({ id: "b", from: "Petra Wyss", subject: "Your talk is on the programme", date: at(9) }),
  ],
  previouslySeen: [
    msg({ id: "c", from: "Nadja Lehner", subject: "Glaze evening", unread: false, date: at(8) }),
  ],
});
const names = () => screen.queryAllByRole("option").map((o) => o.getAttribute("aria-label"));
const field = () => screen.getByRole("textbox", { name: "Search the Ohbox" });
const type = (words: string) => fireEvent.change(field(), { target: { value: words } });

/** A letter of the rest of the mail, as this device's index answers it. */
const news = {
  ...msg({ id: "n", from: "Atelier Erdton", subject: "Glaze & Fire workshop", folder: "ohmail/Reads" }),
};
const engine = {
  search: (q: string) => ({
    items: q.toLowerCase().includes("glaze")
      ? [
          { message: news, score: 1, matches: [] },
          { message: rows().newForYou[0], score: 1, matches: [] },
        ]
      : [],
    similar: [],
  }),
  serverSearchAvailable: () => false,
  resetStorePages: () => undefined,
};

describe("a list's own field", () => {
  it("stands under the list's title, named for the list, and takes no keys by itself", () => {
    ohbox(rows());
    expect(field().getAttribute("placeholder")).toBe("Search the Ohbox");
    expect(field().getAttribute("aria-keyshortcuts")).toBe("/");
    expect(field().getAttribute("enterkeyhint")).toBe("search");
    expect(document.activeElement).not.toBe(field());
  });

  it("filters the list on every key, by sender, subject and preview", () => {
    ohbox(rows());
    type("glaze");
    expect(names()).toEqual(["Giulia Rossi: Re: Glaze order", "Nadja Lehner: Glaze evening"]);
    type("petra");
    expect(names()).toEqual(["Petra Wyss: Your talk is on the programme"]);
    type("rossi glaze");
    expect(names()).toEqual(["Giulia Rossi: Re: Glaze order"]);
    type("");
    expect(names()).toHaveLength(3);
  });

  it("says in one sentence when nothing matches", () => {
    ohbox(rows());
    type("xyz");
    expect(names()).toEqual([]);
    expect(screen.getByText("Nothing in the Ohbox matches “xyz”.")).toBeTruthy();
  });

  it("offers the whole mail with the Enter key's hint while the field has the caret", () => {
    ohbox(rows());
    field().focus();
    type("glaze");
    const line = screen.getByRole("button", { name: /Search all mail for “glaze”/ });
    expect(line.getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(line.querySelector("kbd")?.textContent).toBe("↵");
  });

  it("first Enter keeps the list's matches on top and adds Elsewhere under them", () => {
    ohbox(rows(), { engine });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    const elsewhere = screen.getByRole("list", { name: "Elsewhere" });
    /* The Ohbox's own letter is not said twice. */
    expect(within(elsewhere).getAllByRole("listitem")).toHaveLength(1);
    expect(within(elsewhere).getByText("Glaze & Fire workshop")).toBeTruthy();
    expect(names()).toContain("Giulia Rossi: Re: Glaze order");
    expect(screen.getByRole("button", { name: "Search with filters" })).toBeTruthy();
  });

  it("second Enter opens Search with the words", () => {
    const world = ohbox(rows(), { engine });
    type("glaze");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(world.address.read()).toBe("#/ohbox");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(world.address.writes.map((w) => w.next)).toContainEqual(
      expect.stringMatching(/^#\/search\?q=glaze/),
    );
  });

  it("Escape clears the words and the whole list comes back", () => {
    ohbox(rows());
    type("petra");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect((field() as HTMLInputElement).value).toBe("");
    expect(names()).toHaveLength(3);
  });

  it("ArrowDown goes from the field to the first result", () => {
    ohbox(rows());
    field().focus();
    type("petra");
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Petra Wyss: Your talk is on the programme",
    );
  });

  it("on a phone the keyboard's search key widens in place and draws no key glyph", () => {
    ohbox(rows(), { engine, plan: PHONE });
    field().focus();
    type("glaze");
    expect(screen.getByRole("button", { name: /Search all mail/ }).querySelector("kbd")).toBeNull();
    act(() => {
      fireEvent.keyDown(field(), { key: "Enter" });
    });
    expect(screen.getByRole("list", { name: "Elsewhere" })).toBeTruthy();
  });

  it("/ puts the caret in the list's field and selects what is in it", () => {
    ohbox(rows());
    type("glaze");
    (document.body as HTMLElement).focus();
    expect(focusQuickField()).toBe(true);
    const box = field() as HTMLInputElement;
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 5]);
  });

  it("/ finds no field where no list stands", () => {
    expect(focusQuickField()).toBe(false);
  });
});
