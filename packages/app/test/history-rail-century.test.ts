/** The rail's month steps keep the year of a padded early month, not the 1900s Date.UTC would fill in. */
import { expect, it } from "vitest";
import { railOf } from "../src/history/months.js";

const monthStep = (month: string) => ({ month, start: 0, count: 1 });

it("the padded early month says its own year in English", () => {
  const { entries } = railOf([monthStep("0099-07")], "0099-07", {
    years: false,
    locale: "en",
    undated: "none",
  });
  expect(entries.find((e) => e.id === "m:0099-07")).toBeDefined();
  expect(entries.find((e) => e.id === "m:0099-07")?.title).toContain("July 99");
});

it("the padded early month says its own year in German", () => {
  const { entries } = railOf([monthStep("0099-07")], "0099-07", {
    years: false,
    locale: "de",
    undated: "none",
  });
  expect(entries.find((e) => e.id === "m:0099-07")).toBeDefined();
  expect(entries.find((e) => e.id === "m:0099-07")?.title).toContain("Juli 99");
});

it("a plain four-digit year keeps its full digits in both locales", () => {
  const en = railOf([monthStep("1999-07")], "1999-07", { years: false, locale: "en", undated: "none" });
  expect(en.entries.find((e) => e.id === "m:1999-07")?.title).toContain("July 1999");
  const de = railOf([monthStep("1999-07")], "1999-07", { years: false, locale: "de", undated: "none" });
  expect(de.entries.find((e) => e.id === "m:1999-07")?.title).toContain("Juli 1999");
});
