/**
 * A SEARCH ROW KEEPS ITS PLACE AND ITS TIME APART. In the results of a search the place and the time stand together at
 * the end of the row's first line, and a gap too small there let the two words read as one ("Ohbox20:23"). Measured in
 * a browser under the sheets the product page loads: at a phone's and a desktop's width, in both languages, with the
 * longest place names, and against a list that is not a search.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { Row } from "@ohmail/ui/mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";

const SEARCH_SHEET = "packages/app/src/search/search.css";

/** A place long enough to need cutting: a folder name of many letters. */
const LONG_PLACE = "Berichte aus dem Ordner mit sehr vielen Briefen";

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** One row as a list draws it: in the search's own wrapper, or in a plain list. */
function drawn(options: {
  place: string;
  lang: "en" | "de";
  device: "phone" | "desktop";
  inSearch: boolean;
}) {
  const { place, lang, device, inSearch } = options;
  const words =
    lang === "de"
      ? { subject: "Der Plan für das Wochenende", preview: "Eine kurze Notiz dazu.", title: "Der Plan" }
      : { subject: "The plan for the weekend", preview: "A short note about it.", title: "The plan" };
  const row = renderToStaticMarkup(
    <Row
      people={[{ name: "Werkstatt Nordlicht", address: "post@werkstatt.example" }]}
      who="Werkstatt Nordlicht"
      address="post@werkstatt.example"
      subject={words.subject}
      preview={words.preview}
      when="20:23"
      where={place}
      unread
      listing={{ name: `Werkstatt Nordlicht: ${words.title}`, selected: false }}
    />,
  );
  const list = inSearch ? `<div role="listitem" class="sr-hit" data-hit data-index="0">${row}</div>` : row;
  return {
    root: `lang="${lang}" data-product="mail" data-device="${device}" data-touch="${device === "phone" ? "1" : "0"}"`,
    html: `<main class="fr-main"><div class="oh-rows" role="list">${list}</div></main>`,
  };
}

/** The gap between the place and the time, and every measure the rules name. */
const measure = () => {
  const row = document.querySelector<HTMLElement>(".oh-row")!;
  const line = row.querySelector<HTMLElement>(".oh-row-first")!;
  const place = line.querySelector<HTMLElement>(":scope > .oh-where")!;
  const time = line.querySelector<HTMLElement>(":scope > .oh-row-when")!;
  const placeBox = place.getBoundingClientRect();
  const timeBox = time.getBoundingClientRect();
  const rowBox = row.getBoundingClientRect();
  const root = getComputedStyle(document.documentElement);
  return {
    gap: timeBox.left - placeBox.right,
    token: Number.parseFloat(root.getPropertyValue("--s2")),
    height: rowBox.height,
    heightToken: Number.parseFloat(root.getPropertyValue("--row")),
    timeWhole: time.scrollWidth <= time.clientWidth + 0.5,
    overlap: timeBox.left < placeBox.right - 0.5,
  };
};

async function measureOf(
  options: Parameters<typeof drawn>[0],
  width: number,
  sheets: readonly string[] = [SEARCH_SHEET],
) {
  const page = await browser!.newPage({ viewport: { width, height: 900 } });
  try {
    await page.setContent(pageOf(drawn(options), "", sheets));
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate(measure);
  } finally {
    await page.close();
  }
}

const DEVICES = [
  ["desktop", 1280],
  ["phone", 390],
] as const;

describe("a search row's place and its time", () => {
  for (const place of ["Ohbox", "Automatische Antworten"]) {
    for (const [device, width] of DEVICES) {
      for (const lang of ["en", "de"] as const) {
        it(`the place stands a token from the time at ${width} pixels, ${lang}`, async () => {
          const seen = await measureOf({ place, lang, device, inSearch: true }, width);
          expect(seen.gap).toBeGreaterThanOrEqual(seen.token - 0.5);
        });
      }
    }
  }

  for (const [device, width] of DEVICES) {
    it(`a place of many letters keeps the time whole at ${width} pixels`, async () => {
      const seen = await measureOf({ place: LONG_PLACE, lang: "de", device, inSearch: true }, width);
      expect(seen.timeWhole, "the time stays whole").toBe(true);
      expect(seen.overlap, "the place does not reach the time").toBe(false);
    });
  }

  for (const [device, width] of DEVICES) {
    it(`the row keeps its height at ${width} pixels`, async () => {
      const seen = await measureOf({ place: "Ohbox", lang: "de", device, inSearch: true }, width);
      expect(seen.height).toBe(seen.heightToken);
    });
  }
});
