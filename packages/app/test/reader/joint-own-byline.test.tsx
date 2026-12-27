/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

const studio = { name: "Studio", address: "studio@sample.invalid" };
const jan = { name: "Jan", address: "jan@sample.invalid" };
const ownMailbox = {
  id: "mb-1",
  address: studio.address,
  displayName: studio.name,
  addressIsOwn: true,
  status: "active",
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

/** Open one letter and let the own-address list settle before anything is asserted. */
const openLetter = async (message: ReturnType<typeof letter>, lang?: "en" | "de"): Promise<void> => {
  await act(async () => {
    mountReader({
      letters: [message],
      host: { mailboxes: async () => [ownMailbox] },
      open: message.id,
      size: "phone",
      lang,
    });
  });
};

it("a settled joint letter from our own mailbox keeps both writers' names in English", async () => {
  await openLetter(letter("joint", { from: studio, authors: [studio, jan] }), "en");
  const button = screen.getByRole("button", {
    name: "Studio, Jan studio@sample.invalid, jan@sample.invalid",
  });
  expect(button.textContent).toContain("Studio, Jan");
});

it("a settled joint letter from our own mailbox keeps both writers' names in German", async () => {
  await openLetter(letter("joint", { from: studio, authors: [studio, jan] }), "de");
  const button = screen.getByRole("button", {
    name: "Studio, Jan studio@sample.invalid, jan@sample.invalid",
  });
  expect(button.textContent).toContain("Studio, Jan");
});

it("a letter by us alone still prints the singular own-sender caption", async () => {
  await openLetter(letter("own", { from: studio }), "en");
  expect(screen.getByRole("button", { name: "You studio@sample.invalid" })).toBeTruthy();
});
