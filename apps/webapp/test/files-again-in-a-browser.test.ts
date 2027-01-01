/**
 * THE NETWORK CHANGES WHILE A PAGE OPENS, and the files its document names break off. In a real browser, because only
 * there a stylesheet holds the scripts behind it back: by the time the page's first line runs, files have already failed
 * and nobody heard it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, webkit, type Browser } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildFilesScript } from "../app/(product)/files-again";

let browser: Browser;
let server: Server | undefined;

afterEach(() => { server?.closeAllConnections(); server?.close(); });

const NEVER = Infinity;
const STYLES = ["first.css", "second.css"];
const PARTS = ["one.js", "two.js", "three.js"];
/** A part the document only fetches ahead: code asks for it later. */
const AHEAD = "ahead.js";
const files: Record<string, string> = {
  "first.css": "body{color:rgb(1,1,1);outline-color:rgb(1,1,1)}",
  "second.css": "body{color:rgb(2,2,2)}",
  // What a part of the build does when it runs, and what the module loader does with one it has already.
  ...Object.fromEntries([...PARTS, AHEAD].map((name) => [name, `(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([["${name}"]])`])),
  "loader.js": `window.loaders=(window.loaders||0)+1;`,
};

/** A page like ours. `breaks` is how many times a file breaks off, NEVER one the server cannot give; the second sheet
    keeps the scripts back for a while. `late` is refused once, long after the page stands. */
async function open(breaks: (name: string) => number, late?: string) {
  const asked = new Map<string, number>();
  const at = (name: string) => `/_next/static/${name}`;
  const page = `<!doctype html><html><head>
    ${["loader.js", AHEAD].map((name) => `<link rel="preload" as="script" href="${at(name)}">`).join("")}
    ${STYLES.map((name) => `<link rel="stylesheet" href="${at(name)}" data-precedence="next">`).join("")}
    ${PARTS.map((name) => `<script src="${at(name)}" async></script>`).join("")}
    <script>${buildFilesScript()}</script></head>
    <body>words<script src="${at("loader.js")}" async></script></body></html>`;
  server = createServer((request, response) => {
    const name = request.url!.split("?")[0]!.split("/").pop()!;
    if (!(name in files)) return void response.setHeader("content-type", "text/html").end(name ? "" : page);
    const times = (asked.get(name) ?? 0) + 1;
    asked.set(name, times);
    response.setHeader("content-type", name.endsWith(".css") ? "text/css" : "text/javascript");
    setTimeout(() => {
      if (breaks(name) === NEVER || (name === late && times === 1)) response.writeHead(503).end();
      else if (times <= breaks(name)) request.socket.destroy();
      else response.end(files[name]);
    }, name === late ? 1200 : name === "second.css" ? 400 : 0);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const tab = await browser.newPage();
  await tab.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { waitUntil: "commit" });
  const now = () => tab.evaluate(() => {
    const body = document.body && getComputedStyle(document.body);
    const seen = window as { webpackChunk_N_E?: string[][][]; loaders?: number };
    return {
      colors: body ? [body.color, body.outlineColor] : [],
      parts: [...new Set((seen.webpackChunk_N_E ?? []).map(([ids]) => ids![0]))].sort(),
      loaders: seen.loaders ?? 0,
    };
  });
  return { tab, asked, now };
}
const whole = { colors: ["rgb(2, 2, 2)", "rgb(1, 1, 1)"], parts: [...PARTS].sort(), loaders: 1 };
const wholeAgain = { ...whole, parts: [...PARTS, AHEAD].sort() };

describe.each([["Chromium", chromium], ["Safari's engine", webkit]] as const)("in %s", (_name, engine) => {
beforeAll(async () => { browser = await engine.launch(); }, 60_000);
afterAll(() => browser?.close());

it("a page whose every file broke off stands there whole", async () => {
  const { now } = await open(() => 2);
  await expect.poll(now, { timeout: 10_000 }).toEqual(wholeAgain);
}, 30_000);

it("a page that lost one program file before its first line ran gets that one too", async () => {
  const { now } = await open((name) => (name === "two.js" ? 1 : 0));
  await expect.poll(now, { timeout: 10_000 }).toMatchObject({ colors: whole.colors, loaders: 1, parts: expect.arrayContaining(PARTS) });
}, 30_000);

it("a page whose files all arrived asks for none of them twice", async () => {
  const { tab, asked, now } = await open(() => 0);
  await expect.poll(now, { timeout: 10_000 }).toEqual(whole);
  await tab.waitForTimeout(600);
  expect([...asked].filter(([, times]) => times > 1)).toEqual([]);
}, 30_000);

it("a part fetched ahead that breaks off when the page stands already is brought", async () => {
  const { now } = await open(() => 0, AHEAD);
  await expect.poll(now, { timeout: 10_000 }).toEqual(whole);
  await expect.poll(now, { timeout: 10_000 }).toEqual(wholeAgain);
}, 30_000);

it("a part the code has fetched by itself is not brought once more when its first request is given up", async () => {
  const { tab, asked, now } = await open(() => 0);
  await expect.poll(now, { timeout: 10_000 }).toEqual(whole);
  await tab.evaluate(async (name) => {
    const link = document.querySelector<HTMLLinkElement>(`link[href*="${name}"]`)!;
    const script = Object.assign(document.createElement("script"), { src: link.href });
    await new Promise((resolve) => { script.onload = resolve; document.head.append(script); });
    link.dispatchEvent(new Event("error"));
  }, AHEAD);
  const before = asked.get(AHEAD);
  await tab.waitForTimeout(1200);
  expect(asked.get(AHEAD)).toBe(before);
  expect(await now()).toEqual(wholeAgain);
}, 30_000);

it("one that never comes is asked for four times, and whoever waits for it is told once", async () => {
  const { tab, asked, now } = await open((name) => (name === "loader.js" ? NEVER : 0));
  await tab.waitForSelector('script[src*="loader.js"]', { state: "attached" });
  await tab.evaluate(() => {
    const told: string[] = ((window as { told?: string[] }).told = []);
    const script = document.querySelector<HTMLScriptElement>('script[src*="loader.js"]')!;
    script.onload = script.onerror = (event) => told.push((event as Event).type);
  });
  await expect.poll(() => tab.evaluate(() => (window as { told?: string[] }).told), { timeout: 15_000 }).toEqual(["error"]);
  // A browser that looks for the file ahead by itself may ask once more.
  expect(asked.get("loader.js")).toBeGreaterThanOrEqual(4);
  expect(asked.get("loader.js")).toBeLessThanOrEqual(5);
  expect((await now()).loaders).toBe(0);
}, 40_000);
});
