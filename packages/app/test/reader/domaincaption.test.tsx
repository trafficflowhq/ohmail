/** @vitest-environment jsdom */
/**
 * A domain rule with subject and body terms names who else is affected on the card: the whole domain
 * first, then each term. The same terms on a sender rule keep naming only the terms.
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
    id: "domainrule",
    kind: "domain",
    match: "mail.bigexchange.example",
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

describe("a domain rule's note on the card", () => {
  it.each([
    ["en", "Everyone at @mail.bigexchange.example · Subject contains “Invoice” · Text contains “Blue”"],
    ["de", "Alle bei @mail.bigexchange.example · Betreff enthält „Invoice“ · Text enthält „Blue“"],
  ] as const)("names the domain and both terms (%s)", async (lang, note) => {
    const open = bigexchange({ subjectContains: "Invoice", bodyContains: "Blue" }, lang);
    const card = await open();
    expect(card.getByText(note)).toBeTruthy();
  });

  it("keeps the sender-only note for a sender rule with the same terms", async () => {
    const open = bigexchange(
      { kind: "sender", match: FROM.address, subjectContains: "Invoice", bodyContains: "Blue" },
      "en",
    );
    const card = await open();
    expect(card.getByText("Subject contains “Invoice” · Text contains “Blue”")).toBeTruthy();
    expect(card.queryByText(/Everyone at .* · /)).toBeNull();
  });
});
