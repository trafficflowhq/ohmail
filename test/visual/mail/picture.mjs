import { decode } from "../../compare/png.mjs";

export function* cases() {
  for (const width of [1024, 1280, 1440, 900, 390])
    for (const lang of ["en", "de"])
      for (const scheme of ["light", "dark"])
        yield {
          width,
          lang,
          scheme,
          device: width === 390 ? "phone" : "desktop",
          id: [width, lang, scheme].join("-"),
        };
}

const columns = 12,
  rows = 6;

// A pale or invisible sender can barely affect the average across a whole row.
// Measure the luma range over the text, clear of the avatar and the time.
export function textContrast({ pixels }) {
  const text = pixels.filter((_, i) => i % 3 === 0 && (i / 3) % columns >= 2 && (i / 3) % columns <= 8);
  return Math.max(...text) - Math.min(...text);
}

// Average small areas before comparing. Subpixel glyph edges move between
// Chromium builds. Keep luminance and both colour differences, but no text.
export async function picture(node) {
  const { width, height, data } = decode(await node.screenshot({ animations: "disabled" }));
  const pixels = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++) {
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let y = Math.floor((j * height) / rows); y < Math.floor(((j + 1) * height) / rows); y++)
        for (let x = Math.floor((i * width) / columns); x < Math.floor(((i + 1) * width) / columns); x++) {
          const k = 4 * (y * width + x);
          r += data[k];
          g += data[k + 1];
          b += data[k + 2];
          n++;
        }
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      pixels.push(Math.round(l / n), Math.round((r - l) / n), Math.round((b - l) / n));
    }
  return { width, height, pixels };
}

export async function fixedPage(browser) {
  const page = await browser.newPage({ reducedMotion: "reduce", timezoneId: "UTC", deviceScaleFactor: 1 });
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 11, 17, 12)));
  return page;
}

export const still =
  "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important }";

export async function ready(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    if ([...document.fonts].some((face) => face.status === "error")) throw Error("Font failed to load");
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}
