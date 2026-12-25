/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { letter, page, search, settle, wideWindow } from "./search-world.js";

/**
 * A HELD BACKSPACE ASKS ONCE, like a held Enter: its repeats must not drop the person standing in the field, while
 * one fresh press still releases them, and beside words the key is left to its own work.
 */
const BEN = letter({ id: "ben-kiln", subject: "Kiln booking", from: "Ben Arnold", address: "ben@lichtgrat.example" });
const BOOK = [
  { address: "ben@lichtgrat.example", name: "Ben Arnold", count: 4 },
] as unknown as AddressBookEntry[];
const people = { people: () => BOOK };

const box = () => screen.getByRole("textbox", { name: "Search" });
const type = async (q: string) => {
  await act(async () => {
    fireEvent.change(box(), { target: { value: q } });
  });
};

beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("a held Backspace", () => {
  it("keeps the person through its repeats and lets one fresh press go", async () => {
    await search([BEN], { store: page([BEN]), side: people, searchBy: "people" });
    await type("from:ben ");
    expect(box()).toHaveProperty("value", "");
    const chip = "Remove Ben Arnold";
    expect(screen.getByRole("button", { name: chip })).not.toBeNull();
    await act(async () => {
      /* The repeat still cancels the key: an empty field keeps nothing to delete. */
      expect(fireEvent.keyDown(box(), { key: "Backspace", repeat: true })).toBe(false);
    });
    expect(screen.getByRole("button", { name: chip })).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Backspace", repeat: true });
    });
    expect(screen.getByRole("button", { name: chip })).not.toBeNull();
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Backspace" });
    });
    expect(screen.queryByRole("button", { name: chip })).toBeNull();
  });

  it("beside words leaves the person and the key's own deletion alone", async () => {
    await search([BEN], { store: page([BEN]), side: people, searchBy: "people" });
    await type("kiln from:ben ");
    await settle();
    expect(box()).toHaveProperty("value", "kiln ");
    const chip = "Remove Ben Arnold";
    expect(screen.getByRole("button", { name: chip })).not.toBeNull();
    const cancelled = fireEvent.keyDown(box(), { key: "Backspace", repeat: true });
    expect(cancelled).toBe(true);
    expect(screen.getByRole("button", { name: chip })).not.toBeNull();
  });
});