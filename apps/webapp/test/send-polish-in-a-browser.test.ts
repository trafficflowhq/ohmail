/**
 * THE SENDING EXPERIENCE'S FINISH, IN A REAL BROWSER: the send frames' harness (`send-frames/harness.tsx`, the real
 * shell over a memory mirror with the app's stylesheets) bundled and run in Chromium.
 *
 * - News at a desk's width: the message the panel acts on wears the marker on its sheet's edge, level with the
 *   sender, and the marker glides between sheets. The
 *   raised sheet's shadow is whole at the column's sides and top, folded or open.
 * - A docked reply: the conversation runs on under the reply's top edge, with no gap between them.
 * - A phone: the subject stands in the bar beside the way back, at 390 and 360 px, in English and German.
 * - A phone's docked reply: More stands beside Send, and Send later and Discard behind it.
 */
import { clippedShadows } from "./shadow-clearance";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import readerEn from "../../../packages/app/messages/reader.en.json" with { type: "json" };
import readerDe from "../../../packages/app/messages/reader.de.json" with { type: "json" };
import writeEn from "../../../packages/app/messages/write.en.json" with { type: "json" };
import writeDe from "../../../packages/app/messages/write.de.json" with { type: "json" };
import frameEn from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import frameDe from "../../../packages/app/messages/frame.de.json" with { type: "json" };

const ROOT = process.cwd();
const require_ = createRequire(resolve(ROOT, "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const SUBJECT = /Glaze delivery for the December evening/;
const WORDS = {
  en: { reader: readerEn.reader, write: writeEn.write, more: frameEn.frame.dock.more },
  de: { reader: readerDe.reader, write: writeDe.write, more: frameDe.frame.dock.more },
};

let browser: Browser | null = null;
let server: Server | null = null;
let base = "";
let out = "";

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "ohmail-send-polish-"));
  execFileSync(process.execPath, [join(ROOT, "apps/webapp/test/send-frames/build-harness.mjs"), "--out", out], {
    cwd: ROOT,
    stdio: "ignore",
  });
  server = createServer((req, res) => {
    const path = resolve(out, `.${new URL(req.url ?? "/", "http://x").pathname.replace(/\/$/, "/index.html")}`);
    if (!path.startsWith(out) || !existsSync(path)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
    res.end(readFileSync(path));
  });
  await new Promise<void>((ready) => server!.listen(0, "127.0.0.1", ready));
  const at = server.address();
  base = `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}/`;
  browser = await chromium.launch();
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  if (out) rmSync(out, { recursive: true, force: true });
});

async function open(width: number, height: number, lang: "en" | "de" = "en", scheme: "light" | "dark" = "light", touch = width < 600, query = "", engine = browser!): Promise<Page> {
  const context = await engine.newContext({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    colorScheme: scheme,
    locale: lang === "de" ? "de-CH" : "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  await page.goto(`${base}?lang=${lang}&scheme=${scheme}${query}#/ohbox`);
  await page.waitForFunction(() => (window as unknown as { __sf?: { ready?: boolean } }).__sf?.ready === true);
  await page.waitForTimeout(600);
  return page;
}

/** The stream as it stands: its column's measures and each card's heading and top, below the column's top. */
/** The design's marker line, in px below the column's top, for a column scrolled to `top`. */
function markerLine(top: number, height: number, scrollHeight: number): number {
  const left = Math.max(0, scrollHeight - height) - top;
  const down = Math.min(1, top / (height / 3));
  const end = left < height ? 1 - left / height : 0;
  return height * (0.12 + 0.21 * down + 0.57 * end);
}

async function streamNow(page: Page) {
  return page.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[role="region"][aria-label="News stream"]')!;
    const scroller = region.querySelector<HTMLElement>("[data-reading-scroll]")!;
    const top = scroller.getBoundingClientRect().top;
    const cards = [...scroller.querySelectorAll<HTMLElement>("[data-stream-item]")].map((card) => ({
      heading: card.querySelector("h2")?.textContent ?? "",
      top: card.getBoundingClientRect().top - top,
      marked: card.hasAttribute("data-marked"),
    }));
    const highlighted = document.querySelector('[role=list] .oh-row-open[aria-current="true"]');
    return {
      scrollTop: scroller.scrollTop,
      height: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      cards,
      highlighted: highlighted?.getAttribute("aria-label") ?? highlighted?.textContent ?? "",
    };
  });
}

