/* mono's palettes: source/mono-palettes.json, written as src/design/mono-palettes.ts (the switcher's list: names
   and swatch colours, small enough to load with the settings) and src/design/mono-palette-sets.ts (every palette's
   full token sets, loaded only when a palette is worn).

   The source file itself is the mapping's output over the Omarchy theme fixtures (omarchy/palettes.ts), written by
   `npx tsx packages/tokens/scripts/generate-mono-palettes.ts`; test/mono-palettes-regeneration.test.ts holds it to
   that output. */
import { SourceError } from "./design-lib.mjs";

const refuse = (msg) => {
  throw new SourceError(msg);
};

/** The source's two lists, checked for the shape the emitted files promise. */
export function palettesOf(source) {
  const { choices, sets } = source ?? {};
  if (!Array.isArray(choices) || choices.length === 0) refuse("mono-palettes.json: no choices");
  if (choices[0].slug !== null) refuse("mono-palettes.json: Standard (slug null) must come first");
  if (typeof sets !== "object" || sets === null) refuse("mono-palettes.json: no sets");
  for (const choice of choices.slice(1)) {
    if (!sets[choice.slug]) refuse(`mono-palettes.json: ${choice.slug} has no set`);
  }
  return { choices, sets };
}

/** One choice as the repository's formatter writes it, so a check of the generated file passes. */
function choiceText(choice) {
  const swatch = (s) => `{ panel: ${JSON.stringify(s.panel)}, accent: ${JSON.stringify(s.accent)} }`;
  return `  {
    slug: ${JSON.stringify(choice.slug)},
    name: ${JSON.stringify(choice.name)},
    light: ${swatch(choice.light)},
    dark: ${swatch(choice.dark)},
  },
`;
}

export function monoPalettesTs({ choices }, header) {
  return `${header}
/** One choice in the switcher: its slug (null for Standard), its name, and a swatch per scheme. */
export interface MonoPaletteChoice {
  readonly slug: string | null;
  readonly name: string | null;
  readonly light: { readonly panel: string; readonly accent: string };
  readonly dark: { readonly panel: string; readonly accent: string };
}

export const MONO_PALETTES: readonly MonoPaletteChoice[] = [
${choices.map(choiceText).join("")}];

/** A stored or wired palette slug, kept only when this build carries it; null (Standard) otherwise. */
export function monoPaletteOf(raw: unknown): string | null {
  return typeof raw === "string" && MONO_PALETTES.some((p) => p.slug === raw) ? raw : null;
}

/** Every palette's full token sets, loaded only when one is worn. */
export function loadMonoPaletteSets(): Promise<typeof import("./mono-palette-sets.js")> {
  return import("./mono-palette-sets.js");
}
`;
}

export function monoPaletteSetsTs({ sets }, header) {
  return `${header}
export interface MonoPaletteSet {
  readonly mode: "light" | "dark";
  readonly light: Readonly<Record<string, string>>;
  readonly dark: Readonly<Record<string, string>>;
}

/* One line of JSON per palette: the file stays a short list however many tokens a set carries. */
const SETS: readonly string[] = [
${Object.entries(sets)
  .map(([slug, set]) => `  \`${JSON.stringify({ slug, ...set })}\`,\n`)
  .join("")}];

export const MONO_PALETTE_SETS: Readonly<Record<string, MonoPaletteSet>> = Object.fromEntries(
  SETS.map((line) => {
    const { slug, ...set } = JSON.parse(line) as MonoPaletteSet & { slug: string };
    return [slug, set];
  }),
);
`;
}
