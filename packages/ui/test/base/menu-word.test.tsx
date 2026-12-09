/**
 * HOW A MENU'S OWN WORD WRAPS, in a real browser: the choice a person reads is the menu's first claim on its room.
 * A word too long for the menu breaks at a break the language makes, hyphen and all — never bare in the middle of
 * a word while the note beside it keeps its line.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { Menu, MenuItem } from "../../src/base/index.js";
import { DEVICES, entryCss, fontsCss, type Device, type Entry, type Face } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof launch>> | null = null;
beforeAll(async () => {
  browser = await launch(chromium);
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** The menu laid in a page of the entry, in the device's window, in the language named; `read` runs inside it. */
async function drawn<T>(
  parts: ReactNode,
  read: () => T,
  at: { entry?: Entry; device?: Device; face?: Face; lang?: string } = {},
): Promise<T> {
  const { entry = "base", device = "desktop", face = "paper", lang = "en" } = at;
  const [width, height] = DEVICES[device].window;
  const tab = await browser!.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  try {
    const attrs = Object.entries({
      "data-face": face,
      "data-scheme": "light",
      ...DEVICES[device].root,
      "data-icons": "1",
      "data-rm": "1",
    })
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("");
    await tab.setContent(`<!doctype html><html lang="${lang}"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss(entry)}</style><style>html,body{margin:0}</style></head>
<body><div class="oh-root">${renderToStaticMarkup(parts)}</div></body></html>`);
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate(read);
  } finally {
    await tab.close();
  }
}

/** Every menu item's own word: how many lines it stands in, and whether a break carries the hyphen the language writes. */
const wordsInMenu = () => {
  const menu = document.querySelector('[role="menu"]')!;
  return [...menu.querySelectorAll('[role^="menuitem"]')].map((item) => {
    const word = item.querySelector(".oh-menu-word")!;
    const range = document.createRange();
    range.selectNodeContents(word);
    const lines = [...range.getClientRects()].filter((line) => line.width > 0);
    const whole = document.createElement("span");
    whole.textContent = word.textContent;
    whole.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
    word.append(whole);
    const full = whole.getBoundingClientRect().width;
    whole.remove();
    const rows = new Set(lines.map((line) => Math.round(line.top))).size;
    /* Letters alone span the word; a break the language makes adds a hyphen the text does not have. */
    const hyphenated = lines.reduce((sum, line) => sum + line.width, 0) - full >= (rows - 1) * 2;
    return { word: word.textContent, lines: rows, hyphenated };
  });
};

describe("the word a menu item chooses", () => {
  it.each([
    ["paper", "desktop", "en"],
    ["mono", "desktop", "en"],
    ["paper", "desktop", "de"],
    ["mono", "desktop", "de"],
    ["paper", "phone", "de"],
    ["mono", "phone", "de"],
  ] as const)(
    "in %s on a %s, in %s: every choice stands whole on one line, the note taking what is left",
    async (face, device, lang) => {
      const note =
        lang === "de"
          ? "vorgeschlagen 80 % · + abmelden, falls angeboten"
          : "suggested 80% · + unsubscribe if offered";
      const got = await drawn(
        <div style={{ position: "relative", height: 600 }}>
          <Menu
            open
            onClose={() => {}}
            label="Wählen"
            anchor={{ x: 20, y: 20 }}
            title="Werkstattpost Keramik"
          >
            <MenuItem keyHint="h" onPress={() => {}}>
              Ohbox
            </MenuItem>
            <MenuItem checked keyHint="n" note={note} onPress={() => {}}>
              {lang === "de" ? "Aussortieren" : "Screen out"}
            </MenuItem>
            <MenuItem keyHint="x" note={note} onPress={() => {}}>
              Spam
            </MenuItem>
          </Menu>
        </div>,
        wordsInMenu,
        { face, device, lang },
      );
      expect(got.map((item) => [item.word, item.lines])).toEqual(got.map((item) => [item.word, 1]));
    },
    60_000,
  );

  it("in German breaks a word the menu cannot hold at a hyphen, not bare in the middle", async () => {
    const got = await drawn(
      <div style={{ position: "relative", height: 600 }}>
        <Menu open onClose={() => {}} label="Wählen" anchor={{ x: 20, y: 20 }} title="Werkstattpost Keramik">
          <MenuItem keyHint="h" onPress={() => {}}>
            Unvergleichbarkeitsverpflichtungsgrundlage
          </MenuItem>
        </Menu>
      </div>,
      wordsInMenu,
      { face: "mono", lang: "de" },
    );
    expect(got).toHaveLength(1);
    expect(got[0].lines).toBeGreaterThan(1);
    expect(got[0].hyphenated).toBe(true);
  }, 60_000);

  it("wraps an unbroken label inside a narrow menu", async () => {
    const overflow = await drawn(
      <Menu open onClose={() => {}} label="Choose" anchor={{ x: 20, y: 20 }}>
        <MenuItem keyHint="h" onPress={() => {}}>
          {"wideunbrokenlabel".repeat(12)}
        </MenuItem>
      </Menu>,
      () => {
        const menu = document.querySelector('[role="menu"]')!;
        return menu.scrollWidth - menu.clientWidth;
      },
      { device: "phone" },
    );
    expect(overflow).toBeLessThanOrEqual(1);
  }, 60_000);
});