describe("News at a desk's width: the panel's message, its marker and its shadow", () => {
  it("the marker follows the design's line and glides between senders; the list keeps its own line", async () => {
    const page = await open(1440, 900);
    try {
      await page.evaluate(() => (window as unknown as { __sf: { go: (h: string) => void } }).__sf.go("#/reads"));
      await page.waitForTimeout(900);
      const port = page.locator("[data-reading-scroll]").first();
      await port.hover();
      const before = await streamNow(page);
      expect(before.cards.length).toBeGreaterThanOrEqual(4);
      /* The third card a quarter of the way down: past the design's line once scrolled, far below the stream's 90 px. */
      const third = before.cards[2]!;
      await page.mouse.wheel(0, Math.round(third.top - before.height / 4));
      await page.waitForTimeout(900);
      const now = await streamNow(page);
      const line = markerLine(now.scrollTop, now.height, now.scrollHeight);
      const atLine = [...now.cards].reverse().find((c) => c.top <= line) ?? now.cards[0]!;
      const atStream = [...now.cards].reverse().find((c) => c.top <= 90) ?? now.cards[0]!;
      expect(atLine.heading, "control: the two lines fall on different messages").not.toBe(atStream.heading);
      expect(now.cards.filter((c) => c.marked).map((c) => c.heading)).toEqual([atLine.heading]);
      /* The list's highlight, the keys and the read rule keep the stream's own line. */
      expect(now.highlighted).toContain(atStream.heading);
      const marker = await page.evaluate(() => {
        const card = document.querySelector<HTMLElement>("[data-marked]")!;
        const scroller = card.closest("[data-reading-scroll]")!;
        const marks = scroller.querySelectorAll<HTMLElement>("[data-stream-marker]");
        const tab = marks[0]!;
        const style = getComputedStyle(tab);
        const fromEdge = tab.getBoundingClientRect().left - card.getBoundingClientRect().left;
        const fromTop = tab.getBoundingClientRect().top - card.getBoundingClientRect().top;
        return {
          count: marks.length,
          position: style.position,
          fromEdge,
          fromTop,
          opacity: style.opacity,
          transition: style.transitionProperty,
        };
      });
      expect(marker.count).toBe(1);
      expect(marker.position).toBe("absolute");
      expect(marker.fromEdge).toBeGreaterThanOrEqual(0);
      expect(marker.fromEdge).toBeLessThanOrEqual(2);
      expect(marker.fromTop).toBeCloseTo(24, 0);
      expect(marker.opacity).toBe("1");
      expect(marker.transition).toMatch(/transform/);
    } finally {
      await page.context().close();
    }
  }, 90_000);

  for (const scheme of ["light", "dark"] as const) {
    it(`keeps the raised sheet's shadow whole at the column's sides and top (${scheme})`, async () => {
      const page = await open(1440, 900, "en", scheme);
      try {
        for (const place of ["#/reads", "#/receipts"]) {
          await page.evaluate((h) => (window as unknown as { __sf: { go: (h: string) => void } }).__sf.go(h), place);
          await page.waitForTimeout(900);
          const room = await page.evaluate(() => {
            const card = document.querySelector<HTMLElement>("[data-marked]")!;
            const sheet = card.querySelector<HTMLElement>(".oh-message")!;
            const scroller = card.closest<HTMLElement>("[data-reading-scroll]")!;
            scroller.scrollTop = 0;
            const s = scroller.getBoundingClientRect();
            const c = sheet.getBoundingClientRect();
            const clip = getComputedStyle(card);
            return {
              left: c.left - s.left,
              right: s.right - c.right,
              top: c.top - s.top,
              clipMargin: clip.contentVisibility === "auto" ? parseFloat(clip.overflowClipMargin) || 0 : Infinity,
            };
          });
          /* The lift reaches 12 px at a sheet's sides and 8 px over it in the darker scheme: the column holds both. */
          expect(room.left, `${place}: room at the left`).toBeGreaterThanOrEqual(12);
          expect(room.right, `${place}: room at the right`).toBeGreaterThanOrEqual(12);
          expect(room.top, `${place}: room over the first sheet`).toBeGreaterThanOrEqual(8);
          expect(room.clipMargin, `${place}: a folded sheet paints its shadow`).toBeGreaterThanOrEqual(24);
        }
      } finally {
        await page.context().close();
      }
    }, 90_000);
  }
});

