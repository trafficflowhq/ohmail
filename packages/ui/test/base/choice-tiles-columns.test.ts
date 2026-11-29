import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * FOUR TILES IN A ROW ONLY WHERE FOUR NAMES FIT. On a phone the provider choice stood four to a row in a 342 px
 * column, and the names broke inside words ("Micros|oft", "Fastma|il", "Infoma|niak"). The design sets two to a
 * row on a phone and on a folded screen, four on a wide one; a grid of names gets its fourth column at 440 px.
 */

const css = readFileSync(
  fileURLToPath(new URL("../../src/base/Primitives/choice-tiles.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

describe("the choice tiles' columns", () => {
  it("no container narrower than 440 px puts four tiles in a row", () => {
    const fours = [...css.matchAll(/@container\s*\(min-width:\s*(\d+)px\)\s*\{([^{}]*\{[^{}]*\})+\s*\}/g)]
      .filter((m) => /repeat\(4,/.test(m[0]))
      .map((m) => Number(m[1]));
    expect(fours.length, "the wide rule is gone").toBeGreaterThan(0);
    expect(Math.min(...fours)).toBeGreaterThanOrEqual(440);
  });
});
