import { chromium, type Page } from "@playwright/test";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

let page: Page;
beforeAll(async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { MessageBody } from "@ohmail/letter-body";
        const root = createRoot(document.querySelector("main"));
        window.readLetter = (html, scheme, text = "") => root.render(<MessageBody key={scheme + html} look="reader" text={text} html={html} scheme={scheme} />);
      `,
    },
    bundle: true,
    write: false,
    outdir: "out",
    jsx: "automatic",
    conditions: ["ohmail-source"],
    loader: { ".woff2": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch();
  page = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <body style="margin:0"><main style="overflow:auto;height:100vh;--sheet-pad:8px"></main>`);
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith(".css"))!.text });
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith(".js"))!.text });
}, 60000);
afterAll(async () => page?.context().browser()?.close());

const lines = "<p>Hinter der Wiese beginnt der Weg zum See.</p>".repeat(60);

async function read(html: string, scheme = "light") {
  const [old] = await page.locator("iframe").elementHandles();
  await page.evaluate(
    ([html, scheme]) =>
      (window as Window & { readLetter(body: string, scheme: string): void }).readLetter(html, scheme),
    [html, scheme] as const,
  );
  await old?.waitForElementState("hidden");
  await page.waitForFunction(() => {
    const f = document.querySelector("iframe");
    return f?.style.height && f.contentDocument?.body?.textContent?.includes("Ufer");
  });
}

/** Where the letter's end is once the reader has scrolled as far as frame and pane go. */
async function position() {
  return page.locator("iframe").evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const root = doc.documentElement;
    const pane = document.querySelector("main")!;
    const vertical = getComputedStyle(root).overflowY;
    if (vertical !== "hidden") root.scrollTop = root.scrollHeight;
    pane.scrollTop = pane.scrollHeight;
    const footer = doc.querySelector("footer")!;
    const range = doc.createRange();
    range.selectNodeContents(footer);
    const end = Math.max(footer.getBoundingClientRect().bottom, range.getBoundingClientRect().bottom);
    const bottom = frame.getBoundingClientRect().top + end;
    const view = pane.getBoundingClientRect();
    return {
      reachable: end <= frame.clientHeight + 1 && bottom > view.top && bottom <= view.bottom + 1,
      still: vertical === "hidden" || root.scrollHeight === root.clientHeight,
      height: frame.clientHeight,
      tail: Math.round(frame.clientHeight - end),
      left: root.scrollLeft,
    };
  });
}

const fixed = (content: string) => `<div style="height:300px">${content}<footer>Ufer</footer></div>`;
const page100 = (content: string, style = "") => `<section style="min-height:100vh;${style}">${content}</section>`;
const closed = `<details><summary>More</summary>${lines}</details>`;

it.each([
  ["a line that hangs out", "", "background:navy", "Ufer"],
  ["generated text", '<style>footer::after{content:"Am See";display:block}</style><p>Ufer</p>', "", ""],
  ["a narrow line", "", "width:1px;white-space:nowrap", "Am Ufer"],
  ["a side border", "<p>Ufer</p>", "height:65px;border-left:25px solid red", ""],
  ["a barcode drawn as a background", "<p>Ufer</p>", "height:65px;background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 7px)", ""],
  ["a coloured band", "<p>Ufer</p>", "height:65px;background:navy", ""],
])("the frame takes in %s below the letter", async (_, before, style, words) => {
  await read(`${before}${lines}<footer style="position:relative;top:120px;${style}">${words}</footer>`);
  expect(await position()).toMatchObject({ reachable: true, still: true });
});

it.each([
  ["", 20],
  ["padding:36px 12px;background:#fafafa", 60],
  ["padding:24px;background:#fff;box-shadow:0 2px 5px #aaa", 50],
  ["padding:90px 12px 150px", 170],
])("the pane scrolls a letter as tall as its window, with no empty end added (%s)", async (style, tail) => {
  await read(page100(`${lines}<footer>Ufer</footer>`, style));
  const result = await position();
  expect(result).toMatchObject({ reachable: true, still: true });
  expect(result.tail).toBeLessThan(tail);
});