describe("a docked reply: the conversation runs on under it", () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    it(`at ${width} px the reading column reaches under the reply's top edge, no gap between them`, async () => {
      const page = await open(width, height);
      try {
        await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
        await page.waitForTimeout(600);
        await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
        await page.waitForTimeout(800);
        const edge = await page.evaluate(() => {
          const composer = document.querySelector<HTMLElement>(".oh-sheet-dock .oh-composer")!;
          const scroller = composer.closest(".oh-sheet")!.querySelector<HTMLElement>("[data-reading-scroll]")!;
          return { under: scroller.getBoundingClientRect().bottom - composer.getBoundingClientRect().top };
        });
        expect(edge.under, "the conversation stops short of the reply").toBeGreaterThan(0);
      } finally {
        await page.context().close();
      }
    }, 90_000);
  }
});

describe("a phone: the subject stands beside the way back", () => {
  for (const width of [390, 360])
    for (const lang of ["en", "de"] as const)
      it(`at ${width} px in ${lang}, in the bar's row, never over the way back, never past the edge`, async () => {
        const page = await open(width, 844, lang);
        try {
          await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
          await page.waitForTimeout(800);
          /* The way back is named for the place it returns to. */
          const back = page.getByRole("button", { name: "Ohbox", exact: true }).first();
          const heading = page.getByRole("heading", { name: SUBJECT, level: 2 }).first();
          const b = (await back.boundingBox())!;
          const h = (await heading.boundingBox())!;
          expect(h.y, "the subject starts below the way back").toBeLessThan(b.y + b.height);
          expect(h.x, "the subject runs over the way back").toBeGreaterThanOrEqual(b.x + b.width);
          expect(h.x + h.width).toBeLessThanOrEqual(width);
          /* One subject over the letters, the bar's: the head under the bar no longer repeats it. */
          const over = await page.evaluate(() => document.querySelectorAll(".oh-readinghead-subject").length);
          expect(over).toBe(0);
        } finally {
          await page.context().close();
        }
      }, 90_000);
});

describe("a phone's docked reply: More beside Send", () => {
  for (const lang of ["en", "de"] as const)
    it(`Send later and Discard stand behind it (${lang})`, async () => {
      const page = await open(390, 844, lang);
      try {
        await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
        await page.waitForTimeout(600);
        await page.getByRole("button", { name: WORDS[lang].reader.verb.reply, exact: true }).first().click();
        await page.waitForTimeout(800);
        const dock = page.locator(".oh-sheet-dock");
        const more = dock.getByRole("button", { name: WORDS[lang].more, exact: true });
        const send = dock.getByRole("button", { name: WORDS[lang].write.send, exact: true });
        expect(await dock.getByRole("button", { name: WORDS[lang].write.discard, exact: true }).count()).toBe(0);
        const m = (await more.boundingBox())!;
        const s = (await send.boundingBox())!;
        expect(Math.abs(m.y + m.height / 2 - (s.y + s.height / 2)), "More and Send share a line").toBeLessThan(4);
        // Send stands first in the foot, as in the panel of a new letter; More stands after it.
        expect(s.x + s.width).toBeLessThanOrEqual(m.x);
        await more.click();
        for (const verb of [WORDS[lang].write.later.verb, WORDS[lang].write.discard]) {
          const item = page.getByRole("menuitem", { name: verb, exact: true });
          await item.waitFor();
          const box = (await item.boundingBox())!;
          expect(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `${verb} in sight`).toBe(true);
        }
      } finally {
        await page.context().close();
      }
    }, 90_000);
});

const NEW_SUBJECT = "A fresh kiln note";
const NEW_BODY = "Please keep the blue test tile.";
async function freshFrame(page: Page, name: string) {
  const folder = process.env.OHMAIL_SEND_FRAMES;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({
    path: join(folder, name + ".png"),
    mask: [page.getByText(/[^\s]+@[^\s]+|Tössfeldstrasse/), page.locator('input[type="email"]')],
    maskColor: "#dad6ce",
  });
}

