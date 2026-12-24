import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clippedShadows } from "./shadow-clearance";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

let browser: Browser;
const WIDTH = 1440;
const ORIGIN = "https://stream-paint.states.invalid";
let html: string;

beforeAll(async () => {
  html = await readerStatesPage("apps/webapp/test/stream-edge-page.tsx");
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await browser?.close(); });

async function greenAcross(page: Page, y: number, x = 0, width = page.viewportSize()!.width): Promise<number> {
  const b64 = (await page.screenshot({ clip: { x, y, width, height: 1 } })).toString("base64");
  return page.evaluate(async ([b64, width]) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const ctx = new OffscreenCanvas(width, 1).getContext("2d")!;
    ctx.drawImage(bmp, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, 1).data;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! < 80 && pixels[i + 1]! > 200 && pixels[i + 2]! < 80) count++;
    }
    return count;
  }, [b64, width] as const);
}

async function streamPaint(face: "paper" | "mono") {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
  try {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?face=${face}`);
    const reading = page.getByRole("region", { name: "News stream", exact: true });
    try {
      await reading.waitFor({ timeout: 6000 });
    } catch {
      throw new Error(`the mounted News stream did not draw: ${errors.join(" | ")}`);
    }
    await page.addStyleTag({
      content: `
        [data-stream-item] { min-height: 620px; background: #0f0 !important; }
        [data-stream-item] .oh-message { background: #0f0 !important; }
      `,
    });
    const list = await page.getByRole("region", { name: "News", exact: true }).boundingBox();
    const scroller = await reading.evaluate((node) => {
      const scroller = node.matches("[data-reading-scroll]") ? node : node.querySelector("[data-reading-scroll]")!;
      scroller.scrollTop = 300;
      return { top: scroller.getBoundingClientRect().top, scrollTop: scroller.scrollTop };
    });
    expect(scroller.scrollTop).toBe(300);
    const above = Math.max(0, Math.floor(list!.y - 8));
    const inside = Math.ceil(scroller.top + 10);
    return { above: await greenAcross(page, above), inside: await greenAcross(page, inside), top: scroller.top };
  } finally {
    await page.close();
  }
}

describe("the mounted stream's paint at the window edge", () => {
  it("Mono clips the scrolled letter under the list's top line", async () => {
    const paint = await streamPaint("mono");
    expect(paint.inside).toBeGreaterThan(400);
    expect(paint.above).toBe(0);
  }, 60_000);

  it("paper lets the scrolled letter reach the window's edge", async () => {
    const paint = await streamPaint("paper");
    expect(paint.inside).toBeGreaterThan(400);
    expect(paint.above, JSON.stringify(paint)).toBeGreaterThan(400);
  }, 60_000);
});

for (const width of [390, WIDTH]) for (const [face, scheme] of [["paper", "light"], ["mono", "dark"]]) {
  const touch = width === 390;
  const relation = touch ? "above" : "under";
  it.each([["reads", "News"], ["receipts", "Receipts"]])(`%s scrolls ${relation} the ${face} action bar at ${width}px`, async (place, name) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?face=${face}&scheme=${scheme}&geometry=${place}`);
      const reading = page.getByRole("region", { name: `${name} stream`, exact: true });
      if (touch) await reading.getByRole("heading", { name: "Short letter", exact: true }).click();
      const bar = (touch ? page : reading).getByRole("toolbar", { name: "Actions", exact: true });
      await bar.waitFor();
      const card = touch ? "[data-conv-id]" : "[data-stream-item]";
      await page.addStyleTag({
        content: `
          ${card} { min-height: 1200px; background: #0f0 !important; }
          ${card} .oh-message { background: #0f0 !important; }
        `,
      });
      const panel = touch ? page.locator(".oh-sheet").filter({ has: bar }) : reading;
      const scroller = panel.locator("[data-reading-scroll]");
      await scroller.evaluate((el) => { el.scrollTop = 200; });
      expect(await scroller.evaluate((el) => el.scrollTop)).toBe(200);
      const port = (await scroller.boundingBox())!;
      const bounds = (await panel.boundingBox())!;
      const pill = (await bar.boundingBox())!;
      const barY = Math.ceil(pill.y);
      const panelBottom = bounds.y + bounds.height;
      const portBottom = port.y + port.height;
      if (touch) {
        expect(portBottom).toBeLessThanOrEqual(pill.y + 0.5);
        expect(await greenAcross(page, Math.floor(portBottom - 12))).toBeGreaterThan(300);
      } else {
        expect(portBottom).toBeCloseTo(panelBottom, 0);
        expect(await greenAcross(page, barY - 12)).toBeGreaterThan(300);
      }
      expect(pill.y + pill.height).toBeLessThan(panelBottom);
      const pillCenter = Math.floor(pill.x + pill.width / 2);
      expect(await greenAcross(page, barY + 2, pillCenter - 8, 16)).toBe(0);
      expect(await greenAcross(page, barY + 18, pillCenter - 8, 16)).toBe(0);
      const belowPill = Math.floor((pill.y + pill.height + panelBottom) / 2);
      const below = await greenAcross(page, belowPill);
      if (touch) expect(below, "the phone action bar reserves its own row").toBe(0);
      else expect(below, "mail paints below the floating pill").toBeGreaterThan(300);

      await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const last = (await scroller.locator(card).last().boundingBox())!;
      expect(last.y + last.height, "the last letter clears the pill").toBeLessThanOrEqual(pill.y);
    } finally {
      await page.close();
    }
  }, 60_000);
}

