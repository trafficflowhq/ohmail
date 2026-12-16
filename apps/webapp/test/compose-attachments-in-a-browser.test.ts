import { execFileSync } from "node:child_process";
import { createReadStream, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium, webkit, type Browser, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import en from "../messages/en.json";
import de from "../messages/de.json";
import readerEn from "../../../packages/app/messages/reader.en.json";
import readerDe from "../../../packages/app/messages/reader.de.json";
import writeEn from "../../../packages/app/messages/write.en.json";
import writeDe from "../../../packages/app/messages/write.de.json";

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const words = {
  en: { reply: readerEn.reader.verb.reply, files: writeEn.write.files },
  de: { reply: readerDe.reader.verb.reply, files: writeDe.write.files },
};
const out = mkdtempSync(join(tmpdir(), "ohmail-compose-attachments-"));
const server = createServer((request, response) => {
  const name = new URL(request.url ?? "/", "http://localhost").pathname.split("/").pop() || "index.html";
  createReadStream(join(out, name))
    .once("open", () => {
      response.writeHead(200, { "content-type": types[extname(name)] ?? "application/octet-stream" });
    })
    .on("error", (error) => {
      if (response.headersSent) response.destroy(error);
      else response.writeHead(404).end();
    })
    .pipe(response);
});
let browser: Browser;
let base: string;

beforeAll(async () => {
  execFileSync(process.execPath, ["apps/webapp/test/send-frames/build-harness.mjs", "--out", out], {
    stdio: "ignore",
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The browser harness did not start.");
  base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(out, { recursive: true, force: true });
});

async function attachPicture(page: Page, composer: Locator) {
  const picture = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    const paint = canvas.getContext("2d")!;
    const wash = paint.createLinearGradient(0, 0, 120, 80);
    wash.addColorStop(0, "cadetblue");
    wash.addColorStop(1, "goldenrod");
    paint.fillStyle = wash;
    paint.fillRect(0, 0, 120, 80);
    return canvas.toDataURL().split(",")[1]!;
  });
  await composer.locator('input[type="file"]').setInputFiles({
    name: "landscape.png",
    mimeType: "image/png",
    buffer: Buffer.from(picture, "base64"),
  });
}

it.each([
  { width: 1280, language: "en" },
  { width: 390, language: "en" },
  { width: 360, language: "de" },
] as const)("aligns the reply attachment details at $width px in $language", async ({ width, language }) => {
  const touch = width < 600;
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
    locale: language,
  });
  try {
    await page.goto(`${base}/?lang=${language}#/ohbox`);
    await page.getByRole("button", { name: /Glaze delivery for the December evening/ }).locator("xpath=parent::*[@data-listing]").first().click();
    await page.getByRole("button", { name: words[language].reply, exact: true }).first().click();

    const composer = page.locator(".oh-sheet-dock .oh-composer");
    const editor = composer.locator('.oh-composer-text [contenteditable="true"][role="textbox"]');
    await editor.fill(language === "en" ? "Here is the picture." : "Hier ist das Bild.");
    const room = composer.locator(".oh-attachroom");
    expect(await room.count()).toBe(0);
    await attachPicture(page, composer);
    const picker = room.getByRole("button", { name: words[language].files.qualityLabel });
    await picker.waitFor();
    await page.evaluate(() => document.fonts.ready);

    const capture = process.env.OHMAIL_COMPOSE_LAYOUT_SCREENSHOT;
    await composer.screenshot({ path: capture ? `${capture}-${width}-${language}.png` : undefined });

    const geometry = await composer.evaluate((sheet) => {
      const take = (selector: string) => {
        const element = sheet.querySelector<HTMLElement>(selector)!;
        return { element, box: element.getBoundingClientRect(), style: getComputedStyle(element) };
      };
      const baseline = (element: HTMLElement) => {
        const marker = document.createElement("span");
        marker.style.display = "inline-block";
        element.append(marker);
        const y = marker.getBoundingClientRect().bottom;
        marker.remove();
        return y;
      };
      const text = take(".oh-composer-text [contenteditable]");
      const chip = take(".oh-composer-files .oh-file");
      const row = take(".oh-attachroom");
      const line = take(".oh-attachroom > span:first-child");
      const used = take(".oh-attachroom-used");
      const signature = take(".oh-composer-meta");
      const scroll = sheet.querySelector(".oh-composer-scroll")!;
      return {
        editor: text.box.left + parseFloat(text.style.paddingLeft),
        chip: chip.box.left,
        row: row.box.left,
        line: line.box.left,
        lineRight: line.box.right,
        lineBaseline: baseline(line.element),
        used: used.box.left,
        usedBaseline: baseline(used.element),
        usedRight: used.box.right,
        rowRight: row.box.right,
        lineFont: line.style.fontSize,
        usedFont: used.style.fontSize,
        metaFont: signature.style.fontSize,
        space: parseFloat(row.style.columnGap),
        chipGap: chip.box.top - text.box.bottom,
        rowGap: row.box.top - chip.box.bottom,
        signatureGap: signature.box.top - row.box.bottom,
        editorOverflows: scroll.scrollWidth > scroll.clientWidth,
      };
    });
    expect.soft(geometry.chip, "chip starts at the editor text edge").toBeCloseTo(geometry.editor);
    expect.soft(geometry.line, "quality sentence starts at the editor text edge").toBeCloseTo(geometry.editor);
    expect.soft(geometry.row, "attachment details start at the editor text edge").toBeCloseTo(geometry.editor);
    expect.soft(geometry.lineFont).toBe(geometry.metaFont);
    expect.soft(geometry.usedFont).toBe(geometry.metaFont);
    if (geometry.lineRight + geometry.space + geometry.usedRight - geometry.used <= geometry.rowRight) {
      expect.soft(geometry.used - geometry.lineRight).toBeCloseTo(geometry.space);
      expect.soft(geometry.usedBaseline).toBeCloseTo(geometry.lineBaseline);
    } else {
      expect.soft(geometry.used).toBeCloseTo(geometry.editor);
      expect.soft(geometry.usedBaseline).toBeGreaterThan(geometry.lineBaseline);
    }
    expect.soft(geometry.chipGap).toBeGreaterThan(0);
    expect.soft(geometry.rowGap).toBeCloseTo(geometry.chipGap);
    expect.soft(geometry.signatureGap).toBeCloseTo(geometry.rowGap);
    expect.soft(geometry.editorOverflows).toBe(false);
    expect(await picker.textContent()).toBe(words[language].files.level.medium);

    await page.setViewportSize({ width, height: 480 });
    await editor.fill("A long letter. ".repeat(500));
    const placement = await composer.evaluate((sheet) => {
      const body = sheet.querySelector<HTMLElement>(".oh-composer-scroll")!;
      const tools = sheet.querySelector(".oh-composer-foot")!;
      const usage = sheet.querySelector(".oh-attachroom")!;
      body.scrollTop = 0;
      const start = usage.getBoundingClientRect();
      body.scrollTop = body.scrollHeight;
      const end = usage.getBoundingClientRect();
      return {
        scrolled: body.scrollTop > 0,
        fixed: tools.parentElement === usage.closest(".oh-composer-files")?.parentElement,
        visible: start.top >= 0 && end.bottom <= window.innerHeight && start.top === end.top,
      };
    });
    expect(placement).toEqual({ scrolled: true, fixed: true, visible: true });
  } finally {
    await page.close();
  }
}, 30_000);

