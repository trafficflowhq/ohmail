/**
 * THE PHONE'S LIST OF SERVERS KEEPS ITS EDGES, in a real browser: at the narrow and the usual phone width and on a
 * tablet, in both languages, light and dark, no word is cut or runs past its card's padding, every line of a card
 * starts at one edge and every name at one, a row's Forget stands at one edge too, and a tablet keeps room at the window's edge.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openServersPage } from "./servers-open.js";

const { chromium } = createRequire(resolve(process.cwd(), "package.json"))(
  "@playwright/test",
) as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser?.close());

const CASES = (["connecting", "live", "ended"] as const).flatMap((state) =>
  (
    [
      ["phone", 360, "de", "light"],
      ["phone", 360, "en", "dark"],
      ["phone", 412, "de", "dark"],
      ["fold", 719, "de", "dark"],
      ["foldl", 841, "en", "light"],
    ] as const
  ).map(([device, width, lang, scheme]) => ({ state, device, width, lang, scheme })),
);

it.each(CASES)(
  "$state on a $device of $width, $lang, $scheme",
  async ({ state, device, width, lang, scheme }) => {
    const page = await browser.newPage({ viewport: { width, height: 1400 }, isMobile: true, hasTouch: true });
    try {
      await openServersPage(
        page,
        `screen=servers&state=${state}&device=${device}&lang=${lang}&scheme=${scheme}`,
      );
      await page.locator(".oh-settingline").first().waitFor();
      const read = await page.evaluate(async () => {
        await document.fonts.ready;
        const near = (values: number[]) => [...new Set(values.map((v) => Math.round(v)))];
        const all = (s: string) => [...document.querySelectorAll<HTMLElement>(s)];
        const past: string[] = [];
        for (const card of all(".oh-settingssheet")) {
          const box = card.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(card).paddingLeft);
          const words = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          while (words.nextNode()) {
            range.selectNodeContents(words.currentNode);
            const at = range.getBoundingClientRect();
            if (at.width > 0 && (at.left < box.left + pad - 1 || at.right > box.right - pad + 1))
              past.push(words.currentNode.textContent ?? "");
          }
        }
        const title = document.querySelector(".oh-settingshead-title")!.getBoundingClientRect().left;
        return {
          past,
          room:
            Math.min(
              title,
              innerWidth - document.querySelector(".oh-settingssheet")!.getBoundingClientRect().right,
            ) >= 8,
          cards: near([title, ...all(".oh-settingssheet").map((e) => e.getBoundingClientRect().left)]).length,
          signs: near(all(".oh-settingline-name > .oh-icon").map((e) => e.getBoundingClientRect().left))
            .length,
          names: near(all(".oh-settingline-label").map((e) => e.getBoundingClientRect().left)).length,
          verbs: near(
            all(".oh-settingline .oh-button:last-child").map((e) => e.getBoundingClientRect().right),
          ).length,
        };
      });
      expect(read).toEqual({ past: [], room: true, cards: 1, signs: 1, names: 1, verbs: 1 });
    } finally {
      await page.close();
    }
  },
  60_000,
);
