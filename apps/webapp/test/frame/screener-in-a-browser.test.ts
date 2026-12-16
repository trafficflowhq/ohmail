import { chromium, webkit, type Browser, type Page } from "@playwright/test";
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
  webkitBrowser = await webkit.launch();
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
  const touch = width < 500;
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
  const standard = page.locator(".fr-list .oh-row[data-listing]").first();
  await standard.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const standardHeight = await standard.evaluate(el => (el as HTMLElement).offsetHeight);
  await page.goto(`${origin}/demo?list=screener&${options}#/${at}`);
  await page.locator(".fr-frame").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.locator(".sc-scroll .oh-row[data-listing]").first().waitFor();
  // The two stacked contacts take one standard phone row. The subject and two gaps follow.
  const height = touch ? standardHeight + 26 : standardHeight;
  if (touch) {
    const layout = await rows(page).first().evaluate((row) => {
      const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      const name = box("button.oh-row-contact-name");
      const address = box("button.oh-row-address");
      const subject = box(".oh-row-subject");
      return {
        name: name.height,
        address: address.height,
        contacts: name.height + address.height,
        separate: name.bottom <= address.top && address.bottom <= subject.top,
        inside: name.top >= row.getBoundingClientRect().top && subject.bottom <= row.getBoundingClientRect().bottom,
      };
    });
    expect(layout).toEqual({ name: 44, address: 44, contacts: standardHeight, separate: true, inside: true });
  }
  expect(await rows(page).first().evaluate(el => (el as HTMLElement).offsetHeight)).toBe(height);
  return { p:page, height };
}
const choices = ["o", "r", "c", "n", "x"];
const destinations = ["ohbox", "reads", "receipts", "screened", "spam"];
const reports = [/Ohbox/i, /News/i, /Receipts/i, /screened out/i, /spam/i];
const rows = (p: Page) => p.locator(".sc-scroll .oh-row[data-listing]");
const words = ["Ohbox","News","Receipts","Screen out","Spam"];
const slot = (p: Page) => rows(p).first().locator("..");
async function swipe(p: Page, distance = 210) {
  await rows(p).first().evaluate((row,dx)=>{
    const rect = row.getBoundingClientRect();
    for(const [type,offset] of [["pointerdown",0],["pointermove",30],["pointermove",dx],["pointerup",dx]] as const){
      row.dispatchEvent(new PointerEvent(type,{pointerType:"touch",pointerId:2,bubbles:true,clientX:rect.left+45+offset,clientY:rect.top+30}));
    }
  },distance);
  return slot(p).locator(".oh-row-tray-button");
}
const undo = (p: Page) => p.getByRole("button", { name: "Undo", exact: true }).first();
const ids = (p: Page) => rows(p).evaluateAll(els => els.map(el => el.getAttribute("data-id")));

const split = (p: Page) => slot(p).locator(".oh-row-beside .oh-row-place");
const alternatives = (p: Page) => split(p).locator(".oh-row-place-options button");

for (const safari of [false, true]) {
  for (const section of ["waiting", "screened", "spam"]) {
    it(`names the result and files each alternative by click and key in ${section}, WebKit ${safari}`, async () => {
      const { p, height } = await visit(safari, section === "waiting" ? "screener" : "screener/" + section);
      const [original, next] = await ids(p);
      const available = choices.filter((_, i) => destinations[i] !== section);
      const name = section === "waiting" ? "Ohbox" : section === "spam" ? "Spam" : "Screened out";
      expect(await split(p).locator(".oh-row-place-word").textContent()).toBe(name);
      expect(await alternatives(p).count()).toBe(4);
      expect(await alternatives(p).first().isVisible()).toBe(false);
      await slot(p).hover({position:{x:80,y:5}});
      expect(await alternatives(p).first().isVisible()).toBe(true);
      await p.mouse.move(0,0);
      await p.keyboard.press("Tab");
      await rows(p).first().locator(".oh-row-open").focus();
      expect(await alternatives(p).first().isVisible()).toBe(true);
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
          await expect.poll(() => p.locator(".sc-scroll .oh-row[data-cursor]").getAttribute("data-id")).toBe(original);
          if (method === "keyboard") await p.keyboard.press(key);
          else {
            await slot(p).hover({position:{x:80,y:5}});
            const button = split(p).locator(`[aria-keyshortcuts="${key}"]`);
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
          if (next) expect(await p.locator(".sc-scroll .oh-row[data-cursor]").getAttribute("data-id")).toBe(next);
          if (method === "keyboard") await p.keyboard.press("z");
          else await undo(p).click();
          await expect.poll(async () => (await ids(p))[0]).toBe(original);
        }
      }
    }, 90000);
  }
  it(`leaves unconfirmed Spam out of Apply, WebKit ${safari}`, async ()=>{
    const {p}=await visit(safari,"screener",1280,"hold&suspect");
    const held=rows(p).nth(1).locator("..").locator(".oh-row-beside");
    expect(await held.locator(".oh-row-place-word").textContent()).toBe("AI: Spam? Confirm");
    const stated=await p.locator(".sc-scroll .oh-row-beside .oh-row-place-word[data-kind=fill]").allTextContents();
    expect(stated.length).toBeGreaterThan(0);
    const waiting=await ids(p);
    expect(stated.length).toBe(waiting.length-1);
    await p.getByRole("button",{name:"Apply "+stated.length,exact:true}).click();
    await expect.poll(()=>ids(p)).toEqual([waiting[1]]);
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
    expect(await tray.allTextContents()).toEqual(words);
    expect(await tray.and(p.locator("[data-suggested]")).allTextContents()).toEqual(["Ohbox"]);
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
