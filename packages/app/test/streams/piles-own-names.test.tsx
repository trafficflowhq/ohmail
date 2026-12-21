/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeWindow } from "../support/fake-window.js";
import { letter, mountPiles, pilesOf } from "./world.js";

afterEach(cleanup);

/**
 * LATER, PARKED AND RESURFACE ARE EACH THEIR OWN LIST, headed as the Ohbox, News and Receipts are: the name the rail
 * gives it, the list's tools and its field. No switch between the three stands over the list and no word names them
 * together; the rail moves between them. An address written before each pile had its own name still lands on it.
 */
const LATER = [letter("l1", { subject: "Quote for the kiln" })];
const PARKED = [letter("p1", { subject: "Lease draft" }), letter("p2", { subject: "Old invoice" })];
const BACK = [letter("b1", { subject: "Kiln service" })];
const PILES = pilesOf({ replyLater: LATER, setAside: PARKED, resurface: BACK });
const LETTERS = [...LATER, ...PARKED, ...BACK];

const NAMES = {
  en: { later: "Later", parked: "Parked", resurface: "Resurface", switch: "Piles" },
  de: { later: "Später", parked: "Geparkt", resurface: "Wieder auftauchen", switch: "Stapel" },
} as const;
const FIELDS = {
  en: { later: "Search Later", parked: "Search Parked", resurface: "Search Resurface" },
  de: {
    later: "In „Später“ suchen",
    parked: "In „Geparkt“ suchen",
    resurface: "In „Wieder auftauchen“ suchen",
  },
} as const;
const SUBJECT = { later: "Quote for the kiln", parked: "Lease draft", resurface: "Kiln service" } as const;
const PLACES = ["later", "parked", "resurface"] as const;

const heading = () => screen.getByRole("heading", { level: 1 });
const rail = () => screen.getByRole("navigation");

describe("Later, Parked and Resurface, each its own list", () => {
  for (const lang of ["en", "de"] as const) {
    for (const place of PLACES) {
      it(`${lang}: ${place} is titled as the rail names it, with no switch and no word for the three`, () => {
        mountPiles({ piles: PILES, letters: LETTERS, at: `#/${place}`, lang });
        const name = NAMES[lang][place];
        expect(heading().textContent).toBe(name);
        expect(screen.getByText(SUBJECT[place])).toBeTruthy();
        expect(screen.queryByRole("group", { name: NAMES[lang].switch })).toBeNull();
        expect(document.body.querySelector(".oh-seg")).toBeNull();
        expect(document.body.textContent).not.toMatch(/triage/i);
        const field = screen.getByRole("textbox", { name: FIELDS[lang][place] });
        expect(field.getAttribute("placeholder")).toBe(FIELDS[lang][place]);
        const current = within(rail())
          .getAllByRole("button")
          .filter((entry) => entry.getAttribute("aria-current") === "page");
        expect(current.map((entry) => entry.textContent)).toEqual([expect.stringContaining(name)]);
      });
    }
  }

  it("Later's name ends in the hot dot while it holds an unread letter, as the Ohbox's and History's do", () => {
    const dot = () => heading().querySelector("[data-kind]")?.getAttribute("data-kind");
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/later" });
    expect(dot()).toBe("hot");
    cleanup();
    const read = [letter("l1", { subject: "Quote for the kiln", unread: false })];
    mountPiles({ piles: pilesOf({ replyLater: read }), letters: read, at: "#/later" });
    expect(dot()).toBe("ink");
  });

  for (const [place, key] of [
    ["parked", "setAside"],
    ["resurface", "resurface"],
  ] as const)
    it(`${place}'s name ends in the hot dot while it holds an unread letter, as Later's does`, () => {
      const dot = () => heading().querySelector("[data-kind]")?.getAttribute("data-kind");
      mountPiles({ piles: PILES, letters: LETTERS, at: `#/${place}` });
      expect(dot()).toBe("hot");
      cleanup();
      const read = [letter("r1", { subject: "Read already", unread: false })];
      mountPiles({ piles: pilesOf({ [key]: read }), letters: read, at: `#/${place}` });
      expect(dot()).toBe("ink");
    });

  it("on a phone too: the list's own name heads it, and nothing switches between the piles above it", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked", window: fakeWindow("phone") });
    expect(heading().textContent).toBe("Parked");
    expect(screen.queryByRole("group", { name: "Piles" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/triage/i);
  });

  it("the rail moves between the three, each under its own name and address", () => {
    const { address } = mountPiles({ piles: PILES, letters: LETTERS, at: "#/later" });
    fireEvent.click(within(rail()).getByRole("button", { name: /^Parked/ }));
    expect(address.read()).toBe("#/parked");
    expect(heading().textContent).toBe("Parked");
    expect(screen.getByText("Old invoice")).toBeTruthy();
    expect(screen.queryByText("Quote for the kiln")).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: /^Resurface/ }));
    expect(address.read()).toBe("#/resurface");
    expect(heading().textContent).toBe("Resurface");
    fireEvent.click(within(rail()).getByRole("button", { name: /^Later/ }));
    expect(address.read()).toBe("#/later");
    expect(heading().textContent).toBe("Later");
  });

  for (const [old, place, now] of [
    ["#/triage", "later", "#/later"],
    ["#/triage/reply", "later", "#/later"],
    ["#/triage/aside", "parked", "#/parked"],
    ["#/triage/resurface", "resurface", "#/resurface"],
    ["#/triage/nowhere", "later", "#/later"],
    ["#/triage/aside/m/p2", "parked", "#/parked/m/p2"],
  ] as const) {
    it(`an older address, ${old}, lands on ${place} and is written as ${now}, in place`, () => {
      const { address } = mountPiles({ piles: PILES, letters: LETTERS, at: old });
      expect(heading().textContent).toBe(NAMES.en[place]);
      expect(address.read()).toBe(now);
      expect(address.writes.at(-1)).toEqual({ next: now, how: "replace" });
    });
  }
});
