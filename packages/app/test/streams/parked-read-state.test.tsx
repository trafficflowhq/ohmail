/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter, mountPiles, pilesOf } from "./world.js";

afterEach(cleanup);

/**
 * PARKED SAYS WHICH LETTERS ARE UNREAD: each row's open button describes its read state, as the Ohbox's rows do,
 * beside the name the row already carries.
 */
const LETTERS = [
  letter("a", { subject: "Oak", unread: true }),
  letter("b", { subject: "Pine", unread: false }),
];
const PILES = pilesOf({ setAside: LETTERS });

const rowOf = (subject: string) => {
  const row = screen.getByText(subject).closest(".oh-row");
  expect(row).toBeTruthy();
  return row as HTMLElement;
};

describe("Parked rows say which letters are unread", () => {
  it("the unread letter's row says Unread on its open button", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    const open = rowOf("Oak").querySelector(".oh-row-open");
    expect(open).toBeTruthy();
    expect(open!.getAttribute("aria-description")).toContain("Unread");
  });

  it("the read letter's row says Read on its open button", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    const open = rowOf("Pine").querySelector(".oh-row-open");
    expect(open).toBeTruthy();
    expect(open!.getAttribute("aria-description")).toContain("Read");
  });

  it("each row keeps its name, ending in the subject", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    within(rowOf("Oak")).getByRole("button", { name: /: Oak$/ });
    within(rowOf("Pine")).getByRole("button", { name: /: Pine$/ });
  });
});