it.each([
  ["a box", page100("Spring is here.", "background:#eee")],
  ["a higher box", '<div style="height:150vh;background:#eee">Spring is here.</div>'],
  ["a table cell", '<table width="100%"><tr><td style="height:100vh;background:#eee">Spring is here.</td></tr></table>'],
])("words below %s as tall as the window stand in the letter, not behind a scroll of its own", async (_, box) => {
  await read(`${box}${lines}<footer>Ufer</footer>`);
  const result = await position();
  expect(result).toMatchObject({ reachable: true, still: true });
  expect(result.tail).toBeLessThan(60);
});

const previews = [
  ["transparent, off the page", "left:-9999px;width:1px;opacity:0"],
  ["with nothing but padding characters", "width:1px", "&zwnj;&nbsp;".repeat(55)],
  ["hidden", "visibility:hidden"],
  ["beside the page", "left:9999px"],
];
it.each(previews)("a preview %s adds nothing to a short dark letter", async (_, style, words = "Winter am See ".repeat(20)) => {
  await read(`<div style="position:absolute;top:0;overflow-wrap:anywhere;${style}">${words}</div><footer>Am Ufer</footer>`, "dark");
  const result = await position();
  expect(result.reachable).toBe(true);
  expect(result.height).toBeLessThan(65);
});

it.each([
  ["placed far below", '<div style="overflow:hidden;height:100px">Korb<footer style="position:absolute;top:620px">Am Ufer</footer></div>'],
  ["without a box of its own", 'Korb<div style="position:absolute;top:620px"><footer style="display:contents;opacity:0">Am Ufer</footer></div>'],
])("keeps a last line %s in reach", async (_, html) => {
  await read(html);
  expect((await position()).reachable).toBe(true);
});

it.each([
  ["a barcode drawn as a background", "height:36px;background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 7px)", ""],
  ["a coloured band", "height:36px;background:navy", ""],
  ["a button", "height:36px;background:navy;color:white", "Am Ufer"],
  ["a barcode with its number on it", "height:36px;background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 7px)", "7654"],
  ["a coupon", "height:150px;background:linear-gradient(red,blue)", "Am Ufer"],
  ["a framed card", "height:150px;border:2px solid red;box-sizing:border-box", "Am Ufer"],
])("%s at the end of a table as tall as the window is not cut off", async (_, style, words) => {
  const row = `<tr><td height="36"><footer style="${style}">${words}</footer></td></tr>`;
  await read(`<div style="padding:24px"><table width="100%" style="height:100vh"><tr><td>${lines}<p>Ufer</p></td></tr>${row}</table></div>`);
  expect((await position()).reachable).toBe(true);
  await read(`<div style="height:260px"><div style="height:250px">Ufer</div><footer style="${style}">${words}</footer></div>`);
  expect(await position()).toMatchObject({ reachable: true, still: true });
});

it.each(["dark", "light"])("what opens in a fixed box is in reach, and closing it leaves no empty page (%s)", async (scheme) => {
  await read(page100(fixed(closed), "padding:24px"), scheme);
  const start = await position();
  expect(start.still).toBe(true);
  const summary = page.frameLocator("iframe").locator("summary");
  await summary.click();
  await expect.poll(async () => (await position()).reachable).toBe(true);
  await summary.click();
  await expect.poll(position).toMatchObject({ still: true, height: start.height });
});

it("the last line stays in reach when a picture arrives in a fixed box", async () => {
  await read(page100(fixed('<img src="https://lake.example/view.png" style="display:block;width:100%;height:auto" alt="Am See">'), "padding:24px"));
  expect((await position()).still).toBe(true);
  await page.locator("iframe").evaluate(async (frame: HTMLIFrameElement) => {
    const image = frame.contentDocument!.images[0]!;
    const canvas = Object.assign(document.createElement("canvas"), { width: 160, height: 490 });
    for (const key of ["blocked", "parkflat", "blockflat"]) image.removeAttribute("data-ohmail-" + key);
    image.src = canvas.toDataURL();
    await image.decode();
  });
  await expect.poll(async () => (await position()).reachable).toBe(true);
});

