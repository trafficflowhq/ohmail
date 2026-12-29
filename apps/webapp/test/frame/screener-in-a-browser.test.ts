import { chromium, webkit, type Browser, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

const origin = "https://mail.browser.test";
let chromiumBrowser: Browser;
let webkitBrowser: Browser;
let page: Page | undefined;
let js: string;
let css: string;

beforeAll(async () => {
  const bundle = await build({
    logLevel: "silent",
    entryPoints: [join(__dirname, "demo-page/screener.tsx")],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    write: false,
    outdir: "out",
    alias: { "next-intl": join(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  chromiumBrowser = await chromium.launch();
}, 90_000);

afterEach(async () => {
  await page?.context().close();
  page = undefined;
});
afterAll(async () => {
  await chromiumBrowser?.close();
  await webkitBrowser?.close();
});

async function visit(safari: boolean, at: string, width = 1280, options = "") {
  const touch = width < 500 || options.includes("fold");
  if (safari) webkitBrowser ??= await webkit.launch();
  page = await (safari ? webkitBrowser : chromiumBrowser).newPage({
    viewport: { width, height: 850 }, colorScheme: safari ? "dark" : "light", hasTouch: touch, isMobile: touch, reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/page.js") return route.fulfill({ contentType: "application/javascript", body: js });
    if (url.pathname === "/page.css") return route.fulfill({ contentType: "text/css", body: css });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="stylesheet" href="/page.css"></head><body class="mo-canvas app-body today">
        <div id="app" style="display:contents"></div><script src="/page.js"></script></body></html>`,
    });
  });
  await page.goto(`${origin}/demo#/ohbox`);
  const device = width < 500 ? "phone" : width <= 1024 ? "fold" : "desktop";
  const ready = page.locator(`html[data-device="${device}"][data-touch="${touch ? 1 : 0}"]`);
  await ready.waitFor();
  const standard = page.locator(".fr-list .oh-row[data-listing]").first();
  await standard.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const metrics = (row: Locator) => row.evaluate(el => ({
    height: (el as HTMLElement).offsetHeight,
    sender: getComputedStyle(el.querySelector(".oh-row-who")!).fontSize,
    subject: getComputedStyle(el.querySelector(".oh-row-subject")!).fontSize,
  }));
  const standardRow = await metrics(standard);
  await page.goto(`${origin}/demo?list=screener&${options}#/${at}`);
  await ready.waitFor();
  await page.locator(".pl-scroll .oh-row[data-listing]").first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await metrics(rows(page).first())).toEqual(standardRow);
  return { p: page, height: standardRow.height };
}
const choices = ["o", "r", "c", "n", "x"];
/** `o` and `n` decide in one press; the others take `s` first, as in every other place. */
const chord = (key: string) => (key === "o" || key === "n" ? [key] : ["s", key]);
const destinations = ["ohbox", "reads", "receipts", "screened", "spam"];
const reports = [/Ohbox/i, /News/i, /Receipts/i, /screened out/i, /spam/i];
const rows = (p: Page) => p.locator(".pl-scroll .oh-row[data-listing]");
const words = ["Ohbox","News","Receipts","Screen out","Spam"];
const slot = (p: Page) => rows(p).first().locator("..");
async function swipe(p: Page, distance = 210) {
  await rows(p).first().evaluate((row,dx)=>{
    const rect = row.getBoundingClientRect();
    for(const [type,offset] of [["pointerdown",0],["pointermove",30],["pointermove",dx],["pointerup",dx]] as const){
      row.dispatchEvent(new PointerEvent(type,{pointerType:"touch",isPrimary:true,pointerId:2,bubbles:true,clientX:rect.left+45+offset,clientY:rect.top+30}));
    }
  },distance);
  return slot(p).locator(".oh-row-tray-button");
}
const undo = (p: Page) => p.getByRole("button", { name: "Undo", exact: true }).first();
const ids = (p: Page) => rows(p).evaluateAll(els => els.map(el => el.getAttribute("data-id")));

const split = (p: Page) => slot(p).locator(".oh-row-beside .oh-row-place");
async function listWidth(p: Page, width: number) {
  await p.locator(".fr-main").evaluate((el, size) => {
    el.style.gridTemplateColumns = size + "px minmax(0, 1fr)";
  }, width);
}
const alternatives = (p: Page) => split(p).locator(".oh-row-place-options button");

for (const safari of [false, true]) {
  for (const language of ["en", "de"]) {
    it(`keeps one line of spaced choices clear of the sender in ${language}, WebKit ${safari}`, async () => {
      const { p, height } = await visit(safari, "screener", 1280, language);
      // The choices share the sender line. The suggestion and menu keep the second line.
      await listWidth(p, 540);
      const waiting = rows(p).nth(1).locator("..");
      for (const width of [900, 1024, 1280, 1440, 1600]) {
        await p.setViewportSize({ width, height: 850 });
        await waiting.hover({ position: { x: 70, y: 8 } });
        const place = waiting.locator(".oh-row-beside .oh-row-place");
        for (const el of await rows(p).locator(".oh-row-who").all()) {
          expect(await el.evaluate((name) => name.scrollWidth <= name.clientWidth + 1)).toBe(true);
        }
        const visibleChoices = place.locator(".oh-row-place-option:visible");
        await expect.poll(() => visibleChoices.count()).toBeGreaterThan(width === 900 ? 0 : 1);
        const geometry = await waiting.evaluate((slot) => {
          const row = slot.getBoundingClientRect();
          const gap = parseFloat(getComputedStyle(slot).getPropertyValue("--s2"));
          const rect = (selector: string) => slot.querySelector(selector)!.getBoundingClientRect();
          const word = rect(".oh-row-beside .oh-row-place-word");
          const arrow = rect(".oh-row-beside .oh-row-place-more");
          const name = rect(".oh-row .oh-row-who");
          const address = rect(".oh-row .oh-row-address-words");
          const visible = Array.from(slot.querySelectorAll(".oh-row-place-option"))
            .filter((el) => getComputedStyle(el).visibility === "visible" && el.getClientRects().length);
          const pills = visible.map((el) => el.getBoundingClientRect())
            .sort((a, b) => a.left - b.left);
          const controls = [word, arrow];
          return {
            height: row.height,
            sender: name.width > 0 && address.width > 0,
            clear: controls.every((box) => box.top >= Math.max(name.bottom, address.bottom, ...pills.map(pill => pill.bottom))) &&
              pills.every(box => box.left >= Math.max(name.right, address.right) && box.right <= row.right),
            // Name and address share one line: the name is whole, the address beside it gives way first.
            whole: Array.from(slot.querySelectorAll(".oh-row .oh-row-who"))
              .every((part) => part.clientWidth > 0 && part.scrollWidth <= part.clientWidth + 1),
            line: Math.abs(name.top + name.height / 2 - (address.top + address.height / 2)) <= 3,
            spaced: gap > 0 && pills.slice(1).every((box, i) => box.left - pills[i]!.right >= gap),
            aligned: controls.every((box) => box.top === word.top && box.bottom === word.bottom) &&
              pills.every(box => box.top === pills[0]!.top && box.bottom === pills[0]!.bottom),
            split: word.right <= arrow.left && arrow.right <= row.right,
            round: visible.every((el) => parseFloat(getComputedStyle(el).borderRadius) >= word.height / 2),
            choices: pills.length,
          };
        });
        expect(geometry, String(width)).toMatchObject({
          height, sender: true, whole: true, line: true, clear: true, spaced: true, aligned: true, split: true, round: true,
        });
        expect(geometry.choices).toBe(5);
        await p.keyboard.press("Tab");
        for (const button of await place.locator("button:visible").all()) {
          await button.focus();
          expect(await button.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            const row = el.closest(".oh-row-slot")!.getBoundingClientRect();
            return ring > 0 && box.top - ring >= row.top && box.bottom + ring <= row.bottom &&
              box.left - ring >= row.left && box.right + ring <= row.right;
          })).toBe(true);
        }
      }
      const all = await waiting
        .locator(".oh-row-beside .oh-row-place-option")
        .allTextContents();
      expect(all).toHaveLength(5);
      await waiting.locator(".oh-row-beside .oh-row-place-more").click();
      const menu = p.getByRole("menuitem");
      await menu.first().waitFor();
      const items = await menu.allTextContents();
      for (const word of all) expect(items.some((item) => item.includes(word))).toBe(true);
    }, 30000);
  }
  for (const section of ["waiting", "screened", "spam"]) {
    it(`names the result and files each alternative by click and key in ${section}, WebKit ${safari}`, async () => {
      const { p, height } = await visit(safari, section === "waiting" ? "screener" : "screener/" + section);
      await listWidth(p, 540);
      const [original, next] = await ids(p);
      const available = choices.filter((_, i) => destinations[i] !== section);
      const name = section === "waiting" ? "Ohbox" : section === "spam" ? "Spam" : "Screened out";
      expect(await split(p).locator(".oh-row-place-word").textContent()).toBe(name);
      expect(await alternatives(p).allTextContents()).toEqual(words.filter((_, i) => destinations[i] !== section));
      expect(await alternatives(p).first().isVisible()).toBe(await slot(p).evaluate(el => el.hasAttribute("data-open")));
      await slot(p).hover({position:{x:80,y:5}});
      await expect.poll(() => alternatives(p).first().isVisible()).toBe(true);
      await p.mouse.move(0,0);
      await p.keyboard.press("Tab");
      await rows(p).first().locator(".oh-row-open").focus();
      await expect.poll(() => alternatives(p).first().isVisible()).toBe(true);
      await rows(p).first().locator(".oh-row-who").click({ button: "right" });
      await p.getByRole("menuitem").filter({ hasText: "Receipts" }).waitFor({ timeout: 3000 });
      await p.keyboard.press("Escape");
      await p.getByRole("menu").waitFor({ state: "hidden" });
      expect((await ids(p))[0]).toBe(original);
      await split(p).locator(section === "waiting" ? ".oh-row-place-more" : ".oh-row-place-word").click();
      const menu = p.getByRole("menuitem");
      await menu.first().waitFor();
      expect((await menu.allTextContents()).slice(0,available.length).map((v,i)=>v.includes(words[choices.indexOf(available[i]!)]!))).toEqual(available.map(()=>true));
      await menu.filter({hasText:"Receipts"}).click();
      await undo(p).waitFor();
      await expect.poll(() => ids(p)).not.toContain(original);
      await undo(p).click();
      await expect.poll(async () => (await ids(p))[0]).toBe(original);
      for (const key of available) {
        for (const method of ["row", "keyboard"]) {
          await rows(p).first().click({position:{x:80,y:5}});
          await expect.poll(() => p.locator(".pl-scroll .oh-row[data-cursor]").getAttribute("data-id")).toBe(original);
          if (method === "keyboard") for (const step of chord(key)) await p.keyboard.press(step);
          else {
            await slot(p).hover({position:{x:80,y:5}});
            const button = alternatives(p).filter({ hasText: words[choices.indexOf(key)] });
            // Widen the list for direct presses that usually live in the menu.
            if (!(await button.isVisible())) {
              await listWidth(p, 760);
              await button.waitFor();
            }
            expect(await button.textContent()).toBe(words[choices.indexOf(key)]);
            const box=(await button.boundingBox())!;
            const rect=(await rows(p).first().boundingBox())!;
            expect(rect.height).toBe(height);
            expect(box.x).toBeGreaterThanOrEqual(rect.x);
            expect(box.y+box.height).toBeLessThanOrEqual(rect.y+height+1);
            await button.click();
          }
          await undo(p).waitFor();
          expect(await p.locator(".fr-report .oh-report:not([data-leaving])").last().textContent()).toMatch(reports[choices.indexOf(key)]!);
          await expect.poll(() => ids(p)).not.toContain(original);
          if (next) expect(await p.locator(".pl-scroll .oh-row[data-cursor]").getAttribute("data-id")).toBe(next);
          if (method === "keyboard") await p.keyboard.press("z");
          else await undo(p).click();
          await expect.poll(async () => (await ids(p))[0]).toBe(original);
        }
      }
    }, 90000);
  }
  it(`takes Spam that waited for a word into Apply all, and one Undo brings every row back, WebKit ${safari}`, async ()=>{
    const {p}=await visit(safari,"screener",1280,"hold&suspect");
    const held=rows(p).nth(1).locator("..").locator(".oh-row-beside");
    expect(await held.locator(".oh-row-place-word").textContent()).toBe("Spam");
    const waiting=await ids(p);
    const stated=await p.locator(".pl-scroll .oh-row-beside .oh-row-place-word").allTextContents();
    expect(stated.length).toBe(waiting.length);
    await p.getByRole("button",{name:"Apply "+stated.length,exact:true}).click();
    await expect.poll(()=>ids(p)).toEqual([]);
    const report=await p.locator(".fr-report .oh-report:not([data-leaving])").last().textContent();
    for(const word of new Set(stated)){
      const count=stated.filter(value=>value===word).length;
      expect(report).toContain(word==="Screen out"?count+" screened out":count+" to "+word);
    }
    await undo(p).click();
    await expect.poll(()=>ids(p)).toEqual(waiting);
  },30000);
  it(`labels the uncertain result and all five actions in German, WebKit ${safari}`,async()=>{
    const {p}=await visit(safari,"screener",1280,"hold&de");
    const held=rows(p).nth(1).locator("..").locator(".oh-row-beside");
    expect(await held.locator(".oh-row-place-word").textContent()).toBe("KI: unsicher");
    await rows(p).nth(1).locator("..").hover({position:{x:80,y:5}});
    const pills=held.locator(".oh-row-place-options button");
    expect(await pills.allTextContents()).toEqual(["Ohbox","News","Belege","Aussortieren","Spam"]);
    const visible = held.locator(".oh-row-place-options button:visible");
    await visible.nth(1).waitFor();
    const spacing = await visible.evaluateAll(buttons => {
      const gap = parseFloat(getComputedStyle(buttons[0]!).getPropertyValue("--s2"));
      const boxes = buttons.map(button => button.getBoundingClientRect());
      return boxes.length >= 2 && gap > 0 && boxes.slice(1).every((box, i) => box.left - boxes[i]!.right >= gap);
    });
    expect(spacing).toBe(true);
    for (const pill of await visible.all()) await pill.click({ trial: true });
    await held.locator(".oh-row-place-word").click();
    const menu = p.getByRole("menuitem");
    for (const word of await pills.allTextContents()) {
      await menu.filter({ hasText: word }).first().click({ trial: true });
    }
    await p.keyboard.press("Escape");
    await p.getByRole("menu").waitFor({ state: "hidden" });
    // A wider list has room for all five choices on the row itself.
    await listWidth(p, 540);
    await rows(p).nth(1).locator("..").hover({ position: { x: 80, y: 5 } });
    for(const pill of await pills.all())await pill.click({trial:true});
  },30000);
  it.each([360, 390, 412])(`taps, chooses and swipes at %i and keeps the accepted result after reload, WebKit ${safari}`, async width => {
    const { p,height } = await visit(safari, "screener", width);
    const [first] = await ids(p);
    const caret=split(p).locator(".oh-row-place-more");
    const main=split(p).locator(".oh-row-place-word");
    expect(await caret.isVisible()).toBe(true);
    for(const target of [main,caret]){
      const box=(await target.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x+box.width).toBeLessThanOrEqual(width);
    }
    expect(await main.textContent()).toBe("Ohbox");
    const sender = rows(p).first().locator(".oh-row-who");
    const touch = { pointerType: "touch", isPrimary: true, pointerId: 1, clientX: 80, clientY: 150 };
    await sender.dispatchEvent("pointerdown", touch);
    await p.waitForTimeout(600);
    await sender.dispatchEvent("pointerup", touch);
    // A finger's click counts one press; the synthetic default of none reads as a key's.
    await sender.dispatchEvent("click", { detail: 1 });
    // A held press ticks the row, as in every list; its places stay with the row's own button.
    const clear=p.getByRole("button",{name:/^1 selected/});
    await clear.waitFor({ timeout: 3000 });
    expect(await p.getByRole("menuitem").count()).toBe(0);
    await clear.tap();
    await clear.waitFor({ state: "hidden" });
    expect((await ids(p))[0]).toBe(first);
    await caret.tap();
    const sheet=p.getByRole("menuitem");
    await sheet.first().waitFor();
    expect(await sheet.count()).toBe(5);
    for(const [index,word] of words.entries())expect(await sheet.nth(index).textContent()).toContain(word);
    await sheet.nth(1).tap();
    await undo(p).waitFor();
    await expect.poll(() => ids(p)).not.toContain(first);
    await undo(p).tap();
    await expect.poll(async () => (await ids(p))[0]).toBe(first);
    await swipe(p,105);
    await undo(p).waitFor();
    await expect.poll(() => ids(p)).not.toContain(first);
    await undo(p).tap();
    await expect.poll(async () => (await ids(p))[0]).toBe(first);
    const tray = await swipe(p);
    await tray.first().waitFor();
    expect(await rows(p).first().evaluate(el => (el as HTMLElement).offsetHeight)).toBe(height);
    // What is seen: each choice also holds the sentence a screen reader hears, in a hidden node.
    expect(await tray.allInnerTexts()).toEqual(words);
    expect(await tray.and(p.locator("[data-suggested]")).allInnerTexts()).toEqual(["Ohbox"]);
    const sizes = await tray.evaluateAll(nodes => nodes.map(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth;
    }));
    expect(sizes).toEqual([true,true,true,true,true]);
    await tray.last().tap();
    await undo(p).waitFor();
    await expect.poll(() => ids(p)).not.toContain(first);
    await undo(p).tap();
    await expect.poll(async () => (await ids(p))[0]).toBe(first);
    await main.tap();
    await undo(p).waitFor();
    await expect.poll(() => ids(p)).not.toContain(first);
    await p.waitForFunction(() => JSON.parse(sessionStorage.getItem("filed") ?? "[]").some((w: {kind:string;dest?:string}) => w.kind === "screener_decide" && w.dest === "ohbox"), undefined, { timeout: 18000 });
    await p.reload();
    await rows(p).first().waitFor();
    expect(await ids(p)).not.toContain(first);
  },60000);
}

it.each(["en", "de"])("leaves the hovered sender reachable in %s", async (locale) => {
  const { p } = await visit(false, "screener", 1280, locale === "de" ? "de" : "");
  const row = rows(p).nth(1);
  const waiting = row.locator("..");
  await waiting.hover({ position: { x: 80, y: 5 } });
  const actions = waiting.locator(".oh-row-beside .oh-row-place button:visible");
  await actions.first().waitFor();
  for (const button of await actions.all()) await button.click({ trial: true });
  for (const selector of [".oh-row-who", ".oh-row-address"]) {
    const target = row.locator(selector);
    const box = (await target.boundingBox())!;
    expect(box.width).toBeGreaterThan(0);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    expect(await row.evaluate((el, point) =>
      el.contains(document.elementFromPoint(point.x, point.y)), { x, y },
    )).toBe(true);
    await p.mouse.click(x, y);
    expect(await row.getAttribute("data-open")).not.toBeNull();
    await rows(p).first().locator(".oh-row-subject").click();
  }
});

const circle = (p: Page, index: number) => rows(p).nth(index).locator("..").locator(".oh-selection-circle");
const pickedRows = (p: Page) => rows(p).evaluateAll(els =>
  els.flatMap((el, i) => el.hasAttribute("data-picked") ? [i] : []),
);

it.each([[0, 2], [2, 0]])("extends selection from open sender %i to %i", async (from, to) => {
  const { p } = await visit(false, "screener", 1280, "de");
  await rows(p).nth(from).locator(".oh-row-subject").click();
  expect(await rows(p).nth(from).getAttribute("data-open")).not.toBeNull();
  await circle(p, to).click({ modifiers: ["Shift"] });
  expect(await pickedRows(p)).toEqual([0, 1, 2]);
});

it("keeps an explicit pick as the start of the range", async () => {
  const { p } = await visit(false, "screener");
  await rows(p).nth(0).locator(".oh-row-subject").click();
  await circle(p, 1).click();
  await circle(p, 2).click({ modifiers: ["Shift"] });
  expect(await pickedRows(p)).toEqual([1, 2]);
});

it("picks just the endpoint when no sender is open", async () => {
  const { p } = await visit(false, "screener", 390);
  expect(await p.locator(".pl-scroll .oh-row[data-open]").count()).toBe(0);
  await circle(p, 2).click({ modifiers: ["Shift"] });
  expect(await pickedRows(p)).toEqual([2]);
});

for (const language of ["en", "de"]) {
  it.each([900, 950, 1024, 1280, 1440, 390])(
    `keeps the waiting sender together and files a readable subject in one click in ${language} at %i`,
    async (width) => {
      const touch = width === 390 || width === 900;
      const { p, height } = await visit(false, "screener", width, language + "&longSubject" + (width === 900 ? "&fold" : ""));
      const [original] = await ids(p);
      const accept = split(p).locator(".oh-row-place-word");
      const check = async () => {
        const layout = await rows(p).first().evaluate((el) => {
          const rect = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
          const name = rect(".oh-row-who");
          const address = rect(".oh-row-address-words");
          const subject = el.querySelector(".oh-row-subject")!;
          const line = subject.getBoundingClientRect();
          const range = document.createRange();
          range.setStart(subject.firstChild!, 0);
          range.setEnd(subject.firstChild!, 24);
          const canvas = document.createElement("canvas").getContext("2d")!;
          canvas.font = getComputedStyle(subject).font;
          const first = Math.min(...[...el.parentElement!.querySelectorAll(".oh-row-beside button")]
            .filter(button => getComputedStyle(button).visibility === "visible" && button.getClientRects().length)
            .map(button => button.getBoundingClientRect()).filter(box => box.bottom > line.top).map(box => box.left));
          return {
            sender: name.width > 0 && address.width > 0 && name.right <= address.left,
            offset: Math.abs(name.top + name.height / 2 - address.top - address.height / 2),
            separate: Math.max(name.bottom, address.bottom) <= line.top && line.bottom <= el.getBoundingClientRect().bottom,
            room: Math.min(first - line.left, subject.clientWidth) - range.getBoundingClientRect().width - canvas.measureText("…").width,
          };
        });
        expect(layout.sender).toBe(true);
        expect(layout.offset).toBeLessThanOrEqual(3);
        expect(layout.separate).toBe(true);
        if (width >= 900) expect(layout.room).toBeGreaterThanOrEqual(0);
        expect((await slot(p).boundingBox())!.height).toBe(height);
      };
      await check();
      if (!touch) {
        const before = await accept.boundingBox();
        await slot(p).hover({ position: { x: 80, y: 6 } });
        await check();
        expect(await accept.boundingBox()).toEqual(before);
        if (width === 1440) {
          await listWidth(p, 950);
          await expect.poll(async () => (await slot(p).boundingBox())!.width).toBeGreaterThan(900);
          await expect.poll(() => split(p).locator(".oh-row-place-option:visible").count()).toBeGreaterThan(0);
          await check();
        }
        await accept.click();
      } else await accept.tap();
      await expect.poll(() => ids(p)).not.toContain(original);
    }, 30000,
  );
}

it.each(["plain", "designed"])("scrolls to the last paragraph of a %s waiting letter outside the local window", async (kind) => {
  const { p } = await visit(false, "screener", 1280, "letter=" + kind);
  const article = p.locator(".sc-held-letters article").first();
  await article.getByText("Notes from the meeting", { exact: true }).waitFor();
  const end = "End of the minutes.";
  const last = kind === "designed" ? article.frameLocator("iframe").getByText(end) : article.getByText(end);
  await last.waitFor();
  const column = p.locator("[data-reading-scroll]").filter({ has: article });
  const bottom = (await column.boundingBox())!;
  expect((await last.boundingBox())!.y).toBeGreaterThan(bottom.y + bottom.height);
  await last.scrollIntoViewIfNeeded();
  const line = (await last.boundingBox())!;
  expect(line.y).toBeGreaterThanOrEqual(bottom.y);
  expect(line.y + line.height).toBeLessThanOrEqual(bottom.y + bottom.height + 1);
  await article.getByText("agenda.pdf", { exact: true }).first().waitFor();
}, 15000);

it("offers the mail server copy when storage holds only a preview", async () => {
  const { p } = await visit(false, "screener", 1280, "letter=emptied");
  const article = p.locator(".sc-held-letters article").first();
  await article.getByText("Notes from the meeting", { exact: true }).waitFor();
  const load = article.getByRole("button", { name: "Load it now" });
  await load.waitFor();
  expect(await article.textContent()).not.toContain("Here are the notes from the meet");
  await load.click();
  await article.getByText("The complete minutes.").waitFor();
}, 15000);

it("retries a failed read outside the local window without filing the sender", async () => {
  const { p } = await visit(false, "screener", 1280, "letter=retry");
  const article = p.locator(".sc-held-letters article").first();
  await article.getByText("Notes from the meeting", { exact: true }).waitFor();
  const waiting = await ids(p);
  await article.getByRole("button", { name: "Retry" }).click();
  await article.getByText("End of the minutes.").waitFor();
  expect(await ids(p)).toEqual(waiting);
}, 15000);

it("shows the sender before pointing at a Screener row when there is room for the name", async () => {
  const { p } = await visit(false, "screener", 1440, "letter=designed");
  const widths = await rows(p).locator(".oh-row-who").evaluateAll(names =>
    names.map(name => {
      const room = name.closest(".oh-row-first")!.querySelector(".oh-row-room")!.clientWidth;
      return { drawn: name.clientWidth, needed: name.scrollWidth, room };
    }),
  );
  const fitting = widths.filter(({ drawn, needed, room }) => drawn + room >= needed);
  expect(fitting.length).toBeGreaterThan(0);
  for (const { drawn, needed } of fitting) expect(drawn).toBeGreaterThanOrEqual(needed);
});

it("lets a click reach the Screener menu where it crosses the column divider", async () => {
  const { p } = await visit(false, "screener", 1440, "letter=designed");
  // Match the web shell's default face, which puts the list on its own sheet.
  await p.evaluate(() => { document.documentElement.dataset.face = "paper"; });
  await split(p).locator(".oh-row-place-word").click();
  const news = p.getByRole("menuitem").filter({ hasText: "News" }).first();
  await news.waitFor();
  // Probe the menu once its fade in has finished. On the fade's first frame, at opacity 0, Chromium hit-tests the
  // column handle above the item; from the next frame the item is on top.
  await news.evaluate((el) =>
    Promise.all(el.closest(".oh-menu")!.getAnimations().map((a) => a.finished.catch(() => undefined))));
  const divider = await p.locator('.oh-columnhandle[data-column="list"]').boundingBox();
  const item = await news.boundingBox();
  const x = divider!.x + divider!.width / 2;
  expect(x).toBeGreaterThan(item!.x);
  expect(x).toBeLessThan(item!.x + item!.width);
  const y = item!.y + item!.height / 2;
  expect(await news.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y })).toBe(true);
  await p.mouse.click(x, y);
  await expect.poll(() => undo(p).isVisible()).toBe(true);
});

it("puts the reason for review inside the suggestion panel", async () => {
  const { p } = await visit(false, "screener", 1280, "hold");
  await rows(p).nth(1).click({position:{x:65,y:8}});
  await p.getByText("Needs you", {exact:true}).waitFor();
  expect(await p.locator(".sc-suggestion").allTextContents()).toEqual([expect.stringMatching(/Needs you.+/u)]);
});

it("keeps the place's back no wider than its button under a finger", async () => {
  const { p } = await visit(false, "screener", 390, "hold");
  await rows(p).first().waitFor();
  const faces = await p.locator(".oh-row-place[data-two]").evaluateAll((all) =>
    all.map((el) => [parseFloat(getComputedStyle(el, "::before").width), el.getBoundingClientRect().width]));
  expect(faces.length).toBeGreaterThan(0);
  for (const [back, button] of faces) expect(back).toBeLessThanOrEqual(button! + 1);
});

it("keeps all five named choices beside the sender in a narrow list", async () => {
  const { p } = await visit(false, "screener", 1280, "hold");
  await listWidth(p, 365);
  const row = rows(p).nth(1).locator("..");
  await row.hover({position:{x:75,y:8}});
  const buttons = row.locator(".oh-row-place-options button:visible");
  await buttons.first().waitFor();
  expect(await buttons.allTextContents()).toEqual(words);
  expect(await buttons.locator(".oh-icon:visible").count()).toBe(5);
  expect(await buttons.evaluateAll(all => all.every(el => el.getAttribute("aria-label") === el.getAttribute("data-tip") && el.hasAttribute("data-tip")))).toBe(true);
  await rows(p).nth(1).click({position:{x:65,y:8}});
  await p.mouse.move(0,0);
  expect(await buttons.count()).toBe(5);
  await listWidth(p, 720);
  await expect.poll(() => buttons.locator(".oh-icon:visible").count()).toBe(0);
  expect(await buttons.allTextContents()).toEqual(words);
});