/** The composer's autosave pause (`compose-autosave.ts`). */
const AUTOSAVE_PAUSE_MS = 2_000;
async function sendFresh(page: Page, frames = false, body = NEW_BODY, lang: "en" | "de" = "en", attach = false) {
  const w = WORDS[lang].write;
  const frame = lang === "de" ? frameDe : frameEn;
  await page.getByRole("button", { name: frame.frame.dock.write }).first().click();
  const to = page.getByRole("group", { name: w.to, exact: true }).locator("input").first();
  await to.fill(await page.evaluate(() => window.__sf.recipient));
  await to.press("Enter");
  await page.getByRole("textbox", { name: w.subject, exact: true }).fill(NEW_SUBJECT);
  await page.locator('.oh-composer [contenteditable="true"][role="textbox"]').fill(body);
  if (attach) {
    await page.locator('.oh-composer input[type="file"]').setInputFiles({
      name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Meeting notes"),
    });
    await page.locator(".oh-composer .oh-file").waitFor();
  }
  if (frames) await freshFrame(page, "01-write");
  await page.getByRole("button", { name: w.send, exact: true }).first().click();
}

it.each([390, 1024, 1280])("keeps the first line and tools clear when editing a signature at %i px", async (width) => {
  const page = await open(width, width === 390 ? 844 : 740);
  try {
    const w = WORDS.en.write;
    await page.getByRole("button", { name: frameEn.frame.dock.write }).first().click();
    const to = page.getByRole("group", { name: w.to, exact: true }).locator("input").first();
    await to.fill(await page.evaluate(() => window.__sf.recipient));
    await to.press("Enter");
    await page.getByRole("textbox", { name: w.subject, exact: true }).fill(NEW_SUBJECT);
    const body = page.locator('.oh-composer [contenteditable="true"][role="textbox"]');
    await body.fill(NEW_BODY);
    await page.getByRole("button", { name: w.more, exact: true }).click();
    await body.focus();
    await page.getByRole("button", { name: w.signature.editName, exact: true }).click();
    const signature = page.getByRole("textbox", { name: w.signature.label, exact: true });
    await signature.selectText();
    await signature.press("Backspace");
    expect((await signature.innerText()).trim()).toBe("");
    await expect.poll(() => page.locator(".oh-composer-scroll").evaluate((scroll) => {
      const line = document.createRange();
      line.selectNodeContents(scroll.querySelector(".oh-composer-text p")!);
      return line.getBoundingClientRect().top >= scroll.getBoundingClientRect().top;
    })).toBe(true);
    const tools = page.locator(".oh-composer-foot button:visible");
    expect(await tools.count()).toBeGreaterThan(0);
    await expect.poll(() => tools.evaluateAll((buttons) => buttons.every((button) => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }))).toBe(true);
  } finally {
    await page.context().close();
  }
}, 20_000);

