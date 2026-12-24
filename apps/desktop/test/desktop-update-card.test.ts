import { join } from "node:path";
import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

const fixture = `
import { createRoot } from "react-dom/client";
import { Rail, RailFoot } from "@ohmail/ui/mail";
import { createNoticeStore } from "./packages/app/src/frame/notice-store.ts";
import { NoticeHost } from "./packages/app/src/frame/NoticeHost.tsx";
import { updateNotice } from "./packages/app/src/mail/ground/update-notice.ts";
import { TextProvider } from "./packages/app/src/text/index.ts";
import { currentUpdateOffer, holdForRestart, subscribeUpdateOffer } from "@ohmail/app-logic/doors/app-update";
import { startUpdateCadence } from "./apps/desktop/src/update-cadence.ts";

import en from "./packages/app/messages/frame.en.json";
import de from "./packages/app/messages/frame.de.json";
import "./packages/tokens/src/design/tokens.css";
import "./packages/tokens/src/design/fonts.css";
import "./packages/tokens/src/tokens.css";
import "./packages/tokens/src/faces.css";
import "./packages/tokens/src/mono.css";
import "./packages/app/src/frame/placement.css";
import "./packages/app/src/frame/seam.generated.css";

const store = createNoticeStore();
const wordsOf = (key, words) => (messages.update[key] = words);
const locale = document.documentElement.lang;
const messages = locale === "de" ? de : en;
const t = (key, vars = {}) => messages.update[key].replace(/\\{(\\w+)\\}/g, (_, name) => vars[name]);
const post = (offer) => store.post("mail", offer ? [updateNotice(t, offer, null)] : []);
subscribeUpdateOffer(post);
post(currentUpdateOffer());

let read = null;
const callbacks = [];
const events = new Map();
window.wordsOf = wordsOf;
window.actions = [];
window.restarts = [];
window.nativeReady = false;
window.watchDraft = () => holdForRestart(async () => window.restarts.push("saved"));
window.__TAURI_INTERNALS__ = {
  invoke: async (command, args) => {
    if (command === "plugin:event|listen") events.set(args.event, callbacks[args.handler]);
    if (command === "update_state") return read;
    if (command === "update_press") {
      window.actions.push(command);
      if (window.nativeReady && args?.restart !== false) window.restarts.push("restart");
    }
  },
  transformCallback: (callback) => callbacks.push(callback) - 1,
};
startUpdateCadence({ every: 1000 });
window.report = (shape) => {
  read = {
    version: "2.1.11",
    offered: "2.1.12",
    lastResult: "offered",
    lastCheckedAt: Date.now(),
    installKind: "appimage",
    ...shape,
  };
  events.get("updater://state")({ payload: read });
};

createRoot(document.getElementById("root")).render(
  <TextProvider locale={locale} messages={messages}>
    <Rail groups={[]} foot={
      <RailFoot notice={<div className="fr-railnotice"><NoticeHost store={store} place="rail" /></div>}
        pull={{ label: locale === "de" ? "Neue E-Mails abrufen" : "Pull new mail" }} />
    } />
  </TextProvider>,
);
`;

let browser: Browser;
let page: Page;
let css: string;
let js: string;

