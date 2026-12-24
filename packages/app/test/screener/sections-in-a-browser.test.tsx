/** @vitest-environment jsdom */
/** THE SCREENER'S THREE NAMES ON A PHONE WITH THE LARGEST TEXT: each is read whole, in both looks and languages. */
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Seg } from "@ohmail/ui/base";
import { segCrowded } from "../../../ui/src/base/Primitives/Seg.js";
import { ListHead } from "@ohmail/ui/mail";
import de from "../../messages/screener.de.json" with { type: "json" };
import en from "../../messages/screener.en.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** The room the head's line has in the built app at 390 and 150 percent, in the page's own pixels. */
const ROOM = 224;

it.each([
  ["mono", "en", en, [34, 128, 7]],
  ["mono", "en", en, [1234, 5678, 128]],
  ["paper", "de", de, [1234, 5678, 128]],
] as const)("are whole at 390 and 150 percent, %s, %s, case %#", async (face, _, words, counts) => {
  const t = words.screener;
  const options = [
    { value: "waiting", label: t.segWaiting, count: counts[0] },
    { value: "out", label: t.segScreened, count: counts[1] },
    { value: "spam", label: t.segSpam, count: counts[2] },
  ];
  render(
    <div className="oh-root">
      <ListHead
        title={t.title}
        sections={<Seg label={t.segAria} fit="wide" options={options} value="waiting" />}
      />
    </div>,
  );
  const html = document.body.innerHTML;
  cleanup();
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  try {
    const root = `data-face="${face}" data-scheme="light" data-device="phone" data-touch="1" style="zoom: 1.5"`;
    const room = `.oh-listhead-sections { flex: none !important; width: ${ROOM}px !important; }`;
    await page.setContent(
      pageOf({ html, root }, room).replace(' data-face="paper" data-theme', " data-theme"),
    );
    const track = page.locator(".oh-seg");
    expect(await track.evaluate((el) => el.parentElement!.clientWidth)).toBe(ROOM);
    // Closer step by step, as the row does for itself, until it says that it has room.
    for (const fit of ["tight", "tighter"]) {
      if (await track.evaluate(segCrowded))
        await track.evaluate((el, to) => el.setAttribute("data-fit", to), fit);
    }
    // The words' own box against the room inside the segment: an ellipsis begins with any part of a pixel.
    const over = await page.evaluate(() =>
      [...document.querySelectorAll(".oh-seg button")].map((el) => {
        const words = document.createRange();
        words.selectNodeContents(el);
        const pad = parseFloat(getComputedStyle(el).paddingRight) * 1.5;
        return words.getBoundingClientRect().right <= el.getBoundingClientRect().right - pad + 0.01;
      }),
    );
    expect(over).toEqual([true, true, true]);
  } finally {
    await page.close();
  }
});