it.each([
  { mode: "write", width: 1280, language: "de", initialHeight: 800 },
  { mode: "write", width: 1024, language: "en", initialHeight: 800 },
  { mode: "write", width: 390, language: "de", initialHeight: 800 },
  { mode: "forward", width: 1280, language: "en", initialHeight: 800 },
  { mode: "forward", width: 1024, language: "de", initialHeight: 800 },
  { mode: "forward", width: 390, language: "de", initialHeight: 800 },
  { mode: "reply", width: 390, language: "en", initialHeight: 800 },
  { mode: "reply", width: 390, language: "de", initialHeight: 400 },
  { mode: "forward", width: 390, language: "en", initialHeight: 400 },
  { mode: "write", width: 390, language: "en", initialHeight: 400 },
] as const)("keeps the tile and actions usable in $mode at $width px in $language", async ({ mode, width, language, initialHeight }) => {
  const touch = width < 600;
  const startSmall = initialHeight === 400;
  const page = await browser.newPage({
    viewport: { width, height: initialHeight },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: "reduce",
    locale: language,
  });
  try {
    const t = language === "en" ? en : de;
    await page.goto(`${base}/?lang=${language}#/ohbox`);
    const letter = page.getByRole("button", { name: /Glaze delivery/ }).locator("xpath=parent::*[@data-listing]").first();
    await letter.waitFor();
    if (mode === "write") {
      await page.getByRole("button", { name: t.frame.dock.write }).first().click();
    } else {
      await letter.click();
      await page.getByRole("button", { name: t.reader.key[mode], exact: true }).first().click();
    }
    const composer = page.locator(".oh-composer:visible").last();
    const editor = composer.locator('.oh-composer-text [contenteditable="true"][role="textbox"]');
    await editor.fill("A long letter. ".repeat(startSmall ? 2 : 500));
    await attachPicture(page, composer);
    await composer.getByRole("button", { name: t.write.files.qualityLabel }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await editor.blur();
    const sizes = startSmall ? [400] : [800, 600, 480, 400];
    for (const height of sizes) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const blocked = await composer.evaluate((element) => {
        const outer = element.closest(".oh-sheet-scroll");
        if (outer) outer.scrollTop = 0;
        const sheet = element.closest(".oh-sheet")!;
        const tile = element.querySelector(".oh-file")!;
        const list = tile.closest(".oh-files")!.getBoundingClientRect();
        const box = tile.getBoundingClientRect();
        const failures = [];
        if (box.top < list.top || box.bottom > list.bottom) failures.push("clipped tile");
        const controls = {
          preview: tile.querySelector(".oh-file-main"),
          remove: tile.querySelector(".oh-file-save button"),
          quality: element.querySelector(".oh-attachroom button"),
          total: element.querySelector(".oh-attachroom-used"),
          format: element.querySelector(".oh-composer-format button"),
          emoji: element.querySelector(".oh-composer-emoji button"),
          send: sheet.querySelector('.oh-composer-send button:last-child, .oh-sheet-foot [data-id="send"]'),
        };
        for (const [name, control] of Object.entries(controls)) {
          const rect = control?.getBoundingClientRect();
          if (!rect || rect.top < 0 || rect.bottom > innerHeight ||
              !control!.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
            failures.push(name);
          }
        }
        return failures;
      });
      expect.soft(blocked, `at ${height} px high`).toEqual([]);
    }

    if (touch) {
      await composer.locator('input[type="file"]').setInputFiles(
        ["meeting-notes.txt", "travel-plans.txt", "itinerary.txt"].map((name) => ({
          name, mimeType: "text/plain", buffer: Buffer.from(name),
        })),
      );
      await composer.locator(".oh-file").nth(3).waitFor({ state: "attached" });
      const usable = await composer.evaluate((element) => {
        const tools = element.querySelector(".oh-composer-foot")!.getBoundingClientRect();
        const panel = element.closest(".oh-sheet")!.querySelector(".oh-sheet-foot")?.getBoundingClientRect();
        return tools.bottom <= (panel?.height ? panel.top : innerHeight);
      });
      expect(usable, "the tools still fit after adding more files").toBe(true);
    }
  } finally {
    await page.close();
  }
}, 30_000);

