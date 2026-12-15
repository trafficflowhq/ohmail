#!/usr/bin/env node
/**
 * The writing and sending frames, off the harness `build-harness.mjs` makes:
 *
 *   node apps/webapp/test/send-frames/shoot.mjs [--out <dir>] [--only <name>[,<name>…]] [--lang en|de] [--quick]
 *
 * Every scene is shot at 1440 × 900, 1280 × 620 (the short window) and 390 × 844 (the phone), light and dark, in
 * English and German (`--lang` shoots one of them); `--quick` shoots English light alone. Each frame prints one line, `FRAME <name> <cell>
 * <verdict>`, and a verdict is read off the page, never assumed from the picture. Exit 1 on any red line.
 * The page is served from this process on a local port for as long as it runs.
 */
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const out = resolve(repo, arg("--out") ?? "build/send-frames/frames");
const only = arg("--only")?.split(",") ?? null;
const quick = process.argv.includes("--quick");
const root = resolve(repo, "build/send-frames");
if (!existsSync(resolve(root, "index.html"))) {
  console.error("shoot: build the harness first (node apps/webapp/test/send-frames/build-harness.mjs)");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".png": "image/png",
};
const server = createServer((req, res) => {
  const path = resolve(root, `.${new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html")}`);
  if (!path.startsWith(root) || !existsSync(path)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
  res.end(readFileSync(path));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const base = `http://127.0.0.1:${server.address().port}/`;

const catalogue = async (name, lang) =>
  (await import(pathToFileURL(resolve(repo, `packages/app/messages/${name}.${lang}.json`)).href, { with: { type: "json" } }))
    .default;
/** The words the scenes press by, in the page's language: Write's, the reader's verbs, the frame's way to write. */
const words = async (lang) => ({
  write: (await catalogue("write", lang)).write,
  reader: (await catalogue("reader", lang)).reader,
  frame: (await catalogue("frame", lang)).frame,
});

const SIZES = [
  { cell: "1440", width: 1440, height: 900, touch: false },
  { cell: "1280-short", width: 1280, height: 620, touch: false },
  { cell: "390", width: 390, height: 844, touch: true },
];
const SHORT =
  "Buongiorno Giulia\n\nThursday before noon is good, Ben will be there. The delivery address is still the atelier.\n\nThank you,\nMila";
const LONG = [
  "Buongiorno Giulia",
  "Thursday before noon is good, Ben will be there to take the delivery. The address is still the atelier, the side door on Tössfeldstrasse; the courier can ring at Lichtgrat.",
  "Three things for the December glaze evening, while we are at it:",
  "The sage green was a little thicker than last time. We thinned it with 4 % water for the test tiles and it ran well at cone 6, so nothing to change on your side.",
  "For the matte white, the last kilo on the 17th is early enough. We fire the first pieces on the 19th and can start with the three kilos we have.",
  "Could you add two brushes for the wax resist (the flat ones, 20 mm) to the second parcel? Put them on the same invoice.",
  "We expect twelve people on the evening, two of them have never glazed before. If you have one of your small printed charts with the firing ranges left, we would hang it next to the kiln.",
  "Ben sends his regards and says the new element has held through four firings now.",
  "Thank you, and a good week,\nMila",
].join("\n\n");

let red = 0;
const line = (name, cell, ok, note = "") => {
  if (!ok) red += 1;
  console.log(`FRAME ${name} ${cell} ${ok ? "PASS" : "RED"}${note ? ` ${note}` : ""}`);
};

const browser = await chromium.launch();

/** One page of the app at a size, scheme and language, standing at `hash`. */
async function open(size, scheme, lang, hash, query = "") {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    hasTouch: size.touch,
    isMobile: size.touch,
    deviceScaleFactor: size.touch ? 2 : 1,
    colorScheme: scheme,
    locale: lang === "de" ? "de-CH" : "en-GB",
    timezoneId: "Europe/Zurich",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${base}?lang=${lang}&scheme=${scheme}${query}${hash}`);
  await page.waitForFunction(() => window.__sf?.ready === true);
  await page.waitForTimeout(700);
  return { page, errors, close: () => context.close() };
}

const cellOf = (size, scheme, lang) => `${size.cell}-${scheme}-${lang}`;
const shot = (page, name, cell) => page.screenshot({ path: resolve(out, `${name}--${cell}.png`) });

/** Open the glaze conversation and its reply, by the app's own controls. */
async function openReply(page, t) {
  await page.getByRole("button", { name: /Glaze delivery/ }).locator("xpath=parent::*[@data-listing]").first().click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: t.reader.verb.reply, exact: true }).first().click();
  await page.waitForTimeout(500);
}
const editor = (page) => page.locator('[data-reply] [role="textbox"][contenteditable="true"]').first();
/** Written as a person writes it: the words of a line, then Enter. */
async function write(page, text) {
  const lines = text.split("\n");
  for (const [at, line] of lines.entries()) {
    if (line !== "") await page.keyboard.insertText(line);
    if (at < lines.length - 1) await page.keyboard.press("Enter");
  }
}
async function type(page, text) {
  await editor(page).click();
  await write(page, text);
  await page.waitForTimeout(250);
}

const SCENES = {
  /** The reader at its top: the first sheet clear of the head, no fade. */
  "reader-top": async ({ page }) => {
    await page.getByRole("button", { name: /Glaze delivery/ }).locator("xpath=parent::*[@data-listing]").first().click();
    await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelector("[data-reading-scroll]")?.scrollTo(0, 0));
    await page.waitForTimeout(300);
    return true;
  },
  "reply-empty": async ({ page, t }) => {
    await openReply(page, t);
    return (await page.locator("[data-reply]").count()) > 0;
  },
  "reply-typing": async ({ page, t }) => {
    await openReply(page, t);
    await type(page, SHORT);
    return true;
  },
  "reply-cap": async ({ page, t }) => {
    await openReply(page, t);
    await type(page, LONG);
    return true;
  },
  "reply-expanded": async ({ page, t }) => {
    await openReply(page, t);
    await type(page, LONG);
    const expand = page.getByRole("button", { name: t.write.dock?.expand ?? "Expand", exact: true });
    if ((await expand.count()) === 0) return false;
    await expand.first().click();
    await page.waitForTimeout(400);
    return true;
  },
};

/** Press the reply's Send, wherever it stands (the panel under the dock, or the dock's own foot). */
async function pressSend(page, t) {
  await page.getByRole("button", { name: t.write.send, exact: true }).first().click();
}
const outgoing = (page) => page.locator("[data-outgoing]").first();

Object.assign(SCENES, {
  /** The send, frame by frame: the text becomes the message, Sending… with Undo, the window over, Sent. */
  "send-sequence": async ({ page, t, shoot }) => {
    await openReply(page, t);
    await type(page, SHORT);
    await pressSend(page, t);
    await page.waitForTimeout(70);
    await shoot("1-morph");
    await page.waitForTimeout(150);
    await shoot("2-morph");
    await page.waitForTimeout(900);
    const undo = await page.getByRole("button", { name: t.write.undo.word, exact: true }).count();
    await shoot("3-sending-undo");
    await page.waitForTimeout(4300);
    await shoot("4-sending");
    await outgoing(page).locator('[data-state="sent"]').waitFor({ timeout: 8000 });
    await page.waitForTimeout(600);
    await shoot("5-sent");
    return undo === 1 && (await page.evaluate(() => window.__sf.delivered.length)) === 1;
  },
  /** Undo inside the window: the text is back in the composer, nothing was sent. */
  "send-undo": async ({ page, t }) => {
    await openReply(page, t);
    await type(page, SHORT);
    await pressSend(page, t);
    await page.waitForTimeout(1200);
    await page.getByRole("button", { name: t.write.undo.word, exact: true }).click();
    await page.waitForTimeout(500);
    const back = (await editor(page).innerText()).includes("Thursday before noon");
    await page.waitForTimeout(5500);
    return back && (await page.evaluate(() => window.__sf.delivered.length)) === 0;
  },
  "send-failed": async ({ page, t }) => {
    await page.evaluate(() => (window.__sf.outcome = "failed"));
    await openReply(page, t);
    await type(page, SHORT);
    await pressSend(page, t);
    await outgoing(page).locator('[data-state="failed"]').waitFor({ timeout: 9000 });
    await page.waitForTimeout(400);
    return true;
  },
});

async function fillLetter(page, t, withCopy) {
  const to = page.getByRole("group", { name: t.write.to, exact: true }).locator("input").first();
  await to.click();
  await page.keyboard.insertText("nadja@erdton-atelier.example");
  await page.keyboard.press("Enter");
  if (withCopy) {
    await page.getByRole("button", { name: t.write.more, exact: true }).click();
    const cc = page.getByRole("group", { name: t.write.cc, exact: true }).locator("input").first();
    await cc.click();
    await page.keyboard.insertText("ben@lichtgrat.example");
    await page.keyboard.press("Enter");
  }
  await page.getByRole("textbox", { name: t.write.subject, exact: true }).click();
  await page.keyboard.insertText("December glaze evening");
  await page.locator('.oh-composer [role="textbox"][contenteditable="true"]').first().click();
  await write(
    page,
    "Hi Nadja\n\nThe 17th suits me better. I would bring the matte white and two test tiles per person, and we fire on the 19th.\n\nDoes 18:30 at the atelier work for you?\n\nMila",
  );
  await page.waitForTimeout(300);
}

/** The new letter, by the app's own Write. */
async function openLetter(page, t) {
  await page.getByRole("button", { name: t.frame.dock.write }).first().click();
  await page.waitForTimeout(600);
}

Object.assign(SCENES, {
  "new-empty": async ({ page, t }) => {
    await openLetter(page, t);
    return (await page.locator(".oh-composer").count()) > 0;
  },
  /** A new letter written: its people, its subject as a row, Cc Bcc opened. */
  "new-cc": async ({ page, t }) => {
    await openLetter(page, t);
    await fillLetter(page, t, true);
    return (await page.getByRole("group", { name: t.write.cc, exact: true }).count()) === 1;
  },
  /** A new letter sent: the column becomes the conversation it started. */
  "new-send": async ({ page, t, shoot }) => {
    await openLetter(page, t);
    await fillLetter(page, t, false);
    await page.getByRole("button", { name: t.write.send, exact: true }).first().click();
    await page.waitForTimeout(90);
    await shoot("1-morph");
    await page.waitForTimeout(1100);
    const undo = await page.getByRole("button", { name: t.write.undo.word, exact: true }).count();
    return undo === 1;
  },
});

Object.assign(SCENES, {
  /** News: the panel acts on the message at the reading line, which wears the marker; the list's selection follows. */
  "news-pill": async ({ page, t, size }) => {
    await page.evaluate(() => window.__sf.go("#/reads"));
    await page.waitForTimeout(900);
    if (size.touch) return true; // on a phone News is a list: a pressed item opens in the reader with its own panel
    const port = page.locator("[data-reading-scroll]").first();
    await port.hover();
    await page.mouse.wheel(0, 420);
    await page.waitForTimeout(700);
    return (await page.locator("[data-marked]").count()) === 1;
  },
  "receipts-pill": async ({ page, size }) => {
    await page.evaluate(() => window.__sf.go("#/receipts"));
    await page.waitForTimeout(900);
    if (size.touch) return true;
    return (await page.locator("[data-marked]").count()) === 1;
  },
  /** "Loading the full message…": what is kept of the text, quieter, over one calm line. */
  "reader-loading": async ({ page, t }) => {
    await page.getByRole("button", { name: /Glaze delivery/ }).locator("xpath=parent::*[@data-listing]").first().click();
    await page.waitForTimeout(900);
    return (await page.locator(".oh-notkept-fine[data-loading]").count()) >= 1;
  },
});

Object.assign(SCENES, {
  /** The conversation scrolled to its middle with the reply docked: the letters run on under the reply's edge. */
  "reply-under": async ({ page, t }) => {
    await openReply(page, t);
    const under = await page.evaluate(() => {
      const port = document.querySelector("[data-reading-scroll]");
      port.scrollTop = Math.max(0, (port.scrollHeight - port.clientHeight) / 2);
      const composer = document.querySelector(".oh-sheet-dock .oh-composer");
      return port.getBoundingClientRect().bottom - composer.getBoundingClientRect().top;
    });
    await page.waitForTimeout(300);
    return under > 0;
  },
  /** One press on the signature's Edit: its field holds the caret, and there is no second way to edit it. */
  "signature-edit": async ({ page, t }) => {
    await openReply(page, t);
    await page.getByRole("button", { name: t.write.signature.editName, exact: true }).first().click();
    await page.waitForTimeout(300);
    const field = page.getByRole("textbox", { name: t.write.signature.label, exact: true });
    return (await field.evaluate((el) => el === document.activeElement)) && (await page.getByText("Edit as text").count()) === 0;
  },
  /** The AI control's press: its menu, the draft first and the full conversation second; no button of its own. */
  "draft-menu": async ({ page, t }) => {
    await openReply(page, t);
    await page.getByRole("button", { name: t.write.draft.verb, exact: true }).first().click();
    await page.waitForTimeout(300);
    const items = await page.getByRole("menuitem").allInnerTexts();
    return items.length === 2 && items[1].trim() === t.write.draft.fullTitle;
  },
});

const langs = quick ? ["en"] : (arg("--lang")?.split(",") ?? ["en", "de"]);
const schemes = quick ? ["light"] : ["light", "dark"];
for (const [name, scene] of Object.entries(SCENES)) {
  if (only && !only.includes(name)) continue;
  for (const size of SIZES)
    for (const scheme of schemes)
      for (const lang of langs) {
        const cell = cellOf(size, scheme, lang);
        const t = await words(lang);
        const at = await open(size, scheme, lang, "#/ohbox", name === "reader-loading" ? "&body=slow" : "");
        let ok = false;
        let note = "";
        const shoot = (step) => shot(at.page, `${name}-${step}`, cell);
        try {
          ok = (await scene({ ...at, t, size, lang, shoot })) !== false;
        } catch (err) {
          note = String(err).split("\n")[0].slice(0, 160);
        }
        if (at.errors.length > 0) note += ` pageerror=${at.errors[0]}`;
        await shot(at.page, name, cell);
        line(name, cell, ok && at.errors.length === 0, note);
        await at.close();
      }
}

await browser.close();
server.close();
process.exit(red === 0 ? 0 : 1);
