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

/** The token names once, in the light set's order; a scheme that lacks one says so with null. */
function namesOf(sets) {
  const names = Object.keys(Object.values(sets)[0].light);
  for (const [slug, set] of Object.entries(sets))
    for (const scheme of ["light", "dark"])
      if (Object.keys(set[scheme]).join() !== names.filter((name) => name in set[scheme]).join())
        refuse(`${slug}: its ${scheme} tokens are not the ones, in the order, of the first palette`);
  return names;
}

export function monoPaletteSetsTs({ sets }, header) {
  const names = namesOf(sets);
  const first = Object.values(sets)[0];
  const line = (slug, set) => {
    const values = ["light", "dark"].map((scheme) =>
      names.map((name) =>
        set !== first && set[scheme][name] === first[scheme][name] ? 0 : (set[scheme][name] ?? null),
      ),
    );
    return `  \`${JSON.stringify([slug, set.mode, ...values])}\`,\n`;
  };
  return `${header}
export interface MonoPaletteSet {
  readonly mode: "light" | "dark";
  readonly light: Readonly<Record<string, string>>;
  readonly dark: Readonly<Record<string, string>>;
}

/** A value, 0 for the first palette's own, null for a token the scheme does not have. */
type Value = string | 0 | null;

/* The names stand once and each palette is one line of JSON with its values: the phone reads this file at every start. */
const NAMES =
  "${names.join(" ")}".split(
    " ",
  );
const SETS: readonly string[] = [
${Object.entries(sets)
  .map(([slug, set]) => line(slug, set))
  .join("")}];

const read = SETS.map((line) => JSON.parse(line) as [string, MonoPaletteSet["mode"], Value[], Value[]]);

function tokens(values: readonly Value[], first: readonly Value[]): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  NAMES.forEach((name, i) => {
    const value = values[i] === 0 ? first[i] : values[i];
    if (typeof value === "string") out[name] = value;
  });
  return out;
}

export const MONO_PALETTE_SETS: Readonly<Record<string, MonoPaletteSet>> = Object.fromEntries(
  read.map(([slug, mode, light, dark]) => [
    slug,
    { mode, light: tokens(light, read[0]![2]), dark: tokens(dark, read[0]![3]) },
  ]),
);
`;
}
