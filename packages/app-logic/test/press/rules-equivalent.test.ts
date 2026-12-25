import { expect, it } from "vitest";
import { filterRules } from "../../src/press/rule-list.js";

type Rule = Parameters<typeof filterRules>[0][number];

/** A rule fixture: same domain and destination, the term the case is about. */
const rule = (id: string, term: { subjectContains?: string; bodyContains?: string }): Rule =>
  ({
    id,
    kind: "sender",
    match: "shop.example",
    destination: "INBOX",
    priority: 1,
    provenance: "manual",
    enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...term,
  }) as Rule;

// One rule stores the name decomposed (base letter plus combining marks), one stores an
// accented body. Both must be findable by the typed query no matter which form each side uses.
const decomposedName = rule("name-rule", { subjectContains: "Mu\u0308ller" });
const accentedBody = rule("body-rule", { bodyContains: "Caf\u00e9" });

it("a padded uppercase query finds the decomposed subject", () => {
  expect(filterRules([decomposedName], " MÜLLER ", "all")).toEqual([decomposedName]);
  expect(filterRules([decomposedName], " MÜLLER ", "all")[0]).toBe(decomposedName);
});

it("a decomposed query finds the composed body term", () => {
  expect(filterRules([accentedBody], "Cafe\u0301", "all")).toEqual([accentedBody]);
  expect(filterRules([accentedBody], "Cafe\u0301", "all")[0]).toBe(accentedBody);
});

it("a facet hides both", () => {
  expect(filterRules([decomposedName, accentedBody], "MÜLLER", "ohmail/News")).toEqual([]);
  expect(filterRules([decomposedName, accentedBody], "Cafe\u0301", "ohmail/News")).toEqual([]);
});

it("an unaccented query does not reach the accented term", () => {
  expect(filterRules([accentedBody], "Cafe", "all")).toEqual([]);
});

it("an empty query keeps both in order", () => {
  expect(filterRules([decomposedName, accentedBody], "   ", "all")).toEqual([decomposedName, accentedBody]);
});
