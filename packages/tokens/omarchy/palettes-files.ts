/**
 * mono's palettes as the token source holds them: `source/mono-palettes.json`, built from the Omarchy theme fixtures
 * through `buildMonoPalettes`. Shared by the generator and the regeneration test so both build exactly the same
 * bytes; `scripts/generate-design.mjs` then writes `src/design/mono-palettes.ts` and `mono-palette-sets.ts` from it.
 * `read` takes a path relative to the package root.
 */
import { buildMonoPalettes, type MonoPaletteSource } from "./palettes.js";

interface FixtureIndex {
  themes: { slug: string; name: string; mode: "light" | "dark" }[];
}

export const MONO_PALETTES_SOURCE = "source/mono-palettes.json";

export function monoPaletteSourceText(read: (rel: string) => string): string {
  const index = JSON.parse(read("omarchy/fixtures/index.json")) as FixtureIndex;
  const sources: MonoPaletteSource[] = index.themes.map((t) => ({
    ...t,
    colorsToml: read(`omarchy/fixtures/raw/${t.slug}.colors.toml`),
  }));
  const built = buildMonoPalettes(sources);
  const standard = JSON.parse(read("src/mono.json")) as Record<string, Record<string, string>>;
  const swatch = (t: Record<string, string>) => ({ panel: t["--panel"]!, accent: t["--accent"]! });
  const choices = [
    { slug: null, name: null, light: swatch(standard["mono-light"]!), dark: swatch(standard["mono-dark"]!) },
    ...built.map((p) => ({ slug: p.slug, name: p.name, light: swatch(p.light), dark: swatch(p.dark) })),
  ];
  const sets = Object.fromEntries(built.map((p) => [p.slug, { mode: p.mode, light: p.light, dark: p.dark }]));
  const about = "Generated from omarchy/fixtures by scripts/generate-mono-palettes.ts; never hand-edited.";
  // As the repository's formatter writes JSON, so a format check of the committed file passes.
  return `${JSON.stringify({ about, choices, sets }, null, 2)}\n`;
}
