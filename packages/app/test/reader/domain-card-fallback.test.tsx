/** @vitest-environment jsdom */
/**
 * A person's own rule that no letter of theirs matches belongs to that person: the whole domain's card leaves it
 * out, and the address's own card names it, before the switch and after switching back. No destination is pressed.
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
const SUBJECT_RULE = "Subject contains “Invoice”";
const DOMAIN_RADIO = /^Everyone at @mail\.bigexchange\.example/;
const ADDRESS_RADIO = /^This address/;

/** One letter of the person in the Ohbox whose subject the rule does not claim, and the rule of its own. */
function bigexchange() {
  const seed = letter("n1", { from: FROM, subject: "Lunch" });
  const rule: RuleEntity = {
    id: "older",
    kind: "sender",
    match: FROM.address,
    destination: "ohmail/News",
    subjectContains: "Invoice",
    bodyContains: null,
    enabled: true,
    priority: 0,
    provenance: "manual",
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: seed.updatedAt,
    updatedAt: seed.updatedAt,
  };
  mountReader({
    letters: [seed],
    open: "n1",
    rows: { [`rule:${rule.id}`]: rule },
    host: {
      places: { ohbox: READER_PLACE, screener: { ...READER_PLACE, id: "screener", body: "screener" } },
    },
  });
  const openCard = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Bigexchange / }));
    });
    return within(screen.getByRole("dialog", { name: /Bigexchange$/ }));
  };
  const choose = (card: ReturnType<typeof within>, name: RegExp) =>
    act(async () => void fireEvent.click(card.getByRole("radio", { name })));
  return { openCard, choose };
}

describe("a person's unmatched subject rule on the card", () => {
  it("stays off the whole domain's card", async () => {
    const { openCard, choose } = bigexchange();
    const card = await openCard();
    expect(card.getByText(SUBJECT_RULE)).toBeTruthy();
    await choose(card, DOMAIN_RADIO);
    expect(card.queryByText(SUBJECT_RULE), "the rule is one person's, not the domain's").toBeNull();
  });

  it("is named at the address itself, before the switch and after switching back", async () => {
    const { openCard, choose } = bigexchange();
    const card = await openCard();
    expect(card.getByText(SUBJECT_RULE)).toBeTruthy();
    await choose(card, DOMAIN_RADIO);
    await choose(card, ADDRESS_RADIO);
    expect(card.getByText(SUBJECT_RULE)).toBeTruthy();
  });
});
