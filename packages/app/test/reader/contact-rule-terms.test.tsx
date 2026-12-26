/** @vitest-environment jsdom */
/**
 * A sender rule with terms in BOTH the subject and the body names both on the card, joined with a
 * middot. A single term keeps its one-condition note exactly as before.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuleEntity } from "@ohmail/wire";
import { letter, mountReader, READER_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const FROM = { name: "Bigexchange", address: "do-not-reply@mail.bigexchange.example" };

function bigexchange(rule: Partial<RuleEntity>, lang: "en" | "de") {
  const seed = letter("n1", { from: FROM, subject: "Lunch" });
  const full: RuleEntity = {
    id: "older",
    kind: "sender",
    match: FROM.address,
    destination: "ohmail/News",
    subjectContains: null,
    bodyContains: null,
    enabled: true,
    priority: 0,
    provenance: "manual",
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: seed.updatedAt,
    updatedAt: seed.updatedAt,
    ...rule,
  };
  mountReader({
    letters: [seed],
    open: "n1",
    lang,
    rows: { [`rule:${full.id}`]: full },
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

describe("both conditions of a sender rule on the card", () => {
  it.each([
    ["en", "Subject contains “Invoice” · Text contains “Blue”"],
    ["de", "Betreff enthält „Invoice“ · Text enthält „Blue“"],
  ] as const)("names subject and body together (%s)", async (lang, note) => {
    const open = bigexchange({ subjectContains: "Invoice", bodyContains: "Blue" }, lang);
    const card = await open();
    expect(card.getByText(note)).toBeTruthy();
  });

  it("keeps a body-only rule as its single note", async () => {
    const open = bigexchange({ bodyContains: "Blue" }, "en");
    const card = await open();
    expect(card.getByText("Text contains “Blue”")).toBeTruthy();
  });
});
