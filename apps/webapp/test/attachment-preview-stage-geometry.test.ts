import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickLook } from "@ohmail/ui/mail";
import { TextProvider } from "@ohmail/app/text";
import { MissingFilesNote } from "../../../packages/app/src/write/files/Files";
import messages from "../messages/en.json";
import german from "../messages/de.json";

/**
 * THE PREVIEW STAGE IN A REAL ENGINE — what jsdom cannot show: where a preview sits in the stage.
 * A page or text taller than the stage starts at its top and scrolls to its end; one that fits stays
 * centred. A picture never scrolls: a larger one is fitted whole into the stage (contain), a smaller one
 * keeps its own size. A flex box that centres content taller than its scroll box pushes the top out
 * above it, where no scroll reaches: a one-page invoice whose text sits 15% down the page then previewed
 * blank. The markup is the stage AttachmentPreview renders (stage > content > the kind's shape), with
 * the real stylesheets, in a 1440x900 window (and a phone's 390x844 for the pictures). Chromium and WebKit (the desktop window is WebKitGTK).
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const pw = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof pw.chromium.launch>>;
const ROOT = process.cwd();
const SHEETS = [
  "packages/tokens/src/tokens.css",
  "packages/ui/src/base.css",
  "apps/webapp/app/components/attachment-preview.css",
].map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");

/** A grey PNG of the given size, made here: no real attachment in the test. */
function png(w: number, h: number): string {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([head, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; // 8-bit grey
  const rows = Buffer.alloc((w + 1) * h, 0x88);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0; // filter byte per row
  const file = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${file.toString("base64")}`;
}

/** The inner shape of each preview kind, as `renderContent` returns it. */
const SHAPES = {
  tallPdf: `<div class="ap-pdf"><canvas class="ap-canvas" width="900" height="1273" style="width:900px;height:1273px"></canvas></div>`,
  smallPdf: `<div class="ap-pdf"><canvas class="ap-canvas" width="300" height="200" style="width:300px;height:200px"></canvas></div>`,
  tallImg: `<img class="ap-img" src="${png(1200, 4000)}" alt="screenshot.png">`,
  wideImg: `<img class="ap-img" src="${png(4000, 600)}" alt="panorama.png">`,
  smallImg: `<img class="ap-img" src="${png(240, 160)}" alt="icon.png">`,
  longText: `<pre class="ap-text">${Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n")}</pre>`,
  card: `<div class="ap-card" role="status"><b>No preview</b><span class="ap-card-detail">Download it instead.</span></div>`,
} as const;
type Shape = keyof typeof SHAPES;

interface Geometry {
  stageTop: number; stageBottom: number; stageLeft: number; stageRight: number;
  clientHeight: number; scrollHeight: number; clientWidth: number; scrollWidth: number;
  topAt0: number; bottomAtEnd: number; height: number; width: number; centreY: number; centreX: number;
  naturalWidth: number; naturalHeight: number;
  footBottom: number; maxScrollTop: number;
}

const ENGINES = [["chromium", pw.chromium], ["webkit", pw.webkit]] as const;
for (const [name, engine] of ENGINES) {
  describe.runIf(existsSync(engine.executablePath()))(`${name}: the preview stage keeps every preview's top in reach`, () => {
    let browser: Browser | null = null;
    beforeAll(async () => { browser = await engine.launch(); }, 120_000);
    afterAll(async () => { await browser?.close(); });

    async function measure(shape: Shape, viewport = { width: 1440, height: 900 }, zoom = 1): Promise<Geometry> {
      const context = await browser!.newContext({ viewport });
      try {
        const page = await context.newPage();
        await page.setContent(
          // Web Text size above 100%: shell/text-size.ts stamps `zoom` and `--ui-zoom` on <html>.
          `<!doctype html><html${zoom === 1 ? "" : ` style="zoom:${zoom};--ui-zoom:${zoom}"`}><meta charset="utf-8"><style>${SHEETS}</style><body style="margin:0">
          <div class="ap-scrim"><div class="ap-panel">
            <header class="ap-head"><div class="ap-id"><span class="ap-name">invoice</span></div></header>
            <div class="ap-stage">
              <button type="button" class="ap-nav ap-prev">&lt;</button>
              <div class="ap-content">${SHAPES[shape]}</div>
              <button type="button" class="ap-nav ap-next">&gt;</button>
            </div>
            <footer class="ap-foot"><span>Esc closes</span></footer>
          </div></div></body>`,
          { waitUntil: "load" },
        );
        return await page.evaluate(async () => {
          await Promise.all(Array.from(document.images, (i) => i.decode().catch(() => undefined)));
          // Past the panel's rise animation, so the boxes stand where they rest.
          for (const a of document.getAnimations()) a.finish();
          const stage = document.querySelector(".ap-stage") as HTMLElement;
          const shown = document.querySelector(".ap-content")!.firstElementChild as HTMLElement;
          stage.scrollTop = 0;
          const s = stage.getBoundingClientRect();
          const at0 = shown.getBoundingClientRect();
          stage.scrollTop = stage.scrollHeight;
          const atEnd = shown.getBoundingClientRect();
          const maxScrollTop = stage.scrollTop;
          return {
            stageTop: s.top, stageBottom: s.bottom, stageLeft: s.left, stageRight: s.right,
            clientHeight: stage.clientHeight, scrollHeight: stage.scrollHeight,
            clientWidth: stage.clientWidth, scrollWidth: stage.scrollWidth,
            topAt0: at0.top, bottomAtEnd: atEnd.bottom, height: at0.height, width: at0.width,
            centreY: at0.top + at0.height / 2, centreX: at0.left + at0.width / 2,
            naturalWidth: (shown as HTMLImageElement).naturalWidth ?? 0,
            naturalHeight: (shown as HTMLImageElement).naturalHeight ?? 0,
            footBottom: document.querySelector(".ap-foot")!.getBoundingClientRect().bottom, maxScrollTop,
          };
        });
      } finally {
        await context.close();
      }
    }

    for (const shape of ["tallPdf", "longText"] as const)
      it(`${shape}: taller than the stage, its top is on screen at scrollTop 0 and its end at the bottom of the scroll`, async () => {
        const g = await measure(shape);
        expect(g.height, "the preview fits the stage: the case is not exercised").toBeGreaterThan(g.clientHeight);
        expect(g.topAt0, `the top sits ${Math.round(g.stageTop - g.topAt0)}px above the stage, out of scroll reach`).toBeGreaterThanOrEqual(g.stageTop - 0.5);
        expect(g.bottomAtEnd, "the end is out of scroll reach").toBeLessThanOrEqual(g.stageBottom + 0.5);
      }, 60_000);

    for (const shape of ["smallPdf", "smallImg", "card"] as const)
      it(`${shape}: smaller than the stage, it stays centred`, async () => {
        const g = await measure(shape);
        expect(g.scrollHeight, "a small preview made the stage scroll").toBe(g.clientHeight);
        expect(Math.abs(g.centreY - (g.stageTop + g.stageBottom) / 2)).toBeLessThanOrEqual(1);
        expect(Math.abs(g.centreX - (g.stageLeft + g.stageRight) / 2)).toBeLessThanOrEqual(1);
        if (shape === "smallImg") expect([g.width, g.height], "a small picture was scaled").toEqual([240, 160]);
      }, 60_000);

    const PICTURE_VIEWPORTS = [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const;
    for (const [where, viewport] of PICTURE_VIEWPORTS)
      for (const shape of ["tallImg", "wideImg"] as const)
        it(`${shape} (${where}): larger than the stage, it is fitted whole, uncropped and centred, and nothing scrolls`, async () => {
          const g = await measure(shape, viewport);
          expect(g.naturalHeight, "the picture did not decode").toBeGreaterThan(0);
          expect(g.scrollHeight, "the stage scrolls vertically").toBe(g.clientHeight);
          expect(g.scrollWidth, "the stage scrolls sideways").toBe(g.clientWidth);
          expect(g.topAt0).toBeGreaterThanOrEqual(g.stageTop - 0.5);
          expect(g.bottomAtEnd).toBeLessThanOrEqual(g.stageBottom + 0.5);
          // Contain: its own proportions, and as large as the stage allows on one side.
          expect(g.width / g.height).toBeCloseTo(g.naturalWidth / g.naturalHeight, 2);
          const fill = Math.max(g.height / (g.stageBottom - g.stageTop), g.width / (g.stageRight - g.stageLeft));
          expect(fill, "the picture is shrunk below the stage").toBeGreaterThan(0.85);
          expect(Math.abs(g.centreY - (g.stageTop + g.stageBottom) / 2)).toBeLessThanOrEqual(1);
          expect(Math.abs(g.centreX - (g.stageLeft + g.stageRight) / 2)).toBeLessThanOrEqual(1);
        }, 60_000);

    for (const [w, h] of [[1440, 900], [1024, 768], [1280, 720]] as const)
      it(`tallImg at Text size 125% in ${w}x${h}: the picture and the footer end inside the window`, async () => {
        const g = await measure("tallImg", { width: w, height: h }, 1.25);
        expect(g.naturalHeight, "the picture did not decode").toBeGreaterThan(0);
        // Rects read in window px under the html zoom (both engines).
        expect(g.topAt0 + g.height, "the picture runs off the bottom of the window").toBeLessThanOrEqual(h + 0.5);
        expect(g.footBottom, "the footer runs off the bottom of the window").toBeLessThanOrEqual(h + 0.5);
        // Not scrollHeight: WebKit rounds it a pixel past clientHeight at a fractional zoom with nothing to scroll.
        expect(g.maxScrollTop, "the stage scrolls vertically").toBe(0);
      }, 60_000);
  });
}


const compactSheets = [
  "packages/tokens/src/design/tokens.css",
  "packages/ui/src/base/base.css",
  "packages/ui/src/base/Primitives/button.css",
  "packages/ui/src/base/Overlays/overlay.css",
  "packages/ui/src/mail/Reading/quick-look.css",
  "packages/ui/src/mail/Editor/send-status.css",
].map((path) => readFileSync(join(ROOT, path), "utf8")).join("\n");
const { chromium } = pw;

describe.runIf(existsSync(chromium.executablePath()))("compact attachment layout in Chromium", () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function show(
    width: number,
    markup: string,
    inspect: (page: import("@playwright/test").Page) => Promise<void>,
    { touch = true, zoom = 1 } = {},
  ) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch: touch,
      reducedMotion: "reduce",
    });
    try {
      await page.setContent(
        `<!doctype html><html data-touch="${touch ? 1 : 0}" data-device="phone" style="zoom:${zoom};--ui-zoom:${zoom}"><style>${compactSheets}</style><body class="oh-root" style="margin: 0">${markup}</body>`,
      );
      await inspect(page);
    } finally {
      await page.close();
    }
  }

  it.each([360, 390])("keeps file arrows clear of text while scrolling at %i px", async (width) => {
    const markup = renderToStaticMarkup(
      createElement(QuickLook, {
        open: true,
        onClose: () => {},
        label: "Attachment preview",
        name: "notes.txt",
        facts: "TXT · 6 KB · 1 / 3",
        kind: "text",
        close: { label: "Close" },
        prev: { label: "Previous attachment" },
        next: { label: "Next attachment" },
        children: createElement(
          "pre",
          { "data-file-text": "" },
          "The preview wraps each line to the available width. ".repeat(400),
        ),
      }),
    );
    await show(width, markup, async (page) => {
      const data = await page.locator(".oh-quicklook-stage").evaluate((stage) => {
        const text = stage.querySelector("pre")!;
        const arrows = [...document.querySelectorAll(".oh-quicklook-nav button")];
        const intersects = (a: DOMRect, b: DOMRect) =>
          a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const overlap = [0, 100, 300].map((scroll) => {
          stage.scrollTop = scroll;
          return arrows.some((arrow) =>
            intersects(arrow.getBoundingClientRect(), text.getBoundingClientRect()),
          );
        });
        return { overlap, scroll: stage.scrollTop, arrows: arrows.length };
      });
      expect(data.arrows).toBe(2);
      expect(data.scroll).toBeGreaterThan(0);
      expect(data.overlap).toEqual([false, false, false]);
    });
  });

  it.each([360, 390])("fits the full PDF page fraction beside its controls at %i px", async (width) => {
    const markup = renderToStaticMarkup(
      createElement(QuickLook, {
        open: true,
        onClose: () => {},
        label: "Attachment preview",
        name: "a lengthy title for the first document.pdf",
        facts: "PDF · 2.4 MB · 1 / 3",
        kind: "pdf",
        close: { label: "Close" },
        download: { label: "Download" },
        pageCount: "3 / 3",
        pages: { up: { label: "Previous page" }, down: { label: "Next page", end: true } },
        children: null,
      }),
    );
    await show(width, markup, async (page) => {
      const count = page.getByText("3 / 3", { exact: true });
      const box = (await count.boundingBox())!;
      const previous = (await page.getByRole("button", { name: "Previous page" }).boundingBox())!;
      const next = (await page.getByRole("button", { name: "Next page" }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(previous.x + previous.width - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(next.x + 0.5);
      expect(await count.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(box.width + 1);
    });
  });

  it.each([
    [360, true, 1.5, messages],
    [390, true, 1.5, messages],
    [360, false, 1, german],
    [390, false, 1.5, german],
  ] as const)("keeps the PDF title, page count and toolbar in view at %i px (touch: %s, zoom: %f)", async (width, touch, zoom, catalogue) => {
    const words = catalogue.attachmentPreview;
    const count = words.page.replace("{page}", "37").replace("{total}", "120");
    const markup = renderToStaticMarkup(createElement(QuickLook, {
      open: true,
      onClose: () => {},
      label: words.ariaLabel,
      name: "Field map.pdf",
      facts: "PDF · 2.4 MB · 1 / 3",
      kind: "pdf",
      close: { label: words.close },
      download: { label: words.download },
      all: { label: catalogue.attachments.downloadAll },
      pageCount: count,
      pages: { up: { label: words.prevPage }, down: { label: words.nextPage } },
      children: null,
    }));
    await show(width, markup, async (page) => {
      const measured = await page.locator(".oh-quicklook").evaluate((panel) => {
        const bounds = panel.getBoundingClientRect();
        const controls = [...panel.querySelectorAll(".oh-quicklook-tools button, .oh-quicklook-page-count")]
          .filter((control) => control.checkVisibility());
        const clipped = controls.filter((control) => {
          const box = control.getBoundingClientRect();
          return box.left < bounds.left - 1 || box.right > Math.min(bounds.right, innerWidth) + 1;
        }).map((control) => control.getAttribute("aria-label") ?? control.textContent);
        return {
          clipped,
          controls: controls.length,
          titleWidth: panel.querySelector(".oh-quicklook-name")!.getBoundingClientRect().width,
        };
      });
      expect(measured.controls).toBe(5);
      expect.soft(measured.clipped).toEqual([]);
      expect(measured.titleWidth).toBeGreaterThan(0);
    }, { touch, zoom });
  });

  it.each([360, 390])(
    "wraps the recovery action below a readable missing-file warning at %i px",
    async (width) => {
      const markup = renderToStaticMarkup(
        createElement(TextProvider, {
          locale: "en",
          messages,
          timeZone: "UTC",
          children: createElement(MissingFilesNote, {
            names: ["field".repeat(45) + ".txt"],
            remove: () => {},
          }),
        }),
      );
      await show(width, markup, async (page) => {
        const warning = page.locator(".oh-sendstatus-words");
        const action = page.getByRole("button", { name: "Remove missing attachments" });
        const textRect = (await warning.boundingBox())!;
        const actionRect = (await action.boundingBox())!;
        expect(textRect.width).toBeGreaterThan(width / 2);
        expect(actionRect.y).toBeGreaterThanOrEqual(textRect.y + textRect.height - 0.5);
        expect(actionRect.x + actionRect.width).toBeLessThanOrEqual(width);
        expect(await warning.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(textRect.width + 1);
        expect(
          await warning.evaluate((node) => {
            const tail = node.lastChild!;
            const start = tail.textContent!.indexOf("sending");
            if (start < 0 || tail.nodeType !== Node.TEXT_NODE) return 0;
            const word = new Range();
            word.setStart(tail, start);
            word.setEnd(tail, start + "sending".length);
            return word.getClientRects().length;
          }),
        ).toBe(1);
      });
    },
  );
});
