/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

const sender = { name: "Studio", address: "studio@sample.invalid" };
const ownMailbox = {
  id: "mb-1",
  address: sender.address,
  displayName: sender.name,
  addressIsOwn: true,
  status: "active",
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

it("names every blind recipient with its field in the folded reader's spoken list", async () => {
  mountReader({
    letters: [
      letter("m1", {
        from: sender,
        folder: "Sent",
        physicalFolder: "Sent",
        to: [{ name: "Ari", address: "ari@sample.invalid" }],
        sentBcc: [
          { name: "Sage", address: "sage@sample.invalid" },
          { name: "Lea", address: "lea@sample.invalid" },
          { name: "Jo", address: "jo@sample.invalid" },
        ],
      }),
    ],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  await screen.findByRole("button", { name: /^You / });
  const button = screen.getByRole("button", { name: /^to Ari,/ });
  // The sentence keeps its action suffix after the closing period.
  expect(button.getAttribute("aria-label")).toMatch(/^to Ari, Bcc Sage, Bcc Lea and 1 other\. \S/);
});

it("keeps plain names in the folded reader's spoken list when nobody is blind", async () => {
  mountReader({
    letters: [
      letter("m1", {
        from: sender,
        folder: "Sent",
        physicalFolder: "Sent",
        to: [
          { name: "Ari", address: "ari@sample.invalid" },
          { name: "Bo", address: "bo@sample.invalid" },
          { name: "Cy", address: "cy@sample.invalid" },
          { name: "Di", address: "di@sample.invalid" },
        ],
      }),
    ],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  await screen.findByRole("button", { name: /^You / });
  const button = screen.getByRole("button", { name: /^to Ari,/ });
  expect(button.getAttribute("aria-label")).toMatch(/^to Ari, Bo, Cy and 1 other\. \S/);
});
