import { describe, expect, it } from "vitest";
import { rulesShown, type RuleItem } from "../../../src/settings/rules/index.js";

const rule = (id: string, finds: string): RuleItem => ({
  id,
  who: finds,
  person: null,
  what: `Mail from ${finds}`,
  folder: "INBOX",
  place: "Ohbox",
  origin: "from a Screener decision",
  byOhmail: false,
  notes: [],
  outranked: false,
  queued: false,
  places: [{ folder: "INBOX", name: "Ohbox", current: true }],
  finds,
});

const MODEL = {
  rules: [rule("first", "müller"), rule("second", "bu\u0308ro")],
  facets: [{ folder: "INBOX", name: "Ohbox" }],
};

describe("the rules search and written accents", () => {
  it("finds a rule whose umlaut arrived in the other form from another device", () => {
    // Stored precomposed, searched with a combining mark: still the same name.
    expect(rulesShown(MODEL, " Mu\u0308ller ", "all").map((x) => x.id)).toEqual(["first"]);
    // Stored as a letter and a combining mark, searched precomposed: still the same name.
    expect(rulesShown(MODEL, "B\u00dcRO", "all").map((x) => x.id)).toEqual(["second"]);
  });

  it("keeps accents significant: plain letters do not match an umlaut", () => {
    expect(rulesShown(MODEL, "muller", "all")).toEqual([]);
  });
});
