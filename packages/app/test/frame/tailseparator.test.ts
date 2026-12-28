import { describe, expect, it } from "vitest";
import { fragmentOf, routeOf } from "../../src/frame/route.js";

describe("a copied link that ends in a slash", () => {
  it("round-trips a letter link with a trailing slash back to the canonical form", () => {
    expect(fragmentOf(routeOf("#/reads/m/a1/"))).toBe("#/reads/m/a1");
  });

  it("round-trips a thread link with query and a trailing slash, keeping wholeThread", () => {
    const found = routeOf("#/search/t/a1/?q=clay");
    expect(fragmentOf(found)).toBe("#/search/t/a1?q=clay");
    expect(found).toMatchObject({ open: "a1", wholeThread: true });
  });

  it("opens the letter on a contact address that ends in a slash", () => {
    expect(routeOf("#/address/artist%40example.test/m/a1/")).toMatchObject({
      place: "address",
      sub: "artist@example.test",
      open: "a1",
    });
  });

  it("reads the tags address with a trailing slash as the overview", () => {
    expect(fragmentOf(routeOf("#/tag/"))).toBe("#/tag");
  });
});
