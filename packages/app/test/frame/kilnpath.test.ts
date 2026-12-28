import { describe, expect, it } from "vitest";
import { routeOf } from "../../src/frame/route.js";

describe("a copied link ending in a slash keeps its query", () => {
  it("reads a search link with a final slash as the search with its words", () => {
    const copied = routeOf("#/search/?q=kiln");
    expect(copied).toEqual(routeOf("#/search?q=kiln"));
    expect(copied.place).toBe("search");
    expect(copied.words).toEqual({ q: "kiln" });
  });

  it("reads a history link with a final slash as the plain history", () => {
    const copied = routeOf("#/history/");
    expect(copied).toEqual(routeOf("#/history"));
    expect(copied.place).toBe("history");
  });

  it("reads a folder link with a final slash by the folder alone", () => {
    const copied = routeOf("#/folder/f-2/");
    expect(copied).toEqual(routeOf("#/folder/f-2"));
    expect(copied.place).toBe("folder");
    expect(copied.sub).toBe("f-2");
  });

  it("keeps a thread tail that a final slash follows", () => {
    const copied = routeOf("#/search/t/a1/?q=kiln");
    expect(copied).toEqual(routeOf("#/search/t/a1?q=kiln"));
    expect(copied.open).toBe("a1");
    expect(copied.wholeThread).toBe(true);
  });
});