beforeAll(async () => {
  const result = await build({
    stdin: { contents: fixture, loader: "tsx", resolveDir: process.cwd() },
    outdir: "out",
    write: false,
    bundle: true,
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff2": "dataurl", ".svg": "text" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  css = result.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  js = result.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  browser = await chromium.launch();
});

beforeEach(async () => {
  page = await browser.newPage({ viewport: { width: 440, height: 250 } });
});
afterEach(async () => page?.close());
afterAll(async () => browser?.close());

async function open(locale = "en", face = "mono", scheme = "light", width = "var(--rail)") {
  await page.setContent(`<!doctype html><html lang="${locale}" data-device="desktop" data-face="${face}" data-scheme="${scheme}">
    <style>${css}</style><body class="today oh-root"><main id="root" style="width:${width}; margin:24px"></main></body>`);
  await page.addScriptTag({ content: js });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function report(shape: Record<string, unknown>) {
  await page.evaluate(async (value) => {
    (window as unknown as { report(report: unknown): void }).report(value);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, shape);
}

async function actionCount(): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { actions: string[] }).actions.filter((action) => action === "update_press")
        .length,
  );
}

async function capture(name: string) {
  const directory = process.env.DESKTOP_UPDATE_CARD_CAPTURES;
  if (directory) await page.locator("#root").screenshot({ path: join(directory, `${name}.png`) });
}

it("downloads an available update with byte progress, then restarts on request", async () => {
  await open();
  await report({ state: "available", canCheck: true });
  const update = page.getByRole("button", { name: "Update", exact: true });
  await update.waitFor({ timeout: 2000 });
  await capture("available");
  await page.getByRole("button", { name: "Later", exact: true }).click();
  await report({ state: "available", canCheck: true });
  await expect.poll(() => update.count()).toBe(0);
  expect(await actionCount()).toBe(0);

  await page.goto("about:blank");
  await open();
  await report({ state: "available", canCheck: true });
  await update.click({ timeout: 2000 });
  await expect.poll(actionCount).toBe(1);

  await report({ state: "checking", pressedAt: 5 });
  const bar = page.getByRole("progressbar");
  await bar.waitFor({ timeout: 2000 });
  expect(await bar.getAttribute("aria-valuenow")).toBeNull();

  await report({ state: "downloading", downloaded: 12, total: 48 });
  await expect.poll(() => bar.getAttribute("aria-valuenow")).toBe("25");
  await report({ state: "downloading", downloaded: 36, total: 48 });
  await expect.poll(() => bar.getAttribute("aria-valuenow")).toBe("75");
  expect(
    await bar
      .locator("span")
      .evaluate(
        (fill) => fill.getBoundingClientRect().width / fill.parentElement!.getBoundingClientRect().width,
      ),
  ).toBeCloseTo(0.75);
  await page.getByText("75%", { exact: true }).waitFor();
  await capture("progress");

  await report({ state: "ready", canInstall: true });
  await page.getByRole("button", { name: "Restart to update", exact: true }).click();
  await expect.poll(actionCount).toBe(2);
  expect(await bar.count()).toBe(0);
});

it("shows a plain download failure and retries from the card", async () => {
  await open();
  await report({ state: "downloading", downloaded: 1 });
  const bar = page.getByRole("progressbar");
  await bar.waitFor({ timeout: 1000 });
  expect(await bar.getAttribute("aria-valuenow")).toBeNull();

  await report({
    state: "failed",
    canCheck: true,
    lastResult: "failed",
    pressedAt: 5,
    downloadFailed: true,
    error: "Network stack detail",
  });
  const card = page.getByRole("status");
  expect(await card.innerText()).toContain("The download failed");
  expect(await card.innerText()).not.toContain("Network stack detail");
  await card.getByRole("button", { name: "Retry" }).click();
  await expect.poll(actionCount).toBe(1);
  await report({ state: "downloading", downloaded: 4, total: 8 });
  await expect.poll(() => bar.getAttribute("aria-valuenow")).toBe("50");
});

it("keeps the ready card within two compact rows at the default sidebar width", async () => {
  await open("de");
  await report({ state: "ready", canInstall: true });
  const card = page.getByRole("status");
  await card.waitFor();
  await capture(process.env.DESKTOP_UPDATE_CARD_CAPTURE_PHASE ?? "after");
  expect((await page.locator("#root").boundingBox())?.width).toBe(224);
  expect((await card.boundingBox())?.height).toBeLessThanOrEqual(54);
  expect(await card.evaluate((element) => element.scrollWidth)).toBe(
    await card.evaluate((element) => element.clientWidth),
  );
});

it("keeps a stale Update click from restarting and saves the draft on explicit Restart", async () => {
  await open();
  await report({ state: "available", canCheck: true });
  await page.evaluate(() => {
    const shell = window as unknown as { nativeReady: boolean; watchDraft(): void };
    shell.nativeReady = true;
    shell.watchDraft();
  });

  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect.poll(actionCount).toBe(1);
  const restarts = () => page.evaluate(() => (window as unknown as { restarts: string[] }).restarts);
  expect(await restarts()).toEqual([]);

  await report({ state: "ready", canInstall: true });
  await page.getByRole("button", { name: "Restart to update", exact: true }).click();
  await expect.poll(restarts).toEqual(["saved", "restart"]);
});

/** The card as the eye reads it: the room at its four edges, the edges its words stand on, and what does not fit. */
async function measure() {
  return page.getByRole("status").evaluate((card) => {
    const box = card.getBoundingClientRect();
    const words = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect();
    };
    const title = card.querySelector("b")!;
    /* The sentence takes the lines it wraps to and no more: a long German failure sentence stands
       two lines high at a narrow rail, and the card grows by exactly that line. The title is a
       block with a single rect, so its lines are counted on the words inside it. */
    const titleWords = document.createRange();
    titleWords.selectNodeContents(title);
    const titleLines = titleWords.getClientRects().length;
    const titleLine = title.getBoundingClientRect().height / titleLines;
    const buttons = [...card.querySelectorAll("button")];
    const quiet = (button: Element) => button.getAttribute("data-kind") === "quiet";
    /* A filled answer ends where its fill ends, a quiet one where its word does. */
    const edges = buttons.map((button) => (quiet(button) ? words(button) : button.getBoundingClientRect()));
    const tops = [title, ...buttons].map((part) => part.getBoundingClientRect().top - box.top);
    const bottoms = [title, ...buttons].map((part) => box.bottom - part.getBoundingClientRect().bottom);
    return {
      height: box.height,
      titleLines,
      titleLine,
      top: Math.min(...tops),
      bottom: Math.min(...bottoms),
      left: words(title).left - box.left,
      right: Math.min(...edges.map((edge) => box.right - edge.right)),
      under: edges[0]!.top > title.getBoundingClientRect().bottom,
      firstAnswer: edges[0]!.left - box.left,
      fits:
        card.scrollWidth <= card.clientWidth &&
        buttons.every((button) => {
          const drawn = button.getBoundingClientRect();
          const word = words(button);
          return (
            button.scrollWidth <= button.clientWidth &&
            word.left >= drawn.left &&
            word.right <= drawn.right &&
            word.top >= drawn.top &&
            word.bottom <= drawn.bottom &&
            drawn.left >= box.left &&
            drawn.right <= box.right &&
            drawn.bottom <= box.bottom
          );
        }),
    };
  });
}

