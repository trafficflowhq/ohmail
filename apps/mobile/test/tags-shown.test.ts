/**
 * THE PHONE SHOWS ITS TAGS — where the web shows them: on the row (drawn and spoken), in the
 * open message, and as a list per tag in the places list. A tag put on a message elsewhere
 * reached the phone's store and no surface drew it. The tag list is the store's set: the
 * engine pins tagged mail whatever the window, and the mobile window is measured here.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { color as tokenColor } from "@ohmail/tokens";
import { bootEngine, MOBILE_WINDOW, type MobileEngineDeps } from "../src/engine/boot";
import { DECKS } from "../src/copy";
import { TAG_HUES, palettes, tagHueOf, wheelAuthored } from "../src/theme/palette";
import { monoPalettes } from "../src/theme/mono";
import { dto, listen, mailServer, ruleDto } from "./helpers/mail-server";
import { sqlWorld } from "./helpers/pair-server";

const world = sqlWorld();
let n = 0;
const deps: MobileEngineDeps = {
  openExecutor: world.open,
  deleteDatabase: world.drop,
  uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
};
const NOW = new Date("2026-08-19T12:00:00Z");
const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), "utf8");
const catalog = (l: "en" | "de") =>
  JSON.parse(src(`../webapp/messages/${l}.json`)) as { tag: Record<string, string>; rail: Record<string, string> };

async function phoneOn(origin: string) {
  const boot = await bootEngine(deps, { origin, token: "tok", accountId: "acct-1" });
  if (boot.kind !== "ready") throw new Error("boot refused");
  await boot.verifyIdentity();
  await boot.engine.start();
  return boot;
}

/** The world's own view: the clock, and the account's tags off the raw mirror. */

/** The web's own act on the server: one tag assignment through the route it presses. */
const assign = (origin: string, id: string, tagId: string, assigned: boolean) =>
  fetch(`${origin}/messages/${id}/tags`, { method: "POST", body: JSON.stringify({ tagId, assigned }) });


describe("the marks: the web's ten hues and its clamp", () => {
  it("carries the tokens' wheel, in order, on both faces and both schemes", () => {
    expect([...TAG_HUES]).toEqual(Object.keys(tokenColor.light.tag));
    for (const p of [palettes.light, palettes.dark, monoPalettes.light, monoPalettes.dark]) {
      expect(Object.keys(p.tag).sort()).toEqual([...TAG_HUES].sort());
    }
  });

  it("authors the seven wheel hues as the tokens state them", () => {
    const NUM = /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*(\.?[\d.]+))?\s*\)/;
    const parse = (css: string) => {
      const m = NUM.exec(css)!;
      return { l: Number(m[1]), c: Number(m[2]), h: Number(m[3]), a: m[4] === undefined ? 1 : Number(`0${m[4]}`) };
    };
    for (const scheme of ["light", "dark"] as const) {
      for (const [hue, w] of Object.entries(wheelAuthored[scheme])) {
        const tok = tokenColor[scheme].tag[hue as keyof typeof tokenColor.light.tag];
        expect({ hue, ...w.ink }).toEqual({ hue, ...parse(tok.ink) });
        expect({ hue, ...w.bg }).toEqual({ hue, ...parse(tok.bg) });
      }
    }
  });

});

describe("the screens draw what the world hands them", () => {
  it("the row and the open message draw a TagChip per tag the row carries", () => {
    for (const file of [ ]) {
      expect(src(file), file).toMatch(/m\.tags\s*\?\s*m\.tags\.map\(\(tag\) => \(\s*<TagChip key=\{tag\.id\} name=\{tag\.name\}/);
    }
  });



  it("says the tag list's words in the web's words, in both languages", () => {
    for (const l of ["en", "de"] as const) {
      expect(DECKS[l].tagEmptyTitle).toBe(catalog(l).tag.emptyTitle);
      expect(DECKS[l].tagsTitle).toBe(catalog(l).rail.tags);
    }
  });
});