describe("inline conversation geometry", () => {
  for (const width of [1024, 1440]) for (const scheme of ["light", "dark"]) {
    it(`${width}px in ${scheme} aligns a single letter with its neighbors and keeps the conversation squares inside the stream`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      try {
        await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
        await page.goto(`${ORIGIN}/?face=mono&scheme=${scheme}`);
        const stream = page.getByRole("region", { name: "News stream", exact: true });
        const first = stream.locator('[data-stream-item="news-0"]');
        const neighbor = stream.locator('[data-stream-item="news-1"]');
        const before = await neighbor.boundingBox();
        await first.getByRole("heading").click();
        await stream.getByRole("button", { name: "Reply", exact: true }).click();
        await stream.getByRole("textbox", { name: "Reply body" }).waitFor();
        const paperBefore = await first.getByRole("article").boundingBox();
        await page.evaluate(() => window.dispatchEvent(new Event("example-reply")));
        const squares = first.getByRole("group", { name: /^2 messages/ });
        await squares.waitFor();
        const marks = await squares.locator("[data-square]").all();
        expect(marks).toHaveLength(2);
        const rail = (await squares.boundingBox())!;
        const paper = (await first.getByRole("article").first().boundingBox())!;
        const after = (await neighbor.boundingBox())!;
        const scroll = stream.locator("[data-reading-scroll]");
        const port = (await scroll.boundingBox())!;
        expect(rail.x).toBeGreaterThanOrEqual(port.x - 0.5);
        expect(rail.x + rail.width).toBeLessThanOrEqual(paper.x);
        expect(paper.x + paper.width + 2).toBeLessThanOrEqual(port.x + port.width + 0.5);
        expect(paperBefore!.x, "the single letter starts at the folded card's edge").toBeCloseTo(before!.x, 1);
        expect(paperBefore!.width, "the single letter uses the folded card's width").toBeCloseTo(before!.width, 1);
        expect([after.x, after.width]).toEqual([before!.x, before!.width]);
        expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});

it("keeps a directly opened card expanded when the person addresses an earlier card", async () => {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?face=paper&linked`);
    const stream = page.getByRole("region", { name: "News stream", exact: true });
    const first = stream.locator('[data-stream-item="news-0"]');
    const second = stream.locator('[data-stream-item="news-1"]');
    await second.getByRole("button", { name: "Collapse" }).waitFor();
    await first.getByRole("heading").click();
    await first.getByRole("button", { name: "Collapse" }).waitFor();
    expect(await second.getByRole("button", { name: "Collapse" }).count()).toBe(1);
    expect(await stream.getByRole("toolbar", { name: "Actions" }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 60_000);

it("folds one more recipient when the German disclosure has less room", async () => {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?face=paper&recipients`);
    const card = page.locator('[data-stream-item="news-0"]');
    const second = card.getByRole("button", { name: "Theodor Maximilian Mühlenberg", exact: true });
    await second.waitFor();
    await card.getByRole("button", { name: /und 1 weitere.*Empfänger/i }).waitFor();
    await page.setViewportSize({ width: 1024, height: 900 });
    const disclosure = card.getByRole("button", { name: /und 2 weitere.*Empfänger/i });
    await disclosure.waitFor();
    expect(await second.count()).toBe(0);
    await disclosure.click();
    await second.waitFor();
    expect(await card.getByRole("button", { name: "Cora" }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 60_000);

// The original six-line preview now shows two and a half times as much.
it("shows fitting letters whole and clips long letters at six fading lines in both streams", async () => {
  for (const place of ["News", "Receipts"] as const) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?geometry=${place === "Receipts" ? "receipts" : "reads"}`);
      const stream = page.getByRole("region", { name: `${place} stream`, exact: true });
      const short = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Short letter" }) });
      const long = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Long letter" }) });
      const shortClip = short.locator(".oh-message-clip");
      const longClip = long.locator(".oh-message-clip");
      await shortClip.waitFor();
      await short.locator("[data-fits]").waitFor();
      expect(await short.getByRole("button", { name: "Expand" }).count()).toBe(0);
      expect(await shortClip.evaluate((clip) => getComputedStyle(clip).maskImage)).toBe("none");
      const box = await shortClip.evaluate((clip) => ({
        view: clip.clientHeight,
        content: clip.scrollHeight,
        voidPx: clip.getBoundingClientRect().bottom - clip.querySelector(".oh-message-body")!.getBoundingClientRect().bottom,
      }));
      expect(box.view).toBe(box.content);
      expect(box.voidPx).toBeLessThanOrEqual(24);

      const expand = long.getByRole("button", { name: "Expand" });
      await expand.waitFor();
      const clipped = await longClip.evaluate((clip) => {
        const body = clip.querySelector(".oh-message-body")!;
        const line = Number.parseFloat(getComputedStyle(body).lineHeight);
        const rect = clip.getBoundingClientRect();
        return { lines: rect.height / line, bottom: rect.bottom,
          overflowing: clip.scrollHeight > clip.clientHeight, fade: getComputedStyle(clip).maskImage };
      });
      expect(clipped.overflowing).toBe(true);
      expect((await expand.boundingBox())!.y).toBeGreaterThanOrEqual(clipped.bottom - 0.5);
      expect(clipped.lines).toBeCloseTo(15, 1);
      expect(clipped.fade).toContain("linear-gradient");
    } finally {
      await page.close();
    }
  }
}, 60_000);

for (const width of [390, 358, 386, 620]) {
  it(`keeps the mounted receipt name, amount and timestamp whole at ${width}px`, async () => {
    const touch = width === 390;
    const viewportWidth = touch ? width : WIDTH;
    const page = await browser.newPage({
      viewport: { width: viewportWidth, height: 900 },
      isMobile: touch,
      hasTouch: touch,
      reducedMotion: "reduce",
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?geometry=receipts`);
      const stream = page.getByRole("region", { name: "Receipts stream", exact: true });
      const card = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Short letter" }) });
      await card.waitFor();
      if (!touch) {
        await page.addStyleTag({ content: `[data-receipts] [data-stream-window-item] { inline-size: ${width}px }` });
        expect((await card.boundingBox())!.width).toBeCloseTo(width, 0);
      }
      const sender = touch
        ? card.locator(".oh-messagehead-sender")
        : card.getByRole("button", { name: /^Open-Air Kino Seeblick / });
      await sender.waitFor();
      await page.evaluate(async () => { await document.fonts.ready; });
      const pieces = [
        card.getByText("Open-Air Kino Seeblick", { exact: true }),
        card.getByText("CHF 36.00", { exact: true }),
        card.locator("time"),
      ];
      const bounds = (await card.boundingBox())!;
      for (const piece of pieces) {
        const geometry = await piece.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const outer = el.getBoundingClientRect();
          const inner = range.getBoundingClientRect();
          const tops = [...range.getClientRects()].map((rect) => rect.top);
          return {
            oneLine: Math.max(...tops) - Math.min(...tops) < 0.5,
            fits: inner.width <= outer.width + 0.5,
            natural: inner.width,
            room: outer.width,
            shrink: getComputedStyle(el).flexShrink,
            header: getComputedStyle(el.closest("article")!.querySelector("header")!).gridTemplateColumns,
            left: inner.left,
            right: inner.right,
          };
        });
        const label = await piece.textContent();
        expect(geometry.oneLine, label ?? "").toBe(true);
        expect(geometry.fits, `${label} ${JSON.stringify(geometry)}`).toBe(true);
        expect(geometry.left).toBeGreaterThanOrEqual(bounds.x - 0.5);
        expect(geometry.right).toBeLessThanOrEqual(bounds.x + bounds.width + 0.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewportWidth);
      const subject = card.getByRole("heading", { name: "Short letter" });
      const amount = card.getByText("CHF 36.00", { exact: true });
      const subjectBox = (await subject.boundingBox())!;
      const amountBox = (await amount.boundingBox())!;
      expect(Math.abs(subjectBox.y - amountBox.y)).toBeLessThanOrEqual(1);
      expect(subjectBox.x + subjectBox.width).toBeLessThanOrEqual(amountBox.x);

      if (touch) {
        // A folded phone card opens the letter from the sender line.
        expect(await sender.getByRole("button", { name: /^Open-Air Kino Seeblick / }).count()).toBe(0);
        // Force less than fourteen characters of actual address room in the mounted sender.
        await page.addStyleTag({ content: "[data-receipts] .oh-messagehead-address { inline-size: 60px !important }" });
        // The header's ResizeObserver remeasures the address after the width override.
        const address = sender.locator(".oh-messagehead-address > .oh-address");
        await expect.poll(async () => (await address.boundingBox())?.width).toBeLessThanOrEqual(1);
        expect((await address.boundingBox())?.height).toBeLessThanOrEqual(1);
        expect(await sender.count()).toBe(1);
      } else {
        await subject.click();
        await card.getByRole("button", { name: "Collapse" }).waitFor();
        expect((await amount.boundingBox())!.y).toBeGreaterThanOrEqual(
          (await subject.boundingBox())!.y + (await subject.boundingBox())!.height,
        );
      }
    } finally {
      await page.close();
    }
  }, 60_000);
}

it("keeps a narrow News list free of filing copy and controls", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?filing`);
    const list = page.getByRole("region", { name: "News", exact: true });
    const approve = list.getByRole("button", { name: "Approve", exact: true });
    const correct = list.getByRole("button", { name: "Correct", exact: true });
    await list.waitFor({ timeout: 4000 });
    await list.evaluate((element) => { element.style.inlineSize = "300px"; });
    expect((await list.boundingBox())!.width).toBeCloseTo(300, 0);
    await list.locator(".oh-row[data-listing]").first().waitFor();
    expect(await list.getByText(/newsletter fingerprint/).count()).toBe(0);
    expect(await approve.count()).toBe(0);
    expect(await correct.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

it("puts the delivered-to badge on a wide receipt and moves it to the opened narrow head", async () => {
  for (const width of [620, 386]) {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?geometry=receipts&delivery`);
      await page.addStyleTag({ content: `[data-receipts] [data-stream-window-item] { inline-size: ${width}px }` });
      const stream = page.getByRole("region", { name: "Receipts stream", exact: true });
      const subject = page.getByRole("heading", { name: "Short letter" });
      const card = stream.getByRole("article").filter({ has: subject });
      const delivery = card.getByTitle("Delivered to Work");
      await subject.waitFor();
      expect((await card.boundingBox())!.width).toBeCloseTo(width, 0);
      if (width === 386) {
        await delivery.waitFor({ state: "attached", timeout: 4000 });
        expect(await delivery.isVisible()).toBe(false);
        await subject.click();
        await card.getByRole("button", { name: "Collapse" }).waitFor();
      }
      await delivery.waitFor({ timeout: 4000 });
      expect((await delivery.boundingBox())!.y).toBeLessThan((await subject.boundingBox())!.y);
    } finally {
      await page.close();
    }
  }
}, 60_000);

