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

const mixed = letter("m1", {
  from: sender,
  folder: "Sent",
  physicalFolder: "Sent",
  to: [{ name: "Ari", address: "ari@sample.invalid" }],
  cc: [
    { name: "Bo", address: "bo@sample.invalid" },
    { name: "Cy", address: "cy@sample.invalid" },
    { name: "Di", address: "di@sample.invalid" },
  ],
});

const allCopied = letter("m1", {
  from: sender,
  folder: "Sent",
  physicalFolder: "Sent",
  to: [],
  cc: [
    { name: "Ari", address: "ari@sample.invalid" },
    { name: "Bo", address: "bo@sample.invalid" },
    { name: "Cy", address: "cy@sample.invalid" },
    { name: "Di", address: "di@sample.invalid" },
  ],
});

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

it("names each shown copy with its own field in the folded reader's spoken list", async () => {
  mountReader({
    letters: [mixed],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  await screen.findByRole("button", { name: /Ari,/ });
  const button = screen.getByRole("button", { name: /Ari,/ });
  // The sentence keeps its action suffix after the closing period.
  expect(button.getAttribute("aria-label")).toMatch(/^to Ari, cc Bo, cc Cy and 1 other\. \S/);
});

it("names each shown copy with its own field in German too", async () => {
  mountReader({
    letters: [mixed],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
    lang: "de",
  });
  await screen.findByRole("button", { name: /Ari,/ });
  const button = screen.getByRole("button", { name: /Ari,/ });
  expect(button.getAttribute("aria-label")).toMatch(/^an Ari, cc Bo, cc Cy und 1 weitere\. \S/);
});

it("keeps one field prefix when every recipient sits in the same copied field", async () => {
  mountReader({
    letters: [allCopied],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  await screen.findByRole("button", { name: /Ari,/ });
  const button = screen.getByRole("button", { name: /Ari,/ });
  expect(button.getAttribute("aria-label")).toMatch(/^cc Ari, Bo, Cy and 1 other\. \S/);
});
