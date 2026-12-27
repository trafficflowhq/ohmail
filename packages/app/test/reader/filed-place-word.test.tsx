/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

/**
 * A letter's details say where it sits: the folder in the person's words, never the raw path of a folder filed
 * somewhere else, and the translated place where the folder is one of the known places.
 */

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

/** Open the details of the open letter and read the row that says where it is, over the details' own list. */
function openDetailsReadIn(): { said: string; details: string } {
  fireEvent.click(
    screen.getByRole("button", { name: "details · Show the exact date and where this message sits" }),
  );
  const term = [...document.querySelectorAll("dt")].find((d) => d.textContent === "In");
  expect(term, "the details carry an In row").toBeTruthy();
  return {
    said: term!.nextElementSibling?.textContent ?? "",
    details: term!.parentElement?.textContent ?? "",
  };
}

describe("where the details say a filed letter sits", () => {
  it("a letter filed under a folder says that folder's own word, not the raw path", () => {
    mountReader({
      letters: [letter("m1", { folder: "INBOX", physicalFolder: "Archive/Tax" })],
      open: "m1",
    });
    const { said, details } = openDetailsReadIn();
    expect(said).toBe("Tax");
    expect(details).not.toContain("Archive/Tax");
    expect(details).not.toContain("Ohbox");
  });

  it("a letter physically in the ohbox says the ohbox's word", () => {
    mountReader({
      letters: [letter("m1", { folder: "INBOX", physicalFolder: "INBOX" })],
      open: "m1",
    });
    expect(openDetailsReadIn().said).toBe("Ohbox");
  });
});
