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
let hold = null;
const post = (offer) => store.post("mail", offer ? [updateNotice(t, offer, hold)] : []);
window.hold = (next) => ((hold = next), post(currentUpdateOffer()));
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
  expect(await bar.locator("circle").last().getAttribute("stroke-dasharray")).toBe("75 100");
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
  expect(await card.innerText()).toContain("Download failed");
  expect(await card.innerText()).not.toContain("Network stack detail");
  await card.getByRole("button", { name: "Retry" }).click();
  await expect.poll(actionCount).toBe(1);
  await report({ state: "downloading", downloaded: 4, total: 8 });
  await expect.poll(() => bar.getAttribute("aria-valuenow")).toBe("50");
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

/** The card as the eye reads it: its words, the quiet answer under them and the one round press. */
async function measure() {
  return page.getByRole("status").evaluate((card) => {
    const at = (element: Element) => element.getBoundingClientRect();
    const words = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range;
    };
    const box = at(card);
    const [later, press] = [...card.querySelectorAll("button")];
    const title = words(card.querySelector("b")!);
    const inside = [title.getBoundingClientRect(), at(later!), at(press!)].every(
      (part) => part.left >= box.left && part.right <= box.right && part.top >= box.top && part.bottom <= box.bottom,
    );
    return {
      height: box.height,
      lines: title.getClientRects().length,
      inside: inside && card.scrollWidth <= card.clientWidth,
      laterUnderTitle: at(later!).top >= title.getBoundingClientRect().bottom - 2,
      sameEdge: Math.abs(words(later!).getBoundingClientRect().left - title.getBoundingClientRect().left),
      press: [at(press!).width, at(press!).height],
      pressClearOfWords: at(press!).left - Math.max(title.getBoundingClientRect().right, at(later!).right),
      pressToEdge: box.right - at(press!).right,
      pressOffMiddle: Math.abs(at(press!).top + at(press!).height / 2 - box.top - box.height / 2),
    };
  });
}

it.each([
  ["oh", "en"],
  ["oh", "de"],
  ["mono", "en"],
  ["mono", "de"],
])("shows Later at once under the words and one round press beside them, in %s and %s", async (face, locale) => {
  await open(locale, face, "light", "200px");
  const failed = { state: "failed", canCheck: true, lastResult: "failed", pressedAt: 5, downloadFailed: true };
  for (const [name, shape] of [
    ["available", { state: "available", canCheck: true }],
    ["ready", { state: "ready", canInstall: true }],
    ["failed", failed],
    ["long version", { state: "ready", canInstall: true, offered: "2.1.12-preview.20261223" }],
  ] as const) {
    await report(shape);
    for (const width of ["200px", "var(--rail)", "360px"]) {
      await page.locator("#root").evaluate((root, value) => (root.style.width = value), width);
      const where = `${name} at ${width}`;
      const card = await measure();
      await capture(["split", face, locale, width.replace(/\W/g, ""), name.replace(" ", "-")].join("-"));
      expect.soft(card.inside, where).toBe(true);
      expect.soft(card.laterUnderTitle, where).toBe(true);
      expect.soft(card.sameEdge, where).toBeLessThanOrEqual(1);
      expect.soft(card.press, where).toEqual([36, 36]);
      expect.soft(card.pressClearOfWords, where).toBeGreaterThanOrEqual(8);
      expect.soft(card.pressToEdge, where).toBeCloseTo(8, 0);
      expect.soft(card.pressOffMiddle, where).toBeLessThanOrEqual(1);
      if (card.lines === 1) expect.soft(card.height, where).toBeLessThanOrEqual(62);
    }
  }
}, 30000);

it("says what the round press does, to the pointer and to a screen reader, and waits without one", async () => {
  await open();
  await report({ state: "ready", canInstall: true });
  const press = page.getByRole("button", { name: "Restart to update", exact: true });
  expect(await press.getAttribute("data-tip")).toBe("Restart to update");
  // The sign is its own: the refresh arrow under the card means new mail.
  const drawing = (button: string) => page.getByRole("button", { name: button }).first().locator("svg").innerHTML();
  expect(await drawing("Restart to update")).not.toBe(await drawing("Pull new mail"));
});

it("keeps the keys in the notice when the press under them goes", async () => {
  await open();
  await report({ state: "ready", canInstall: true });
  await page.getByRole("button", { name: "Restart to update", exact: true }).focus();
  const hold = (next: string | null) =>
    page.evaluate((value) => (window as unknown as { hold(next: string | null): void }).hold(value), next);
  await hold("send");
  await page.getByText("Restart waits for your letter").waitFor();
  const focused = () =>
    page.evaluate(() => {
      const at = document.activeElement!;
      return at.closest("[role=status]") ? (at.textContent ?? "") : "outside";
    });
  expect(await focused()).toBe("Later");
  await hold(null);
  await page.getByRole("button", { name: "Restart to update", exact: true }).focus();
  await report({ state: "downloading", downloaded: 1 });
  await expect.poll(focused).toBe("Downloading");
  // No size known: the quarter goes round.
  expect(await page.getByRole("progressbar").locator("svg").evaluate((svg) => svg.getAnimations().length)).toBe(1);
  await report({ state: "downloading", downloaded: 1, total: 4 });
  await expect.poll(() => page.getByRole("progressbar").locator("svg").evaluate((svg) => svg.getAnimations().length)).toBe(0);
});
