/**
 * THE MONO PALETTES: every theme in the fixture set, mapped by the same law the desktop's live
 * feed uses (`map.ts`), into both schemes. Mono's own look is the static `src/mono.css` pair
 * (tokyo-night dark, flexoki-light light); a palette is one of these themes worn instead, on a
 * host where Mono does not follow the desktop theme.
 *
 * Pure: the caller hands the fixture index and each theme's `colors.toml`, so the generator
 * (`scripts/generate-mono-palettes.ts`) and its regeneration test build the same output.
 */
import { toDesignSlots } from "./design-slots.js";
import { mapOmarchyThemePair } from "./map.js";

export interface MonoPaletteSource {
  slug: string;
  name: string;
  mode: "light" | "dark";
  colorsToml: string;
}

export interface BuiltMonoPalette {
  slug: string;
  name: string;
  mode: "light" | "dark";
  light: Record<string, string>;
  dark: Record<string, string>;
}

/** Dark palettes first, then light ones, each by name: the order the switcher draws. */
export function buildMonoPalettes(sources: readonly MonoPaletteSource[]): BuiltMonoPalette[] {
  const out: BuiltMonoPalette[] = [];
  for (const source of sources) {
    const mapped = mapOmarchyThemePair({ colorsToml: source.colorsToml });
    /* A theme the law refuses, or whose other scheme it cannot derive within the floors, is not
       offered: a palette has to hold in both schemes, because the scheme control is separate. */
    if (mapped === null || mapped.counterpart === null) continue;
    /* Both names of every colour: the old stylesheets' slots, as the law writes them, and the design's, as
       `design-slots.ts` renames them, so the views of either kind wear the palette. */
    const native = { ...mapped.native.tokens, ...toDesignSlots(mapped.native.tokens) };
    const other = { ...mapped.counterpart.tokens, ...toDesignSlots(mapped.counterpart.tokens) };
    out.push({
      slug: source.slug,
      name: source.name,
      mode: mapped.mode,
      light: mapped.mode === "light" ? native : other,
      dark: mapped.mode === "dark" ? native : other,
    });
  }
  const rank = (p: BuiltMonoPalette) => (p.mode === "dark" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en"));
}