it("a waiting letter reserves room for its own body below the clip ceiling", async () => {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    // A folded receipt draws its snippet until it is opened: nothing is fetched for it,
    // so the waiting body lives in the News stream, and the reserve stands there.
    await page.goto(`${ORIGIN}/?geometry=reads&waiting`);
    const stream = page.getByRole("region", { name: "News stream", exact: true });
    const card = (name: string) => stream.getByRole("article").filter({ has: page.getByRole("heading", { name }) });
    const clip = (name: string) => card(name).locator(".oh-message-clip");
    await clip("Short letter").waitFor();
    const waiting = (await clip("Short letter").boundingBox())!.height;
    const ceiling = (await clip("Long letter").boundingBox())!.height;
    expect(waiting).toBeGreaterThanOrEqual(119.5);
    expect(waiting).toBeLessThan(ceiling);
    await card("Short letter").getByRole("button", { name: "Expand" }).waitFor({ timeout: 4000 });
  } finally {
    await page.close();
  }
}, 60_000);

async function newsLayoutPage(reducedMotion: "reduce" | "no-preference" = "no-preference") {
  const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, reducedMotion });
  page.setDefaultTimeout(5000);
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/?layout&scheme=light`);
  const stream = page.getByRole("region", { name: "News stream", exact: true });
  const scroll = stream.locator("[data-reading-scroll]");
  const card = (index: number) => stream.locator(`[data-stream-item="news-${index}"]`);
  const open = (index: number) => page.locator(`.oh-row[data-id="news-${index}"]`).click();
  await card(0).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { page, scroll, card, open };
}

it("opens a threaded letter beside its squares, as the reader does, and keeps the single letters' edges", async () => {
  const { page, scroll, card } = await newsLayoutPage();
  try {
    const gutter = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sq-gutter")),
    );
    const portBefore = (await scroll.boundingBox())!;
    await card(1).getByRole("heading").click();
    await card(1).locator(".rd-stream-letters").waitFor({ timeout: 5000 });
    const single = (await card(1).getByRole("article").boundingBox())!;
    await card(2).getByRole("heading").click();
    const squares = card(2).getByRole("group", { name: /^2 messages/ });
    await squares.waitFor();
    const port = (await scroll.boundingBox())!;
    const paper = (await card(2).getByRole("article").first().boundingBox())!;
    const rail = (await squares.boundingBox())!;
    expect.soft(port.x).toBeCloseTo(portBefore.x, 1);
    expect.soft(port.width).toBeCloseTo(portBefore.width, 1);
    expect.soft(rail.x).toBeGreaterThanOrEqual(port.x);
    expect.soft(rail.x, "the squares start at a single letter's edge").toBeCloseTo(single.x, 1);
    expect.soft(rail.x + rail.width).toBeLessThanOrEqual(paper.x);
    expect.soft(paper.x - single.x, "the letter stands one squares' gutter in").toBeCloseTo(gutter, 1);
    expect
      .soft(paper.x + paper.width, "the letter keeps a single letter's right edge")
      .toBeCloseTo(single.x + single.width, 1);
    expect(rail.y).toBeGreaterThanOrEqual(Math.max(port.y, paper.y) - 1);
    expect(rail.y).toBeLessThanOrEqual(Math.max(port.y, paper.y) + 18);

    const neighbour = card(3).getByRole("article");
    await card(3).evaluate((node) => {
      const scroller = node.closest<HTMLElement>("[data-reading-scroll]")!;
      const offset = node.getBoundingClientRect().top - scroller.getBoundingClientRect().bottom;
      scroller.scrollTo({ top: scroller.scrollTop + offset + 72, behavior: "instant" });
    });
    const entering = (await neighbour.boundingBox())!;
    expect(entering.y).toBeGreaterThan(port.y + port.height - 90);
    expect(entering.y).toBeLessThan(port.y + port.height - 50);
    expect([entering.x, entering.width]).toEqual([single.x, single.width]);
  } finally {
    await page.close();
  }
}, 60_000);

it("glides one active tab between cards and disables its motion on request", async () => {
  const { page, scroll, card, open } = await newsLayoutPage();
  try {
    const tab = scroll.locator("[data-stream-marker]");
    await open(1);
    await card(1).and(scroll.locator("[data-open]")).waitFor({ timeout: 5000 });
    await scroll.focus();
    const distance = async (index: number) => {
      const marker = await tab.boundingBox();
      const next = await card(index).boundingBox();
      const inset = await tab.evaluate((node) => parseFloat(getComputedStyle(node).insetBlockStart));
      return Math.abs((marker?.y ?? -1000) - (next?.y ?? 0) - inset);
    };
    await expect.poll(() => distance(1), { timeout: 5000 }).toBeLessThanOrEqual(2);
    const moved = await tab.evaluateHandle((node) => {
      const properties: string[] = [];
      node.addEventListener("transitionrun", (event) => {
        if (event.target === node && event instanceof TransitionEvent) properties.push(event.propertyName);
      });
      return properties;
    });
    await page.keyboard.press("j");
    await expect.poll(() => moved.jsonValue(), { timeout: 5000 }).toContain("transform");
    await expect.poll(() => distance(2), { timeout: 5000 }).toBeLessThanOrEqual(2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await moved.evaluate((properties) => {
      properties.length = 0;
    });
    await page.keyboard.press("k");
    await expect.poll(() => distance(1), { timeout: 5000 }).toBeLessThanOrEqual(2);
    expect(await tab.evaluate((node) => getComputedStyle(node).transitionDuration)).toBe("0s");
    expect(await moved.jsonValue()).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

it("centres a listed letter and keyboard steps, clamping only at the stream ends", async () => {
  const { page, scroll, card, open } = await newsLayoutPage();
  try {
    const distance = (index: number) => card(index).evaluate((node) => {
      const port = node.closest("[data-reading-scroll]")!;
      const a = node.getBoundingClientRect();
      const b = port.getBoundingClientRect();
      return Math.abs((a.top + a.bottom - b.top - b.bottom) / 2);
    });
    await open(4);
    const centred = (index: number) => expect.poll(() => distance(index), { timeout: 5000 }).toBeLessThanOrEqual(3);
    await centred(4);
    await scroll.focus();
    await page.keyboard.press("j");
    await centred(5);
    await page.keyboard.press("ArrowDown");
    await centred(6);
    await page.keyboard.press("ArrowUp");
    await centred(5);

    await scroll.hover();
    const beforeWheel = await scroll.evaluate((node) => node.scrollTop);
    await page.mouse.wheel(0, 1100);
    await expect.poll(
      () => scroll.evaluate((node, previous) => node.scrollTop - previous, beforeWheel),
      { timeout: 5000 },
    ).toBeGreaterThan(700);
    await expect.poll(
      () => scroll.locator("[data-stream-item][data-marked]").getAttribute("data-stream-item"),
    ).not.toBe("news-5");
    await open(5);
    await centred(5);

    const endApproach = await scroll.evaluateHandle((node) => {
      const remaining: number[] = [];
      node.addEventListener("scroll", () => {
        const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
        if (distance > 4 && distance < node.clientHeight / 2) remaining.push(distance);
      });
      return remaining;
    });
    await open(19);
    await expect.poll(
      () => scroll.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
      { timeout: 5000 },
    ).toBeLessThanOrEqual(2);
    expect(new Set(await endApproach.jsonValue()).size).toBeGreaterThan(2);
    await page.locator(".fr-list .pl-scroll").evaluate((list) => { list.scrollTop = 0; });
    await open(0);
    await expect.poll(() => scroll.evaluate((node) => node.scrollTop), { timeout: 5000 }).toBeLessThanOrEqual(2);
  } finally {
    await page.close();
  }
}, 60_000);

it("leaves shadow room around the stream and softens the scroll edges", async () => {
  const { page, scroll } = await newsLayoutPage("reduce");
  try {
    const edge = await scroll.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        inlineStart: parseFloat(style.paddingInlineStart),
        inlineEnd: parseFloat(style.paddingInlineEnd),
        blockStart: parseFloat(style.paddingBlockStart),
        blockEnd: parseFloat(style.paddingBlockEnd),
        shadowRoom: parseFloat(style.getPropertyValue("--s5")),
        // The cards stand at the reader's edges; beside them is the reach of the lifted card's shadow.
        liftRoom: parseFloat(style.getPropertyValue("--s4")),
        overflow: style.overflowY,
        mask: style.maskImage,
      };
    });
    expect.soft(edge.inlineStart).toBeGreaterThanOrEqual(edge.liftRoom);
    expect.soft(edge.inlineEnd).toBeGreaterThanOrEqual(edge.liftRoom);
    expect.soft(edge.blockStart).toBeGreaterThanOrEqual(edge.shadowRoom);
    expect.soft(edge.blockEnd).toBeGreaterThanOrEqual(edge.shadowRoom);
    expect.soft(edge.overflow).toBe("auto");
    expect.soft(edge.mask).toContain("linear-gradient");
    expect(edge.mask).not.toContain("radial-gradient");
  } finally {
    await page.close();
  }
}, 60_000);

it("brings the latest reply into view when following a link to a long News thread", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?layout&long-thread&scheme=light`);
    const stream = page.getByRole("region", { name: "News stream", exact: true });
    const reply = stream.locator('[data-conv-id="thread-reply"]');
    await reply.waitFor({ timeout: 5000 });
    await expect.poll(() => reply.evaluate((node) => {
      const port = node.closest("[data-reading-scroll]")!.getBoundingClientRect();
      return node.getBoundingClientRect().top - port.top;
    }), { timeout: 3000 }).toBeCloseTo(14, 0);
  } finally {
    await page.close();
  }
}, 20_000);

