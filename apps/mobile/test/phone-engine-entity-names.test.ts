/**
 * mailparser encodes text with `he`, whose tables of entity names the phone's engine holds a second time in the tree
 * `entities` decodes with; a shim reads them from there (`shims/he.mjs`). This file finds the library out of the
 * artifact's graph and compares the shim with it, for every character and for mixed texts.
 */
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildPhoneEngine, bundleProbe, REPO } from "../scripts/bundle-engine.mjs";

const require_ = createRequire(import.meta.url);
/** As the engine's mail parser resolves them, not as this app would. */
const ofParser = createRequire(createRequire(join(REPO, "packages", "core", "package.json")).resolve("mailparser"));

type Encode = (text: string, options?: { useNamedReferences: boolean }) => string;

let dir = "";
let phone: { encode: Encode };
beforeAll(async () => {
  const probe = await bundleProbe(
    `export { encode } from ${JSON.stringify(join(REPO, "apps/mobile/src/engine/shims/he.mjs"))};\n`,
  );
  dir = probe.dir;
  phone = require_(probe.bundlePath) as typeof phone;
}, 120_000);
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

it("the artifact carries the shim and not the library", async () => {
  const { inputs } = await buildPhoneEngine({ write: false });
  expect(inputs.filter((p: string) => /node_modules\/he\//.test(p))).toEqual([]);
  expect(inputs.filter((p: string) => /shims\/he\.mjs$/.test(p))).toHaveLength(1);
  expect(inputs.some((p: string) => /mailparser\/lib\/mail-parser\.js$/.test(p))).toBe(true);
}, 120_000);

describe("entity names", () => {
  it("answers what `he` answers for every character, alone and before a combining mark, and for mixed texts", () => {
    const he = ofParser("he") as { encode: Encode };
    const same = (text: string) => {
      for (const options of [undefined, { useNamedReferences: true }]) {
        const [want, got] = [he.encode(text, options), phone.encode(text, options)];
        if (want !== got) expect(got, JSON.stringify(text)).toBe(want);
      }
    };
    const marks = ["", "\u20D2", "\u0338", "\uFE00", "\u200A", "\u20E5", "\u0331", "\u0333", "j"];
    for (const mark of marks) for (let c = 0; c < 0x3000; c++) same(String.fromCharCode(c) + mark);
    for (let c = 0x3000; c < 0x10000; c++) same(String.fromCharCode(c));
    for (let c = 0x1d400; c < 0x1d800; c++) same(String.fromCodePoint(c));
    same("a <b> & \"c\" 'd' `e` fj >\u20D2 <\u20D2 =\u20E5 \u2229\uFE00\u2229 \uD835 \uDD04 \u{1F600}\n\tüß€");
    expect(phone.encode("ü ≤ \u00a0", { useNamedReferences: true })).toBe("&uuml; &le; &nbsp;");
  });
});