describe("fresh letter landing", () => {
  it("shows a picked file under the outgoing text and opens its contents", async () => {
    const page = await open(1440, 840);
    try {
      await sendFresh(page, false, NEW_BODY, "en", true);
      const card = page.locator("[data-outgoing] [data-reader-card]");
      await card.locator("[data-read-body]").waitFor();
      const tile = card.locator(":scope > .oh-files .oh-file");
      expect(await tile.count()).toBe(1);
      expect((await tile.boundingBox())!.y).toBeGreaterThan((await card.locator("[data-read-body]").boundingBox())!.y);
      expect(await tile.innerText()).toContain("13 B");
      const download = page.waitForEvent("download");
      await tile.getByRole("button", { name: "Download notes.txt" }).click();
      expect(readFileSync(await (await download).path(), "utf8")).toBe("Meeting notes");
      await tile.getByRole("button", { name: "Preview notes.txt" }).click();
      await page.getByText("Meeting notes", { exact: true }).waitFor();
    } finally {
      await page.context().close();
    }
  }, 20_000);

  it.each([{ width: 1440, lang: "en" }, { width: 360, lang: "de" }] as const)(
    "keeps Details open through filing at width $width",
    async ({ width, lang }) => {
      const page = await open(width, 840, lang);
      try {
        await sendFresh(page, false, NEW_BODY, lang);
        const pending = page.locator("[data-outgoing] [data-reader-card]");
        const text = pending.getByRole("group", { name: WORDS[lang].write.out.text });
        await expect.poll(() => text.innerText()).toContain(NEW_BODY);
        await pending.locator('button[data-details=""]').click();
        expect(await pending.locator(".oh-messagehead-lines").isVisible()).toBe(true);

        await page.waitForFunction(() => window.__sf.delivered.length === 1);
        await page.evaluate(() => window.__sf.fileSent());
        await page.waitForFunction(() => location.hash.endsWith("/m/filed-letter"));
        const filed = page.locator("[data-conv-id] [data-reader-card]");
        await filed.getByText(NEW_BODY, { exact: true }).waitFor();
        const details = filed.locator('button[data-details=""]');
        expect(await details.getAttribute("aria-expanded")).toBe("true");
        expect(await filed.locator(".oh-messagehead-lines").isVisible()).toBe(true);
        await details.click();
        expect(await filed.locator(".oh-messagehead-lines").isVisible()).toBe(false);
      } finally {
        await page.context().close();
      }
    },
    45_000,
  );

  it("announces an unconfirmed send in full", async () => {
    const page = await open(1280, 840);
    try {
      await page.evaluate(() => { window.__sf.outcome = "held"; });
      await sendFresh(page);
      const held = page.locator('[data-outgoing="held"]');
      const announcement = held.locator('.oh-vh[role="status"]');
      expect(await announcement.textContent({ timeout: 15000 })).toBe(WORDS.en.write.status.unverified);
    } finally {
      await page.context().close();
    }
  }, 45_000);

  it.each([1440, 390])("shows a new send taller than the column from its head at width %s", async (width) => {
    const page = await open(width, 840);
    try {
      const body = Array.from({ length: 40 }, (_, i) => `Please keep test tile number ${i + 1}.`).join("\n\n");
      await sendFresh(page, false, body);
      const pending = page.locator("[data-outgoing] [data-reader-card]");
      await pending.getByText("Please keep test tile number 40.", { exact: true }).waitFor();
      const port = await pending.locator("xpath=ancestor::*[@data-reading-scroll]").elementHandle({ timeout: 5000 });
      const position = await pending.evaluate((card) => {
        const port = card.closest<HTMLElement>("[data-reading-scroll]")!;
        return {
          remaining: port.scrollHeight - port.clientHeight - port.scrollTop,
          top: card.getBoundingClientRect().top - port.getBoundingClientRect().top,
          undo: card.closest("[data-outgoing]")!.getBoundingClientRect().top - port.getBoundingClientRect().top,
          moving: card.getAnimations().length,
          headingMoving: !!port.closest(".oh-sheet")?.querySelector(".oh-readinghead")?.getAnimations({ subtree: true }).length,
        };
      });
      expect(position.remaining, "the letter is taller than what is seen of it").toBeGreaterThan(400);
      expect(position.undo, "its head stands in view, with Undo").toBeGreaterThanOrEqual(-1);
      expect(position.top).toBeLessThan(200);
      expect(position.moving).toBe(0);
      expect(position.headingMoving).toBe(false);
      await page.waitForFunction(() => window.__sf.delivered.length === 1);
      await page.evaluate(() => window.__sf.fileSent());
      await page.waitForFunction(() => location.hash.endsWith("/m/filed-letter"));
      const filed = page.locator("[data-read-column] [data-reader-card]");
      await filed.getByText("Please keep test tile number 40.", { exact: true }).waitFor();
      const settled = await filed.evaluate((card, original) => {
        const port = card.closest<HTMLElement>("[data-reading-scroll]")!;
        return {
          samePort: port === original,
          top: card.getBoundingClientRect().top - port.getBoundingClientRect().top,
        };
      }, port);
      expect(settled.samePort).toBe(true);
      expect(Math.abs(position.top - settled.top)).toBeLessThanOrEqual(1);
    } finally {
      await page.context().close();
    }
  }, 45_000);

  it("opens the selected row from Search and keeps its node through confirmation and stored sync", async () => {
    const page = await open(1440, 900);
    try {
      await page.evaluate(() => { location.hash = "#/search"; });
      await sendFresh(page, true);
      const row = page.getByRole("button", { name: new RegExp(NEW_SUBJECT) }).and(page.locator('.oh-row-open[aria-current="true"]')).locator("xpath=parent::*[@data-listing]");
      await row.waitFor({ timeout: 4500 });
      await page.waitForFunction(() => location.hash.startsWith("#/ohbox/m/"), undefined, { timeout: 4500 });
      const pending = await row.elementHandle();
      await row.evaluate((node, subject) => {
        const monitor = new MutationObserver(() => {
          const matching = [...document.querySelectorAll('.oh-row[data-listing]')].filter((r) => r.textContent?.includes(subject));
          if (!node.isConnected || matching.length !== 1) node.setAttribute("data-lost-continuity", "");
        });
        monitor.observe(document.body, { childList: true, subtree: true });
      }, NEW_SUBJECT);
      await freshFrame(page, "03-selected");
      await expect.poll(() => page.locator("[data-outgoing-text]").innerText()).toContain(NEW_BODY);
      await page.waitForFunction(() => window.__sf.delivered.length === 1);
      await page.evaluate(() => window.__sf.fileSent());
      await page.waitForFunction(() => location.hash.endsWith("/m/filed-letter"));
      expect(await row.count()).toBe(1);
      expect(await row.getAttribute("data-lost-continuity")).toBeNull();
      expect(await row.evaluate((node, original) => node === original, pending)).toBe(true);
      expect(await page.locator("[data-reading-scroll]").last().innerText()).toContain(NEW_BODY);
      await freshFrame(page, "04-stored");
    } finally { await page.context().close(); }
  }, 45_000);

  it("returns the words to Write when Undo is pressed in the phone reader", async () => {
    const page = await open(390, 844);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await sendFresh(page);
      await page.waitForFunction(() => location.hash.startsWith("#/ohbox/m/"), undefined, { timeout: 4300 });
      await page.getByRole("button", { name: WORDS.en.write.undo.word, exact: true }).click();
      const editor = page.locator('.oh-composer [contenteditable="true"][role="textbox"]');
      await editor.waitFor();
      expect(await editor.innerText()).toBe(NEW_BODY);
      expect(await page.getByRole("textbox", { name: WORDS.en.write.subject }).inputValue()).toBe(NEW_SUBJECT);
      expect(await page.evaluate(() => window.__sf.delivered.length)).toBe(0);
    } finally { await page.context().close(); }
  }, 45_000);

  it("keeps a refused letter and its retry in the selected reader", async () => {
    const page = await open(1280, 800);
    try {
      await page.evaluate(() => { window.__sf.outcome = "failed"; });
      await sendFresh(page);
      const failed = page.locator('[data-outgoing="failed"]');
      await failed.waitFor({ timeout: 15000 });
      const row = page.getByRole("button", { name: new RegExp(NEW_SUBJECT) }).and(page.locator('.oh-row-open[aria-current="true"]')).locator("xpath=parent::*[@data-listing]");
      expect(await row.count()).toBe(1);
      expect(await page.evaluate(() => location.hash.startsWith("#/ohbox/m/"))).toBe(true);
      const before = await row.elementHandle();
      expect(await failed.innerText()).toContain(NEW_BODY);
      await page.evaluate(() => { window.__sf.outcome = "sent"; });
      await failed.getByRole("button", { name: WORDS.en.write.status.tryAgain }).click();
      await page.waitForFunction(() => window.__sf.delivered.length === 1);
      expect(await row.evaluate((node, original) => node === original, before)).toBe(true);
    } finally { await page.context().close(); }
  }, 45_000);
});

