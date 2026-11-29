import { chromium, type Browser } from "@playwright/test";
import { build } from "esbuild";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SaidTrail } from "../../src/text/Said.js";

let browser: Browser;
let css: string;

beforeAll(async () => {
  const result = await build({
    stdin: {
      contents: `
        @import "./packages/ui/src/base/base.css";
        @import "./packages/ui/src/base/Primitives/dot.css";
        @import "./packages/app/src/text/sentence.css";
      `,
      loader: "css",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
  });
  css = result.outputFiles[0]!.text;
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => browser?.close());

it.each([342, 472])("fits a long final mailbox and its dot inside a %i px setup column", async (width) => {
  const last = ["a".repeat(64), "@", ...Array(3).fill(`${"b".repeat(55)}.`), "invalid"].join("");
  const addresses = new Intl.ListFormat("en").format([
    ...Array.from({ length: 7 }, (_, i) => `mailbox${i}@example.invalid`),
    last,
  ]);
  const text = `My mailboxes are ${addresses}.`;
  const trail = { text, wrapLastWord: true };
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><style>${css}</style>
      <main style="width:${width}px;font:16px sans-serif;--dot-size:5px">
        ${renderToStaticMarkup(<SaidTrail {...trail} />)}
      </main>`);
    const metrics = await page.getByRole("main").evaluate((column) => {
      const walker = document.createTreeWalker(column.firstElementChild!, NodeFilter.SHOW_TEXT);
      const painted: DOMRect[] = [];
      let finalGlyph: DOMRect | undefined;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        painted.push(...range.getClientRects());
        range.setStart(node, node.textContent!.length - 1);
        finalGlyph = range.getBoundingClientRect();
      }
      const dot = column.querySelector('[aria-hidden="true"]')!.getBoundingClientRect();
      return {
        withinColumn: [...painted, dot].every(
          (part) => part.right <= column.getBoundingClientRect().right + 0.5,
        ),
        dotFollowsText: dot.width > 0 && dot.left >= finalGlyph!.right - 0.5 && dot.top < finalGlyph!.bottom,
      };
    });
    await expect(page.getByRole("main").textContent()).resolves.toContain(last);
    expect(metrics.withinColumn).toBe(true);
    expect(metrics.dotFollowsText).toBe(true);
  } finally {
    await page.close();
  }
});