it("keeps the horizontal place when details open in a wide letter", async () => {
  await read(`<section style="white-space:nowrap">${"Footpath ".repeat(40)}</section>${closed}<footer>Ufer</footer>`);
  const before = await page.locator("iframe").evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    doc.documentElement.scrollLeft = 310;
    doc.querySelector("details")!.open = true;
    return doc.documentElement.scrollLeft;
  });
  expect(before).toBe(310);
  await expect.poll(async () => (await position()).height).toBeGreaterThan(800);
  expect((await position()).left).toBe(before);
});

it.each(["sup", "sub", "code"])("words in many %s stay large enough to read: an address cannot hide its end", async (tag) => {
  const nested = `<${tag}>`.repeat(24) + ".elsewhere.example" + `</${tag}>`.repeat(24);
  await page.evaluate(
    (html) => (window as Window & { readLetter(body: string, scheme: string, text: string): void }).readLetter(html, "light", "words"),
    `<div><p>Sign in at <a href="https://bank.example.elsewhere.example/x">bank.example${nested}</a></p></div>`,
  );
  await page.waitForFunction(() => document.querySelector("main .msg-p a")?.textContent?.includes("elsewhere"));
  const [least, around] = await page.evaluate(() => {
    const size = (el: Element): number => parseFloat(getComputedStyle(el).fontSize);
    return [Math.min(...[...document.querySelectorAll("main .msg-p a *")].map(size)), size(document.querySelector("main .msg-p")!)];
  });
  expect(least! / around!).toBeGreaterThan(0.7);
});

it.each([
  ["a box", ""],
  ["a box with its words in the middle", ";display:flex;flex-direction:column;justify-content:center"],
  ["a box with a least height of its own", ";min-height:500px;display:flex;flex-direction:column;justify-content:center"],
])("light words in %s of exactly the window's height stay on its dark ground to the last line", async (_, style) => {
  const words = Array.from({ length: 41 }, (_, n) => `<p style="margin:8px 0">Line ${n}</p>`).join("");
  await read(`<div class="hero" style="height:100vh;background:#123;color:#fff${style}">${words}<footer>Ufer</footer></div>`);
  expect(await position()).toMatchObject({ reachable: true, still: true });
  const [ground, first, last] = await page.locator("iframe").evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const box = (at: string) => doc.querySelector(at)!.getBoundingClientRect();
    return [box(".hero"), box("p"), box("footer")].map((b) => ({ top: b.top, bottom: b.bottom }));
  });
  expect(first!.top).toBeGreaterThanOrEqual(ground!.top - 1);
  expect(last!.bottom).toBeLessThanOrEqual(ground!.bottom + 1);
});

it("a picture as tall as a part of the window keeps that height, however tall its own shape is", async () => {
  const drawing = (width: number, height: number) =>
    "data:image/svg+xml;base64," + btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%"/></svg>`);
  // A letter with a layout of its own, on a window wide enough for it: set anew, its pictures take their own shape anyway.
  await page.setViewportSize({ width: 1000, height: 700 });
  await read(`<style>.strip{width:100%;height:60vh;object-fit:cover}</style><table width="600"><tr><td><p>Am See</p>` +
    `<img src="${drawing(800, 300)}" style="height:10vh"><img class="strip" src="${drawing(400, 1800)}" width="300"><p>Ufer</p></td></tr></table>`);
  await expect.poll(() => page.locator("iframe").evaluate((frame: HTMLIFrameElement) =>
    [...frame.contentDocument!.querySelectorAll("img")].map((img) => img.naturalHeight > 0 && Math.round(img.getBoundingClientRect().height)),
  ), { timeout: 5_000 }).toEqual([60, 360]);
  await page.setViewportSize({ width: 390, height: 700 });
});