it.each([1280, 1440])("keeps the list edge clickable beside Write at %i", async (width) => {
  const page = await open(width, 900);
  try {
    await page.getByRole("button", { name: frameEn.frame.dock.write }).first().click();
    await page.locator(".oh-composer[data-fill]").waitFor();
    await page.waitForTimeout(550);
    for (const mount of ["app", "root"]) {
      await page.locator("#app").evaluate((el, id) => (el.id = id), mount);
      for (const selector of ['.fr-list .oh-row[data-listing]', ".fr-list .oh-listhead"]) {
        const hit = await page.locator(selector).first().evaluate((node) => {
          const box = node.getBoundingClientRect();
          // The row itself is inset. Probe the column edge at the row or heading's height.
          const list = node.closest(".fr-list")!;
          const right = list.getBoundingClientRect().right;
          const target = document.elementFromPoint(right - 2, box.top + box.height / 2);
          return list.contains(target) ? "inside" : target?.className;
        });
        expect.soft(hit, mount + " " + selector).toBe("inside");
      }
    }
  } finally {
    await page.context().close();
  }
}, 30000);

it("keeps shadow clearance across the mail shell", async () => {
  const failures = new Set<string>();
  for (const [width, height] of [[2000, 1120], [1440, 900], [390, 844]] as const) {
    const page = await open(width, height, "en", "light", width < 600, "&settings");
    page.setDefaultTimeout(10_000);
    async function check(name: string) {
      // Let the sheet and menu entry animations finish before measuring.
      await page.waitForTimeout(550);
      await freshFrame(page, name + width);
      for (const failure of await page.evaluate(clippedShadows))
        failures.add(width + " " + name + " " + failure);
    }
    async function checkMenu(name: string, selector: string) {
      const trigger = page.locator(selector).first();
      await trigger.hover();
      await check(name + "-hover");
      await page.mouse.move(0, 0);
      await page.keyboard.press("Tab");
      await trigger.focus();
      await check(name + "-focus");
      await trigger.press("Enter");
      await page.getByRole("menu").first().waitFor();
      await check(name + "-open");
      await page.keyboard.press("Escape");
    }
    async function go(place: string) {
      await page.evaluate((hash) => window.__sf.go("#/" + hash), place);
      await page.waitForFunction((id) => location.hash.split("/")[1] === id, place);
      if (place === "settings") await page.locator("[data-settings-menu]").waitFor();
      await check(place);
    }
    try {
      await check("ohbox");
      if (width === 390) {
        await page.getByRole("button", { name: frameEn.frame.dock.more, exact: true }).first().click();
        await page.locator(".fr-railsheet").waitFor();
      } else {
        await page.keyboard.press("?");
        await page.locator(".oh-keyhelp").waitFor();
      }
      await check("sheet");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
      await page.locator("[data-reader-card]").first().waitFor();
      await check("conversation");
      if (width !== 390) await checkMenu("actions", '.oh-actionpanel-bar [data-id="place"]:visible');
      await page.getByRole("button", { name: readerEn.reader.verb.reply, exact: true }).first().click();
      await page.locator(".oh-composer[data-reply]").first().waitFor();
      await check("reply");
      await page.getByRole("button", { name: writeEn.write.draft.verb, exact: true }).first().click();
      await page.getByRole("menuitem").first().waitFor();
      await check("menu");
      await page.keyboard.press("Escape");
      await go("settings");
      await go("screener");
      await go("reads");
      if (width === 390) {
        await page.getByText("Twelve studios, one glaze", { exact: true }).first().click();
        await page.locator("[data-stream-window]").waitFor();
        await check("news");
      }
      await go("drafts");
      await page.getByRole("button", { name: frameEn.frame.dock.write }).first().click();
      await page.locator(".oh-composer[data-fill]").waitFor();
      const lift = await page
        .locator(".oh-composer[data-fill]")
        .evaluate((node) => getComputedStyle(node).boxShadow);
      expect(lift).not.toBe("none");
      await check("compose");
      if (width !== 390) await checkMenu("composer", '.oh-composer-foot [aria-haspopup="menu"]:visible');
      if (width === 2000) {
        // The desktop shell mounts the same frame under #root.
        await page.locator("#app").evaluate((el) => (el.id = "root"));
        await check("desktop");
      }
      await page.evaluate(() => {
        document.documentElement.dataset.scheme = "dark";
      });
      await check("dark");
    } finally {
      await page.context().close();
    }
  }
  expect([...failures]).toEqual([]);
}, 90000);

