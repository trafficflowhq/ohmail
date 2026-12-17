/**
 * A LETTER'S HEAD STAYS COMPACT WITH A SENSITIVITY MARK. The mark is one short line under the name: the small shield
 * beside its word (never a line of its own), the Copy code action beside them as a quiet text button, and the chip that
 * says which mailbox it was delivered to on that same line while there is room. The whole head is no taller than the
 * 2.1.27 head for the same letter. Drawn in Chromium and WebKit with the mail entry's own sheets and faces, at a
 * desktop's width and a phone's, in English and German.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launch } from "../../../../test/compare/render.mjs";
import { Button, Icon } from "../../src/base/index.js";
import { MessageHead } from "../../src/mail/index.js";
import { DEVICES, entryCss, fontsCss, type Device } from "../compare/harness.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof launch>>;
const browsers: Partial<Record<"chromium" | "webkit", Browser>> = {};
beforeAll(async () => {
  browsers.chromium = await launch(pw.chromium);
  browsers.webkit = await pw.webkit.launch();
}, 120_000);
afterAll(async () => {
  await Promise.all(Object.values(browsers).map((b) => b?.close()));
});

const WORDS = {
  en: { mark: "Verification code", copy: "Copy code", delivered: "Work" },
  de: { mark: "Bestätigungscode", copy: "Code kopieren", delivered: "Arbeit" },
} as const;

/** An invented sender; the head as the reader draws a verification letter delivered to one of two mailboxes. */
function head(lang: keyof typeof WORDS, marked: boolean, copy = true) {
  const w = WORDS[lang];
  return (
    <MessageHead
      sender={{ name: "Cinderlock", address: "no-reply@cinderlock.invalid", onPress: () => {} }}
      stamp={{ when: "10:31", full: false, title: "Show the date" }}
      menu={{ label: "More", onPress: () => {} }}
      delivery={
        <span className="badge oh-badge" role="note">
          <span aria-hidden="true">{w.delivered}</span>
        </span>
      }
      marks={
        marked
          ? [
              {
                text: w.mark,
                content: (
                  <>
                    <Icon name="shield" size={16} /> {w.mark}{" "}
                    {copy ? (
                      <Button kind="quiet" size="s" onPress={() => {}}>
                        {w.copy}
                      </Button>
                    ) : null}
                    <span role="status" />
                  </>
                ),
              },
            ]
          : undefined
      }
    />
  );
}

interface Drawn {
  height: number;
  /** The shield's middle, the word's, Copy code's and the chip's. */
  iconMid: number;
  wordMid: number;
  buttonMid: number;
  chipMid: number;
  /** The mark and the chip fit side by side in the line they stand in. */
  room: boolean;
}

async function draw(
  engine: "chromium" | "webkit",
  [device, viewport, width]: Case,
  lang: keyof typeof WORDS,
  marked: boolean,
  copy = true,
) {
  const root = {
    "data-face": "paper",
    "data-scheme": "light",
    ...DEVICES[device].root,
    "data-icons": "1",
    "data-rm": "1",
  };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const tab = await browsers[engine]!.newPage({ viewport: { width: viewport, height: 844 } });
  try {
    await tab.setContent(`<!doctype html><html lang="${lang}"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style><style>html,body{margin:0}</style></head>
<body><div class="oh-root"><div style="width:${width}px">${renderToStaticMarkup(head(lang, marked, copy))}</div></div></body></html>`);
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate((word: string): Drawn => {
      const box = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? new DOMRect(0, 0, 0, 0);
      const mid = (r: DOMRect) => r.top + r.height / 2;
      const mark = document.querySelector(".oh-messagehead-mark");
      let text: Text | null = null;
      if (mark) {
        const walk = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null)
          if (n.data.includes(word)) text = n;
      }
      const range = document.createRange();
      if (text) range.selectNodeContents(text);
      const chip = document.querySelector(".oh-messagehead-delivery");
      const line = mark?.parentElement;
      const gap = line ? parseFloat(getComputedStyle(line).columnGap) || 0 : 0;
      return {
        height: box(document.querySelector(".oh-messagehead")).height,
        iconMid: mid(box(mark?.querySelector(".oh-icon"))),
        wordMid: text ? mid(range.getClientRects()[0]!) : 0,
        buttonMid: mid(box(mark?.querySelector("button"))),
        chipMid: mid(box(chip?.querySelector(".oh-badge"))),
        room: Boolean(mark && chip && line && mark.scrollWidth + gap + chip.scrollWidth <= box(line).width),
      };
    }, WORDS[lang].mark);
  } finally {
    await tab.close();
  }
}

type Case = [Device, number, number];
/** The desktop reader's column in a 1280 window, and a phone's whole width. */
const CASES: Case[] = [
  ["desktop", 1280, 720],
  ["phone", 390, 358],
];

/*
 * The 2.1.27 head for the same letter (no Copy code then), measured with this file in a v2.1.27 tree, Chromium (WebKit
 * drew it at most 0.7px shorter). The shield stood on a line of its own there and the word on the next.
 */
const HEIGHT_2127 = { desktop: { marked: 98.3, plain: 60.8 }, phone: { marked: 98.4, plain: 89.7 } };

describe("a letter's head with a sensitivity mark", () => {
  for (const engine of ["chromium", "webkit"] as const)
    for (const at of CASES)
      for (const lang of ["en", "de"] as const)
        it(`${engine} ${at[0]} ${lang}: the shield, its word, Copy code and the delivered chip on one line`, async () => {
          const marked = await draw(engine, at, lang, true);
          const plain = await draw(engine, at, lang, false);
          const bound = HEIGHT_2127[at[0] as "desktop" | "phone"];
          if (process.env.HEAD_2127)
            console.log(JSON.stringify({ engine, at, lang, marked, plain: plain.height }));
          // The shield stands beside its word, not on a line of its own; Copy code on the same line.
          expect(Math.abs(marked.iconMid - marked.wordMid)).toBeLessThanOrEqual(3);
          expect(Math.abs(marked.buttonMid - marked.wordMid)).toBeLessThanOrEqual(3);
          // The delivered chip shares that line while there is room.
          expect(marked.room).toBe(true);
          expect(Math.abs(marked.chipMid - marked.wordMid)).toBeLessThanOrEqual(4);
          // No taller than 2.1.27 drew the same letter.
          expect(marked.height).toBeLessThanOrEqual(bound.marked + 1);
          expect(plain.height).toBeLessThanOrEqual(bound.plain + 1);
        }, 60_000);
});