it("keeps the narrow Mono stream in place when a thread opens", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 960 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?layout&scheme=light&face=mono`);
    const stream = page.getByRole("region", { name: "News stream", exact: true });
    const card = (index: number) => stream.locator(`[data-stream-item="news-${index}"]`);
    const edges = (index: number) => card(index).evaluate((node) => {
      const port = node.closest("[data-reading-scroll]")!.getBoundingClientRect();
      const paper = node.querySelector("article")!.getBoundingClientRect();
      return { scrollX: port.x, scrollWidth: port.width, paperX: paper.x, paperWidth: paper.width };
    });
    await card(1).getByRole("heading").click();
    await card(1).locator(".rd-stream-letters").waitFor({ timeout: 5000 });
    const single = await edges(1);
    await card(2).getByRole("heading").click();
    await card(2).getByRole("group", { name: /^2 messages/ }).waitFor({ timeout: 5000 });
    expect(await edges(2)).toEqual(single);
  } finally {
    await page.close();
  }
}, 20_000);

let keyboardPage: Promise<string> | undefined;
async function stream(place: string, width: number, height: number, scheme = "light") {
  const html = await (keyboardPage ??= readerStatesPage("apps/webapp/test/stream-keyboard-page.tsx"));
  const page = await browser.newPage({
    viewport: { width, height }, reducedMotion: "reduce", hasTouch: width === 390,
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/?older&tall&place=${place}${width === 390 ? "&first-long" : ""}`);
  const card = (id: string) => page.locator(`[data-stream-item="${id}"]`);
  const row = (id: string) => page.locator(`.oh-row[data-id="${id}"]`);
  await card("long").waitFor();
  if (width !== 1522) {
    await page.locator("#root").evaluate((root) => {
      root.style.height = "100%";
      root.id = "app";
    });
  }
  await page.evaluate(async (scheme) => {
    document.documentElement.dataset.scheme = scheme;
    await document.fonts.ready;
  }, scheme);
  return { page, card, row, port: page.locator("[data-reading-scroll]").last() };
}