for (const lang of ["en", "de"] as const) {
  it(`fits the away choices and Save on a narrow screen (${lang})`, async () => {
    const page = await open(390, 844, lang, "light", false);
    try {
      await page.evaluate(() => { location.hash = "#/settings/away"; });
      const card = page.locator(".oh-settingssheet").filter({ has: page.locator("textarea") });
      await card.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const saveButton = card.getByRole("button", { name: lang === "de" ? "Speichern" : "Save", exact: true });
      expect(await saveButton.count()).toBe(0);
      await card.locator("textarea").fill(lang === "de" ? "Bin morgen zurück." : "Back tomorrow.");
      await saveButton.waitFor();
      await freshFrame(page, "away-" + lang);
      const choices = card.locator('.oh-seg-item, button[aria-pressed], [role="radio"]');
      expect(await choices.count()).toBeGreaterThanOrEqual(6);
      const bounds = (await card.boundingBox())!;
      for (const choice of await choices.all()) {
        const box = (await choice.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      }
      const save = (await saveButton.boundingBox())!;
      expect(save.y).toBeGreaterThanOrEqual(0);
      expect(save.x).toBeGreaterThanOrEqual(bounds.x);
      expect(save.x + save.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect(save.y + save.height).toBeLessThanOrEqual(844);
    } finally {
      await page.context().close();
    }
  }, 30_000);
}

for (const lang of ["en", "de"] as const) {
  it(`fits the reply recipient and draft prompt above a file on a narrow screen (${lang})`, async () => {
    const page = await open(390, 844, lang, "light", false);
    try {
      await page.getByRole("button", { name: SUBJECT }).locator("xpath=parent::*[@data-listing]").first().click();
      await page.getByRole("button", { name: WORDS[lang].reader.verb.reply, exact: true }).first().click();
      const composer = page.locator(".oh-sheet-dock .oh-composer");
      await composer.locator('input[type="file"]').setInputFiles({
        name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Hello"),
      });
      const file = composer.locator(".oh-file").first();
      await file.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await freshFrame(page, "reply-" + lang);
      const prompt = composer.locator(".oh-composer-placeholder");
      expect(await prompt.getAttribute("data-words")).toBe(WORDS[lang].write.reply.draftPlaceholder);
      const hint = (await prompt.boundingBox())!;
      expect(hint.y + hint.height).toBeLessThanOrEqual((await file.boundingBox())!.y);
      expect(await composer.locator(".oh-recipients-names").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      // A press at the foot of a prompt of two lines writes as well: it neither misses the text nor takes the caret away.
      const field = composer.locator("[contenteditable]").first();
      for (const before of ["focus", "blur"] as const) {
        // The reply may still have been settling when its prompt was measured above.
        await page.waitForTimeout(600);
        const spot = (await prompt.boundingBox())!;
        await field.evaluate((el: HTMLElement, call) => el[call](), before);
        await page.mouse.click(spot.x + 20, spot.y + spot.height - 6);
        expect(await field.evaluate((el) => el === el.ownerDocument.activeElement), before).toBe(true);
      }
      // The English prompt is one line, as the first written one is: what stands under the text keeps its place.
      if (lang === "en") {
        const stood = (await file.boundingBox())!.y;
        await composer.locator("[contenteditable]").first().click();
        await page.keyboard.type("H");
        await prompt.waitFor({ state: "detached" });
        await page.waitForTimeout(400);
        expect((await file.boundingBox())!.y, "the file moved at the first letter").toBeCloseTo(stood, 1);
      }
    } finally {
      await page.context().close();
    }
  }, 30_000);
}

for (const engine of [chromium, webkit]) {
  it(`explains a Write press before the first save during Undo in ${engine.name()}`, async () => {
    const target = engine === chromium ? browser! : await engine.launch();
    try {
      const page = await open(1440, 900, "en", "light", false, "", target);
      try {
        // The pause's own save stays out of this case, however long the typing takes on a busy machine.
        await page.evaluate((pause) => {
          const later = window.setTimeout.bind(window);
          window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
            later(run, ms === pause ? 60_000 : ms, ...rest)) as typeof window.setTimeout;
        }, AUTOSAVE_PAUSE_MS);
        await sendFresh(page);
        const undo = page.getByRole("button", { name: WORDS.en.write.undo.word, exact: true });
        await undo.waitFor();
        expect(await page.evaluate(() => window.__sf.draftSaved)).toBe(false);
        const write = page.getByRole("button", { name: frameEn.frame.dock.write }).first();
        await write.click();
        const note = page.getByRole("status").filter({ hasText: writeEn.compose.waitingNotSaved });
        await note.waitFor({ timeout: 2000 });
        expect(await undo.isVisible()).toBe(true);
        await page.waitForFunction(() => window.__sf.delivered.length === 1);
        await page.evaluate(() => window.__sf.fileSent());
        await undo.waitFor({ state: "hidden" });
        await write.click();
        const subject = page.getByRole("textbox", { name: WORDS.en.write.subject, exact: true });
        expect(await subject.inputValue({ timeout: 5000 })).toBe("");
        expect(await page.evaluate(() => window.__sf.delivered.length)).toBe(1);
      } finally {
        await page.context().close();
      }
    } finally {
      if (engine === webkit) await target.close();
    }
  }, 45_000);
}