const cards = [
  { face: "oh", locale: "en", room: 8, height: 60 },
  { face: "oh", locale: "de", room: 8, height: 60 },
  { face: "mono", locale: "en", room: 6, height: 54 },
  { face: "mono", locale: "de", room: 6, height: 54 },
];

it.each(cards)(
  "stands evenly in its edges with no answer cut, at every rail width, in $face and $locale",
  async ({ face, locale, room, height }) => {
    await open(locale, face, "light", "200px");
    const words = locale === "de" ? "Zum Aktualisieren neu starten" : "Restart and update now";
    const failed = { state: "failed", canCheck: true, lastResult: "failed", pressedAt: 5, downloadFailed: true };
    for (const [name, shape, tall] of [
      ["available", { state: "available", canCheck: true }, false],
      ["ready", { state: "ready", canInstall: true }, false],
      ["failed", failed, false],
      ["long version", { state: "ready", canInstall: true, offered: "2.1.12-preview.20261223" }, true],
      ["long answer", { state: "ready", canInstall: true, offered: "2.1.13" }, true],
    ] as const) {
      if (name === "long answer")
        await page.evaluate((value) => {
          const shell = window as unknown as { wordsOf(key: string, words: string): void };
          shell.wordsOf("lineRestartToUpdate", value);
        }, words);
      await report(shape);
      for (const width of ["200px", "var(--rail)", "360px"]) {
        await page.locator("#root").evaluate((root, value) => (root.style.width = value), width);
        const where = `${name} at ${width}`;
        const card = await measure();
        await capture(["even", face, locale, width.replace(/\W/g, ""), name.replace(" ", "-")].join("-"));
        expect.soft(card.fits, where).toBe(true);
        expect.soft(card.left, where).toBeCloseTo(room, 0);
        expect.soft(card.right, where).toBeCloseTo(room, 0);
        expect.soft(card.top, where).toBeCloseTo(room, 0);
        expect.soft(card.bottom, where).toBeCloseTo(room, 0);
        if (card.under) expect.soft(card.firstAnswer, where).toBeCloseTo(card.left, 0);
        /* The budget is one sentence line plus the answer row; a sentence that wraps stands on
           its own lines and nothing may be added beyond them. */
        if (!tall)
          expect
            .soft(card.height, where)
            .toBeLessThanOrEqual(height + (card.titleLines - 1) * card.titleLine);
      }
    }
  },
  30000,
);

