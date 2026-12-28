/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { search, wideWindow } from "./search-world.js";

/**
 * A picked person keeps their READABLE name on the chip and its Remove button: the encoded
 * domain of the address is decoded there, and only a person whose name the book shares shows
 * the address at all.
 */
const book = (name: string): AddressBookEntry[] => [
  {
    address: "desk@xn--bcher-kva.invalid",
    name,
    count: 1,
    lastAt: 0,
    evidence: "they_wrote" as const,
  },
  {
    address: "other@example.invalid",
    name: "Store",
    count: 1,
    lastAt: 0,
    evidence: "they_wrote" as const,
  },
];

const cases: [string, string][] = [
  ["", "Remove desk@bücher.invalid"],
  ["Store", "Remove desk@bücher.invalid"],
  ["Shop", "Remove Shop"],
];

beforeEach(() => {
  wideWindow();
});
afterEach(() => {
  cleanup();
});

describe("the person the chip names", () => {
  it.each(cases)("a from:desk pick is named %s", async (name, want) => {
    await search([], {
      query: "from:desk",
      searchBy: "people",
      side: { people: () => book(name) },
    });
    const box = screen.getByRole("textbox", { name: "Search" });
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(screen.getByRole("button", { name: want })).not.toBeNull();
  });
});