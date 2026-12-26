import { describe, expect, it } from "vitest";
import { rulesShown, type RuleItem } from "../../../src/settings/rules/model.js";

const rule = (id: string, finds: string, folder: string): RuleItem => ({
  id,
  who: finds,
  person: null,
  what: `Mail from ${finds}`,
  folder,
  place: "Ohbox",
  origin: "from a Screener decision",
  byOhmail: false,
  notes: [],
  outranked: false,
  queued: false,
  places: [{ folder, name: "Ohbox", current: true }],
  finds,
});

describe("the rules search and pasted blank words", () => {
  it("finds rules whose stored spaces are nonbreaking when a plain-space search comes in", () => {
    const model = {
      rules: [
        rule("first", "rechnung\u00a0juni", "INBOX"),
        rule("second", "rechnung\u202fjuni", "News"),
        rule("third", "rechnung juli", "INBOX"),
      ],
      facets: [
        { folder: "INBOX", name: "Ohbox" },
        { folder: "News", name: "News" },
      ],
    };
    const found = rulesShown(model, "Rechnung Juni", "all");
    // The two rules that hold a nonbreaking space, in their stored order, as the same objects.
    expect(found).toEqual([model.rules[0], model.rules[1]]);
    // Under the INBOX facet only the first of them.
    expect(rulesShown(model, "Rechnung Juni", "INBOX").map((x) => x.id)).toEqual(["first"]);
  });

  it("matches a pasted narrow nonbreaking space against a rule with a plain space", () => {
    const model = {
      rules: [rule("plain", "rechnung juni", "INBOX"), rule("joined", "rechnungjuni", "INBOX")],
      facets: [{ folder: "INBOX", name: "Ohbox" }],
    };
    expect(rulesShown(model, "rechnung\u202fjuni", "all").map((x) => x.id)).toEqual(["plain"]);
    // Joining the words is not done: a query with no blank at all leaves the spaced rule unmatched.
    expect(rulesShown(model, "rechnungjuni", "all").map((x) => x.id)).toEqual(["joined"]);
  });
});
