/** @vitest-environment jsdom */
/** Tabbing a letter head says which field a contact sits in, on the wide reader and on the phone. */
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

const both = letter("m1", {
  from: sender,
  folder: "Sent",
  physicalFolder: "Sent",
  to: [{ name: "Ari", address: "ari@sample.invalid" }],
  cc: [{ name: "Bo", address: "bo@sample.invalid" }],
});

const copied = letter("m1", {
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

/** The hidden words a contact button describes, read by the id it points at. */
const described = (button: HTMLElement): string =>
  document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent ?? "";

it("on the wide reader each recipient describes its own field before the address", async () => {
  mountReader({
    letters: [both],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
  });
  const ari = await screen.findByRole("button", { name: "Ari" });
  const bo = screen.getByRole("button", { name: "Bo" });
  expect(described(bo)).toBe("cc bo@sample.invalid");
  expect(described(ari)).toBe("to ari@sample.invalid");
});

it("on the phone with only copies each contact says its field and More keeps its name", async () => {
  mountReader({
    letters: [copied],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  const more = await screen.findByRole("button", { name: /Ari,/ });
  expect(more.getAttribute("aria-label")).toMatch(/^cc Ari, Bo, Cy and 1 other\. \S/);
  const bo = screen.getByRole("button", { name: "Bo" });
  expect(described(bo)).toBe("cc bo@sample.invalid");
});