it.each(["news", "receipts"])("keeps long %s headers near a third on list and keyboard moves", async (place) => {
  const { page, port, card, row } = await stream(place, 1522, 1079);
  try {
    const landed = async (id: string) => {
      await page.locator(`[data-stream-item="${id}"][data-marked]`).waitFor();
      await expect.poll(() => card(id).evaluate((node) => {
        const port = node.closest("[data-reading-scroll]")!;
        const top = node.getBoundingClientRect().top - port.getBoundingClientRect().top;
        return Math.abs(top - port.clientHeight / 3);
      })).toBeLessThan(4);
    };
    await row("older-2").click();
    await landed("older-2");
    await port.focus();
    for (const [key, id] of [["j", "older-3"], ["ArrowDown", "older-4"], ["k", "older-3"], ["ArrowUp", "older-2"]] as const) {
      await page.keyboard.press(key);
      await landed(id);
    }
    await row("older-4").locator(".oh-row-open").press("Enter");
    await card("older-4").locator(".oh-message-clip:not([data-shut])").waitFor();
    expect((await card("older-4").boundingBox())!.height).toBeGreaterThan(1079);
    await landed("older-4");
    await row("short").click();
    await expect.poll(() => port.evaluate((el) => el.scrollTop)).toBeLessThan(2);
  } finally {
    await page.close();
  }
}, 30_000);

