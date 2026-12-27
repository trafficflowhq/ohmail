/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { letter, page, search, settle, type Asked, wideWindow } from "./search-world.js";

/**
 * With a `from:` still open, Enter takes the FIRST person shown on screen — the ranking the list was drawn
 * with — even when the clock moves after the draw and would rank a tied pair the other way now.
 */
const T = 1_800_000_000_000;
const DAY = 86_400_000;
const BEN = letter({ id: "kiln-letter", subject: "Kiln booking", from: "Ben A", address: "ben.a@example.invalid" });
const BOOK = [
  { address: "ben.a@example.invalid", name: "Ben A", count: 2, lastAt: T - 7 * DAY + 1 },
  { address: "ben.b@example.invalid", name: "Ben B", count: 1, lastAt: T - DAY },
] as unknown as AddressBookEntry[];
const people = { people: () => BOOK };

const box = () => screen.getByRole("textbox", { name: "Search" });
const type = async (q: string) => {
  await act(async () => {
    fireEvent.change(box(), { target: { value: q } });
  });
};
const shownPeople = () =>
  Array.from(document.querySelectorAll<HTMLElement>(".sr-people [role='listitem']")).map((row) => row.textContent ?? "");
const senderAsked = (asked: Asked[]) =>
  asked.filter((a) => a.opts.parts === "page").at(-1)?.opts.filters?.sender;

let clock = T;
beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
  clock = T;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Enter over an open from:", () => {
  it("takes the first person shown, not a re-ranking under a clock that moved after the draw", async () => {
    const world = await search([BEN], { store: page([BEN]), side: people, searchBy: "people" });
    await type("kiln");
    await settle(100);
    await type("kiln from:ben");
    await settle(100);
    const shown = shownPeople();
    expect(shown[0]).toContain("Ben A");
    expect(shown[1]).toContain("Ben B");
    clock = T + 2;
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
    await settle(100);
    expect(screen.getByRole("button", { name: "Remove Ben A" })).not.toBeNull();
    expect((box() as HTMLInputElement).value.trim()).toBe("kiln");
    expect(senderAsked(world.asked)).toBe("ben.a@example.invalid");
  });

  it("with the clock held, Enter takes the first person shown too", async () => {
    const world = await search([BEN], { store: page([BEN]), side: people, searchBy: "people" });
    await type("kiln");
    await settle(100);
    await type("kiln from:ben");
    await settle(100);
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
    await settle(100);
    expect(screen.getByRole("button", { name: "Remove Ben A" })).not.toBeNull();
    expect(senderAsked(world.asked)).toBe("ben.a@example.invalid");
  });
});