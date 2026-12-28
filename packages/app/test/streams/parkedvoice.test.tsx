/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter, mountPiles, pilesOf } from "./world.js";

afterEach(cleanup);

/**
 * PARKED NAMES THE LETTER WHEN THE SENDER FIELD HOLDS ONLY QUOTES: the row speaks the same
 * sender the shared formatting gives, never a name made of punctuation.
 */
const LETTERS = [
  letter("a", { subject: "Oak", from: { name: "„“", address: "oak@example.test" } }),
  letter("b", { subject: "Elm", from: { name: "“Mira”", address: "elm@example.test" } }),
  letter("c", { subject: "Ash", from: { name: "O’Neil", address: "ash@example.test" } }),
];
const PILES = pilesOf({ setAside: LETTERS });

const openLabel = (subject: string) => {
  const row = screen.getByText(subject).closest(".oh-row");
  expect(row).toBeTruthy();
  const open = (row as HTMLElement).querySelector(".oh-row-open");
  expect(open).toBeTruthy();
  return open!.getAttribute("aria-label");
};

describe("Parked rows name a letter whose sender field is only quotes", () => {
  it("a quote-pair name reads as the address", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    expect(openLabel("Oak")).toBe("oak@example.test: Oak");
  });

  it("a wrapped name loses the mailer’s wrapper", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    expect(openLabel("Elm")).toBe("Mira: Elm");
  });

  it("an ordinary name stands as written", () => {
    mountPiles({ piles: PILES, letters: LETTERS, at: "#/parked" });
    expect(openLabel("Ash")).toBe("O’Neil: Ash");
  });
});
