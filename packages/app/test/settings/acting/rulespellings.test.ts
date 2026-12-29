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

const model = {
  rules: [
    rule("first", "hausverwaltung.example hausverwaltung.example hauptstraße 12", "INBOX"),
    rule("second", "shop.example shop.example ofﬁce", "News"),
  ],
  facets: [
    { folder: "INBOX", name: "Ohbox" },
    { folder: "News", name: "News" },
  ],
};

describe("the rules search by the spellings copied from a letter", () => {
  it("finds a rule when a copied spelling folds to what was typed", () => {
    // "Hauptstrasse" typed against a stored "straße": ß folds to ss.
    expect(rulesShown(model, "Hauptstrasse", "all")).toEqual([model.rules[0]]);
    // A copied ligature (ﬁ) against typed "office".
    expect(rulesShown(model, "office", "News")).toEqual([model.rules[1]]);
  });

  it("control: the plain spelling under the other facet finds nothing", () => {
    expect(rulesShown(model, "Hauptstraße", "News")).toEqual([]);
  });
});
