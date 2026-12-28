/** @vitest-environment jsdom */
/**
 * The subject rule entry on the sender's card says it opens a dialog: aria-haspopup="dialog" on the
 * menu item, and the subject dialog follows the press.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader, READER_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const FROM = { name: "Bigexchange", address: "sender@vendor.example" };

function bigexchange(lang: "en" | "de") {
  const seed = letter("n1", { from: FROM, subject: "Lunch" });
  mountReader({
    letters: [seed],
    open: "n1",
    lang,
    parts: { copy: async () => true },
    host: {
      places: { ohbox: READER_PLACE, screener: { ...READER_PLACE, id: "screener", body: "screener" } },
    },
  });
  return async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Bigexchange / }));
    });
    return within(screen.getByRole("dialog", { name: /Bigexchange$/ }));
  };
}

describe("the subject rule entry on the sender card", () => {
  it.each([
    ["en", "Rule on a subject", "Copy address"],
    ["de", "Regel für einen Betreff", "Adresse kopieren"],
  ] as const)("opens the subject dialog (%s)", async (lang, words, copy) => {
    const card = await bigexchange(lang)();
    const item = card.getByRole("menuitem", { name: words });
    expect(item.getAttribute("aria-haspopup")).toBe("dialog");
    expect(card.getByRole("button", { name: copy }).getAttribute("aria-haspopup")).toBeNull();
    await act(async () => {
      fireEvent.click(item);
    });
    expect(screen.getByRole("dialog", { name: words })).toBeTruthy();
  });
});
