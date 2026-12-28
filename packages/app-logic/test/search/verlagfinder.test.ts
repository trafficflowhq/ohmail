import { describe, expect, it } from "vitest";
import { onePersonMeant, peopleFor } from "../../src/search/people.js";

/**
 * THE DOMAIN SHOWN IN SEARCH: the book stores the punycode form, the screen shows the readable one, so a
 * query typed against the readable domain must find the person too — while the raw address stays the exact match.
 */

const verlag = {
  name: "Verlag",
  address: "info@xn--bcher-kva.de",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
} as const;

const shop = {
  name: "Shop",
  address: "shop@xn--bcher-kva.de",
  count: 1,
  lastAt: 0,
  evidence: "they_wrote",
} as const;

describe("finding a person by the domain shown in search", () => {
  it("a query in the readable spelling finds the one person", () => {
    expect(peopleFor("büch", [verlag])).toEqual([verlag]);
    expect(peopleFor("info@bücher.de", [verlag])).toEqual([verlag]);
    expect(onePersonMeant("büch", [verlag])).toBe(verlag);
    expect(onePersonMeant("info@bücher.de", [verlag])).toBe(verlag);
  });

  it("the whole readable address is nearer than a longer one that begins with it", () => {
    const longer = { ...verlag, name: "Entwickler", address: "info@xn--bcher-kva.dev", count: 9, lastAt: 9 };
    expect(peopleFor("info@bücher.de", [longer, verlag])[0]).toBe(verlag);
    expect(onePersonMeant("info@bücher.de", [longer, verlag])).toBe(verlag);
  });

  it("two of them tie on the readable part, and the raw address still selects its own", () => {
    const book = [verlag, shop];
    const found = peopleFor("büch", book);
    expect(found).toHaveLength(2);
    expect(found).toContain(verlag);
    expect(found).toContain(shop);
    expect(onePersonMeant("büch", book)).toBeNull();
    expect(onePersonMeant("info@xn--bcher-kva.de", book)).toBe(verlag);
  });
});