it.each(["news", "receipts"])("keeps at least six lines of %s phone preview and shows the next heading", async (place) => {
  const { page, card, port } = await stream(place, 390, 844);
  try {
    expect(await port.evaluate((el) => el.scrollTop)).toBe(0);
    const preview = await card("long").locator(".oh-message-clip").evaluate((clip) => {
      const line = parseFloat(getComputedStyle(clip.querySelector(".oh-message-body")!).lineHeight);
      return { height: clip.getBoundingClientRect().height, sixLines: Math.floor(6 * line) };
    });
    expect(preview.height).toBeGreaterThanOrEqual(preview.sixLines);
    const heading = await card("older-0").locator(".oh-message-subject").boundingBox();
    const screen = await port.boundingBox();
    expect(heading!.y).toBeGreaterThan(screen!.y);
    expect(heading!.y + heading!.height).toBeLessThanOrEqual(screen!.y + screen!.height);
  } finally {
    await page.close();
  }
});

it.each([[1440, 900], [1024, 768]])("keeps folded letters above the action bar at %i by %i", async (width, height) => {
  for (const place of ["news", "receipts"]) {
    const { page, card, row, port } = await stream(place, width, height);
    try {
      const bar = page.getByRole("toolbar", { name: "Actions", exact: true });
      const aboveBar = async (id: string) => {
        await page.locator(`[data-stream-item="${id}"][data-marked]`).waitFor();
        await bar.waitFor();
        const letter = card(id);
        await letter.getByRole("button", { name: "Expand" }).waitFor();
        await expect.poll(async () => {
          const paper = await letter.boundingBox();
          return paper!.y + paper!.height - (await bar.boundingBox())!.y;
        }).toBeLessThanOrEqual(0);
        expect((await letter.boundingBox())!.y).toBeGreaterThan((await port.boundingBox())!.y + 12);
      };
      await row("older-2").click();
      await aboveBar("older-2");
      await port.focus();
      await page.keyboard.press("j");
      await aboveBar("older-3");
      await page.keyboard.press("k");
      await aboveBar("older-2");
      await row("older-4").locator(".oh-row-open").press("Enter");
      await card("older-4").locator(".oh-message-clip:not([data-shut])").waitFor();
      await expect.poll(async () => {
        const screen = (await port.boundingBox())!;
        return Math.abs((await card("older-4").boundingBox())!.y - screen.y - screen.height / 3);
      }).toBeLessThan(4);
    } finally {
      await page.close();
    }
  }
}, 30_000);

