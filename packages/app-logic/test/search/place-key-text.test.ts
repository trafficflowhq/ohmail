import { describe, expect, it } from "vitest";
import { folderKeyOf, folderPicks } from "../../src/search/place-inventory.js";

describe("folderKeyOf keeps ordinary folder names as text", () => {
  it("returns the literal name for names that collide with object properties", () => {
    expect(folderKeyOf("constructor")).toBe("constructor");
    expect(folderKeyOf("toString")).toBe("toString");
    expect(folderKeyOf("valueOf")).toBe("valueOf");
  });

  it("still maps known folders to their view and unknown ones to their leaf", () => {
    expect(folderKeyOf("INBOX")).toBe("ohbox");
    expect(folderKeyOf("ohmail/News")).toBe("reads");
    expect(folderKeyOf("Work/Paper")).toBe("Paper");
  });
});

describe("folderPicks over mixed plain and view folders", () => {
  it("disambiguates duplicate leaves by the raw path and keeps the order", () => {
    const picks = folderPicks(["constructor", "Work/Paper", "Home/Paper"]);
    expect(picks.map((p) => p.key)).toEqual(["constructor", "Work/Paper", "Home/Paper"]);
    expect(picks.map((p) => p.raw)).toEqual(["constructor", "Work/Paper", "Home/Paper"]);
    expect(picks.map((p) => p.group)).toEqual(["folder", "folder", "folder"]);
  });
});