it("stands as one line, as high as a row of the rail, where the rail is wide enough", async () => {
  await open("en", "oh", "light", "360px");
  await report({ state: "ready", canInstall: true });
  const row = (await page.getByRole("button", { name: "Pull new mail" }).boundingBox())!;
  expect((await measure()).height).toBe(row.height);
});

it("names the card by its sentence, which no dot ends", async () => {
  await open();
  await report({ state: "ready", canInstall: true });
  const card = page.getByRole("status", { name: "ohmail 2.1.12 is ready", exact: true });
  await card.waitFor({ timeout: 2000 });
  expect(await card.locator(".oh-dot").count()).toBe(0);
});

for (const engine of [chromium, webkit]) {
  it(`keeps both ready actions together in keyboard order in the narrowest rail in ${engine.name()}`, async () => {
    const target = engine === chromium ? browser : await engine.launch();
    try {
      for (const locale of ["en", "de"]) {
        for (const face of ["oh", "mono"]) {
          for (const scheme of ["light", "dark"]) {
            await page.close();
            page = await target.newPage();
            await open(locale, face, scheme, "200px");
            await report({ state: "ready", canInstall: true });
            const card = page.getByRole("status");
            const restart = card.getByRole("button", {
              name: locale === "en" ? "Restart to update" : "Neu starten",
            });
            const later = card.getByRole("button", { name: locale === "en" ? "Later" : "Später" });
            await restart.waitFor({ timeout: 2000 });
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            await capture([engine.name(), locale, face, scheme].join("-"));
            const first = (await restart.boundingBox())!;
            const second = (await later.boundingBox())!;
            const box = (await card.boundingBox())!;
            const title = card.locator("b");
            const rail = (await page.locator(".oh-rail").boundingBox())!;
            expect(rail.width).toBe(200);
            expect(box.x).toBeGreaterThan(rail.x);
            expect(box.x + box.width).toBeLessThan(rail.x + rail.width);
            expect(first.y).toBe(second.y);
            expect(first.x + first.width).toBeLessThan(second.x);
            expect(second.x + second.width).toBeLessThan(box.x + box.width);
            expect(first.x).toBeGreaterThan(box.x);
            expect(await title.evaluate((el) => el.getClientRects().length)).toBe(1);
            const heading = (await title.boundingBox())!;
            expect(heading.y + heading.height).toBeLessThan(first.y);
            expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
            expect(await later.getAttribute("data-kind")).toBe("quiet");
            await restart.focus();
            await page.keyboard.press("Tab");
            expect(await later.evaluate((el) => document.activeElement === el)).toBe(true);
          }
        }
      }
    } finally {
      if (target !== browser) await target.close();
    }
  }, 60000);
}