it.each([[1522, 1079], [1440, 900], [1024, 768]])(
  "keeps both edges of focused and resting stream shadows clear at %i by %i",
  async (width, height) => {
    for (const place of ["news", "receipts"]) {
      for (const scheme of ["light", "dark"]) {
        const { page, row, card } = await stream(place, width, height, scheme);
        try {
          await row("short").click();
          await page.locator('[data-stream-item="short"][data-marked]').waitFor();
          await page.waitForTimeout(400);
          const first = await page.evaluate(clippedShadows, '[data-stream-item="short"], [data-stream-item="short"] > .oh-message');
          expect.soft(first, place + " first " + scheme).toEqual([]);
          await row("long").click();
          await page.locator('[data-stream-item="long"][data-marked]').waitFor();
          await page.waitForTimeout(400);
          const raised = await card("long").evaluate((el) =>
            [el, el.querySelector(".oh-message")!].some((node) =>
              getComputedStyle(node).boxShadow.split(", ").some((part) => /\d+px -\d+px/.test(part)),
            ),
          );
          expect(raised).toBe(true);
          expect(await card("short").getAttribute("data-marked")).toBeNull();
          const failures = await page.evaluate(clippedShadows, "[data-stream-item], [data-stream-item] > .oh-message");
          expect.soft(failures, place + " " + scheme).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }
  }, 45_000,
);
