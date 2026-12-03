/**
 * mono's palettes are the mapping's output over the fixture themes, never hand-edited: this
 * rebuilds the token source's palette file exactly as `scripts/generate-mono-palettes.ts` writes
 * it and compares it with the committed one (the two files generated from it are held by
 * `design-generated-identity.test.ts`). It also holds the list's promises: Standard first and
 * equal to Mono's own static pair, every palette worn in both schemes, every slug unique.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MONO_PALETTES_SOURCE, monoPaletteSourceText } from "../omarchy/palettes-files.js";
import { MONO_PALETTES, monoPaletteOf } from "../src/design/mono-palettes.js";
import { MONO_PALETTE_SETS } from "../src/design/mono-palette-sets.js";

const root = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const read = (rel: string) => readFileSync(root(rel), "utf8");

describe("the mono palettes", () => {
  it("are exactly what the generator writes", () => {
    expect(read(MONO_PALETTES_SOURCE)).toBe(monoPaletteSourceText(read));
  });

  it("start with Standard, Mono's own pair", () => {
    const standard = JSON.parse(read("src/mono.json")) as Record<string, Record<string, string>>;
    expect(MONO_PALETTES[0]).toEqual({
      slug: null,
      name: null,
      light: { panel: standard["mono-light"]!["--panel"], accent: standard["mono-light"]!["--accent"] },
      dark: { panel: standard["mono-dark"]!["--panel"], accent: standard["mono-dark"]!["--accent"] },
    });
  });

  it("offer every fixture theme, each with a set for both schemes", () => {
    const index = JSON.parse(read("omarchy/fixtures/index.json")) as { themes: { slug: string }[] };
    const slugs = MONO_PALETTES.slice(1).map((p) => p.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect([...slugs].sort()).toEqual(index.themes.map((t) => t.slug).sort());
    for (const slug of slugs) {
      const set = MONO_PALETTE_SETS[slug!]!;
      expect(Object.keys(set.light).length).toBeGreaterThan(40);
      // Both slot names of the ground, the sheet and the accent, in both schemes: old views and new wear it.
      for (const scheme of [set.light, set.dark])
        for (const slot of ["--canvas", "--ground", "--panel", "--sheet", "--accent", "--hot"])
          expect(scheme[slot], `${slug} ${slot}`).toMatch(/^#/);
    }
  });

  it("read a stored slug only when this build carries it", () => {
    expect(monoPaletteOf("everforest")).toBe("everforest");
    expect(monoPaletteOf("no-such-theme")).toBeNull();
    expect(monoPaletteOf(null)).toBeNull();
    expect(monoPaletteOf(42)).toBeNull();
  });
});
