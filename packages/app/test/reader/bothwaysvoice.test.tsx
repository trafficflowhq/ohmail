/** @vitest-environment jsdom */
/**
 * The card's button toward the address describes both directions: every message to and from this address, not a
 * count of what came in only. The visible label stays as it was.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader, READER_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const FROM = { name: "Bigexchange", address: "do-not-reply@mail.bigexchange.example" };
const OTHER = { name: "Coppertree", address: "hello@coppertree.example" };

describe("the card's button toward the address", () => {
  it.each([
    ["en", "See all", "See all messages to and from this address"],
    ["de", "Alle ansehen", "Alle Nachrichten an und von dieser Adresse ansehen"],
  ] as const)("names both directions (%s)", async (lang, label, aria) => {
    mountReader({
      letters: [
        letter("n1", { from: FROM, subject: "Lunch" }),
        letter("n2", { from: OTHER, to: [FROM], subject: "Our note" }),
      ],
      open: "n1",
      lang,
      host: {
        places: {
          ohbox: READER_PLACE,
          screener: { ...READER_PLACE, id: "screener", body: "screener" },
          address: { ...READER_PLACE, id: "address", body: "address" },
        },
      },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Bigexchange / }));
    });
    const card = within(screen.getByRole("dialog", { name: /Bigexchange$/ }));
    expect(card.getByRole("button", { name: aria })).toBeTruthy();
    expect(card.getByText(label)).toBeTruthy();
  });
});