it.each(["chromium", "webkit"])("recovers files picked before typing in %s", async (name) => {
  const client = name === "webkit" ? await webkit.launch() : browser;
  const page = await client.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en" });
  try {
    await page.goto(`${base}/?lang=en#/ohbox`);
    await page.locator("[data-listing]").first().waitFor();
    const write = page.getByRole("button", { name: en.frame.dock.write }).first();
    await write.click();
    const composer = page.locator(".oh-composer:visible").last();
    const input = composer.locator('input[type="file"]');
    const small = { name: "notes.csv", mimeType: "text/csv", buffer: Buffer.from("a,b") };
    await input.setInputFiles([
      small,
      { name: "archive.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(2750 * 1024) },
    ]);
    await composer.locator(".oh-file").nth(1).waitFor({ state: "attached", timeout: 8000 });
    // Exercise both sides of the autosave pause.
    if (name === "webkit") await page.waitForFunction(() => window.__sf.draftSaved, undefined, { timeout: 8000 });
    const reopen = async () => {
      await page.reload();
      await composer.waitFor();
    };
    const warning = composer.getByText("Attach notes.csv, archive.bin again before sending.");
    await reopen();
    await warning.waitFor({ timeout: 3000 });
    await reopen();
    await warning.waitFor({ timeout: 3000 });
    await input.setInputFiles(small);
    await composer.getByText("Attach archive.bin again before sending.").waitFor({ timeout: 3000 });
    await composer.getByRole("button", { name: "Remove missing attachments" }).click();
    await reopen();
    await composer.getByText("Attach notes.csv again before sending.").waitFor({ timeout: 3000 });
  } finally {
    await page.close();
    if (client !== browser) await client.close();
  }
}, 45000);

it.each(["chromium", "webkit"])("leaves no draft after removing the only file in %s", async (name) => {
  const client = name === "webkit" ? await webkit.launch() : browser;
  const page = await client.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en" });
  try {
    await page.goto(`${base}/?lang=en#/ohbox`);
    await page.locator("[data-listing]").first().waitFor();
    const write = page.getByRole("button", { name: en.frame.dock.write }).first();
    const composer = page.locator(".oh-composer:visible").last();
    const close = async () => {
      await page.keyboard.press("Escape");
      await composer.waitFor({ state: "hidden", timeout: 5000 });
    };
    await write.click();
    await composer.waitFor();
    await close();
    await write.click();
    await composer.locator('input[type="file"]').setInputFiles({
      name: "notes.csv", mimeType: "text/csv", buffer: Buffer.from("a,b"),
    });
    await page.waitForFunction(() => window.__sf.draftSaved, undefined, { timeout: 8000 });
    expect(await page.evaluate(() => window.__sf.draftFiles())).toEqual([["notes.csv"]]);
    await composer.getByRole("button", { name: "Remove notes.csv" }).click({ timeout: 5000 });
    await close();
    const remaining = await page.evaluate(() => window.__sf.draftFiles());
    expect.soft(remaining.flat()).toEqual([]);
    expect(remaining).toEqual([]);
  } finally {
    await page.close();
    if (client !== browser) await client.close();
  }
}, 45000);
