/* Writes source/mono-palettes.json (mono's palettes, built from the Omarchy theme fixtures through
   omarchy/palettes.ts), then src/design/ from the whole token source, palettes included.

   Run: npx tsx packages/tokens/scripts/generate-mono-palettes.ts
   The output is committed and DETERMINISTIC: test/mono-palettes-regeneration.test.ts rebuilds the source file and
   test/design-generated-identity.test.ts the generated ones, so no file can be hand-edited. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MONO_PALETTES_SOURCE, monoPaletteSourceText } from "../omarchy/palettes-files.js";
import { generate } from "./generate-design.mjs";

const here = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
writeFileSync(
  here(MONO_PALETTES_SOURCE),
  monoPaletteSourceText((rel) => readFileSync(here(rel), "utf8")),
);
mkdirSync(here("src/design"), { recursive: true });
for (const [name, text] of Object.entries(generate())) writeFileSync(here(`src/design/${name}`), text);
console.log(`written: ${MONO_PALETTES_SOURCE} and src/design/`);
