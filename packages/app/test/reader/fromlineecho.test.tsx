/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

/**
 * One writer without a name, or with a quoted copy of the address: the details name the address once, and the
 * note beside it stays only when the raw address says something the value does not.
 */

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

/** Open one letter at the details, then read the dd that follows the From term. */
const fromDetail = async (name: string | null): Promise<string> => {
  mountReader({
    letters: [letter("m1", { from: { name, address: "pat@example.invalid" }, physicalFolder: "INBOX" })],
    open: "m1",
  });
  fireEvent.click(await screen.findByRole("button", { name: /^details ·/i }));
  const from = [...document.querySelectorAll("dt")].find((term) => term.textContent === "From");
  return (from?.nextElementSibling?.textContent ?? "") as string;
};

it("a writer without a name has the address shown once, with no repeated note", async () => {
  expect(await fromDetail(null)).toBe("pat@example.invalid");
});

it("a writer whose name is a quoted copy of the address shows it once too", async () => {
  expect(await fromDetail('"pat@example.invalid"')).toBe("pat@example.invalid");
});

it("a writer with a real name keeps the raw address as the note beside it", async () => {
  expect(await fromDetail("Pat")).toBe("Pat pat@example.invalid");
});
