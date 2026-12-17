import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const require_ = createRequire(resolve("package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
const origin = "https://app.ohmail.test";
let script: string;
let css: string;

beforeAll(async () => {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    entryPoints: ["apps/webapp/test/frame/pull-activity-page/entry.tsx"],
    outdir: "out",
    write: false,
    bundle: true,
    platform: "browser",
    conditions: ["ohmail-source"],
    jsx: "automatic",
    loader: { ".woff": "dataurl", ".woff2": "dataurl" },
    alias: { "next-intl": resolve("apps/webapp/test/editor-feel/intl-shim.mjs") },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  script = outputFiles.find(({ path }) => path.endsWith(".js"))!.text;
  css = outputFiles.find(({ path }) => path.endsWith(".css"))!.text;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

it.each(["no-preference", "reduce"] as const)(
  "shows real background mail activity with reduced motion set to %s",
  async (reducedMotion) => {
    const page = await browser.newPage({
      reducedMotion,
      viewport: reducedMotion === "reduce" ? { width: 390, height: 844 } : undefined,
    });
    page.setDefaultTimeout(4000);
    let finishSync!: () => void;
    const inFlight = new Promise<void>((resolveSync) => {
      finishSync = resolveSync;
    });
    try {
      await page.route(origin + "/", (route) =>
        route.fulfill({ contentType: "text/html", body: '<html lang="en"><div id="app"></div></html>' }),
      );
      await page.route(origin + "/api/sync/**", (route) => route.fulfill({ status: 404 }));
      await page.route((url) => url.pathname === "/api/sync", async (route) => {
        await inFlight;
        await route.fulfill({
          json: {
            changes: { creates: [], updates: [], moves: [], deletes: [] },
            cursor: "7",
            hasMore: false,
            serverTime: new Date(Date.UTC(2026, 11, 9)).toISOString(),
          },
        });
      });
      await page.goto(origin);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });

      const pull = page.getByRole("button", { name: "Pull new mail" });
      const animation = () =>
        pull.evaluate((element) => {
          const effect = element.getAnimations({ subtree: true })[0]?.effect;
          if (!(effect instanceof KeyframeEffect)) return undefined;
          const frames = effect.getKeyframes();
          return {
            turns: frames.some(({ transform }) => transform === "rotate(360deg)"),
            pulses: frames.some(({ opacity }) => opacity === "0.7"),
            loops: effect.getTiming().iterations === Infinity,
          };
        });
      expect(await animation()).toBeUndefined();
      const bounds = await pull.boundingBox();
      const label = await pull.textContent();

      const request = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/sync");
      await page.evaluate(() => window.dispatchEvent(new Event("sync-mail")));
      await request;
      await expect.poll(animation).toEqual({
        turns: reducedMotion === "no-preference",
        pulses: reducedMotion === "reduce",
        loops: true,
      });
      expect(await pull.getAttribute("aria-busy")).toBeNull();
      expect(await pull.textContent()).toBe(label);
      expect(await pull.boundingBox()).toEqual(bounds);

      finishSync();
      await expect.poll(animation).toBeUndefined();
    } finally {
      finishSync();
      await page.close();
    }
  },
);

for (const engine of [chromium, webkit]) {
  it.each(["en", "de"])(
    engine.name() + " pulls once directly from the rail and keeps activity separate in %s",
    async (lang) => {
      const de = lang === "de";
      const driver = engine === chromium ? browser : await engine.launch();
      const page = await driver.newPage({ viewport: { width: 1280, height: 800 } });
      page.setDefaultTimeout(5000);
      let requests = 0;
      let finish!: () => void;
      const waiting = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const stamp = new Date().toISOString();
      const arrival = {
        type: "message",
        op: "create",
        id: "fresh",
        seq: 8,
        updatedAt: stamp,
        entity: { id: "fresh", mailboxId: "work", folder: "INBOX", updatedAt: stamp },
      };
      try {
        await page.route(origin + "/?*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `<html lang="${lang}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
          }),
        );
        await page.route(origin + "/api/sync/**", (route) => route.fulfill({ status: 404 }));
        await page.route(origin + "/api/sync/pull", async (route) => {
          requests++;
          await waiting;
          await route.fulfill({ json: { mailboxes: [{ id: "work", requestedAt: stamp }] } });
        });
        await page.route(
          (url) => url.pathname === "/api/sync",
          (route) =>
            route.fulfill({
              json: {
                changes: { creates: requests === 2 ? [arrival] : [], updates: [], moves: [], deletes: [] },
                cursor: requests === 2 ? "8" : "7",
                hasMore: false,
                serverTime: stamp,
              },
            }),
        );
        const open = async (mode: string) => {
          await page.goto(origin + "/?" + mode);
          await page.addStyleTag({ content: css });
          await page.addScriptTag({ content: script });
        };
        await open("ready");
        const name = de ? "Neue Mails abrufen" : "Pull new mail";
        const pull = page.getByRole("button", { name, exact: true });
        const details = page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" });
        const card = page.getByRole("dialog");
        const status = page.getByRole("status");
        await status.waitFor({ state: "attached" });
        expect(await status.count()).toBe(1);
        expect(await status.textContent()).toBe("");
        await pull.click();
        expect(await card.count()).toBe(0);
        await expect.poll(() => requests).toBe(1);
        expect(await pull.getAttribute("aria-busy")).toBe("true");
        expect(await pull.getAttribute("aria-keyshortcuts")).toBe("p");
        expect(await pull.innerText()).toBe(de ? "Wird geprüft…" : "Checking…");
        expect(await status.textContent()).toBe(await pull.innerText());
        expect(
          await pull
            .locator(".oh-railentry-sign")
            .evaluate((el) => getComputedStyle(el).animationIterationCount),
        ).toBe("infinite");
        await pull.click();
        finish();
        await expect
          .poll(() => pull.innerText(), { timeout: 7000 })
          .toBe(de ? "Auf dem neuesten Stand" : "Up to date");
        expect(await status.textContent()).toBe(await pull.innerText());
        expect(requests).toBe(1);
        await details.click();
        await card.waitFor();
        expect(await card.locator(".sync-name").textContent()).toBe(["work", "mail.example"].join("@"));
        expect(await card.locator(".sync-kind").textContent()).toBe("Live");
        await page.keyboard.press("p");
        await card.waitFor({ state: "hidden" });
        await expect
          .poll(() => pull.innerText(), { timeout: 7000 })
          .toBe(de ? "1 neue Mail" : "1 new message");
        expect(requests).toBe(2);
        expect(await status.textContent()).toBe(await pull.innerText());
        await open("loading");
        await expect.poll(() => pull.innerText()).toContain("40%");
        expect(await status.textContent()).toBe("");
        await details.focus();
        await page.keyboard.press("Enter");
        await card.waitFor();
        expect(await card.innerText()).toContain(de ? "12.400 von 31.000" : "12,400 of 31,000");
        expect(await card.locator(".sync-name").textContent()).toBe(["work", "mail.example"].join("@"));
        await page.keyboard.press("Escape");
        await card.waitFor({ state: "hidden" });
        expect(await details.evaluate((el) => document.activeElement === el)).toBe(true);
        expect(requests).toBe(2);
      } finally {
        finish();
        await page.close();
        if (driver !== browser) await driver.close();
      }
    },
    20000,
  );
}

it.each(["en", "de"])(
  "distinguishes a pause, a slow peer and a failed mailbox on the live rail in %s",
  async (lang) => {
    const de = lang === "de";
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const stamp = new Date().toISOString();
    const work = { id: "work", requestedAt: stamp };
    let requests = 0;
    try {
      await page.route(origin + "/?*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html lang="${lang}"><body class="oh-root"><div id="app"></div></body></html>`,
        }),
      );
      await page.route(origin + "/api/sync/pull", (route) => {
        requests++;
        return route.fulfill({
          json: {
            mailboxes: requests === 2 ? [work, { ...work, id: "home" }] : [work],
            fetching: { behind: requests === 1, since: null },
          },
        });
      });
      await page.route(
        (url) => url.pathname === "/api/sync",
        (route) =>
          route.fulfill({
            json: {
              changes: { creates: [], updates: [], moves: [], deletes: [] },
              cursor: "7",
              hasMore: false,
              serverTime: stamp,
            },
          }),
      );
      const pull = page.getByRole("button", { name: de ? "Neue Mails abrufen" : "Pull new mail", exact: true });
      const live = page.getByRole("status");
      const check = async (mode: string, answer: string) => {
        await page.goto(origin + "/?" + mode);
        await page.addStyleTag({ content: css });
        await page.addScriptTag({ content: script });
        await pull.click();
        if (mode === "slow") {
          await expect.poll(() => live.textContent()).toBe(de ? "Prüfe 2 Postfächer…" : "Checking 2 mailboxes…");
        }
        await expect.poll(() => pull.innerText(), { timeout: 7000 }).toBe(answer);
        expect(await live.textContent()).toBe(answer);
        expect(await page.getByRole("dialog").count()).toBe(0);
      };
      await check("ready", de ? "Gerade nicht, die Prüfung läuft automatisch weiter" : "Not now, checking resumes by itself");
      await check("slow", de ? "Warte auf Home" : "Waiting for Home");
      const details = page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" });
      await details.click();
      const pending = page.getByRole("dialog");
      expect(await pending.innerText()).toContain(de ? "Warte auf Home" : "Waiting for Home");
      expect(await pending.locator(".sync-entry").first().innerText()).toContain("Live");
      expect(await pending.locator(".sync-entry").last().innerText()).toContain(de ? "Noch nicht geprüft" : "Not checked yet");
      await check("failed", de ? "Prüfung für Work fehlgeschlagen" : "Couldn’t check Work");
      expect(requests).toBe(3);
      await check("offline", de ? "Prüfung für Work fehlgeschlagen" : "Couldn’t check Work");
      await page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" }).click();
      const card = page.getByRole("dialog");
      await card.waitFor();
      const boxes = card.getByRole("menuitem", { name: de ? "Postfächer" : "Mailboxes" });
      expect(await boxes.count()).toBe(1);
      await boxes.click();
      expect(await page.title()).toBe("mailboxes/work");
      expect(requests).toBe(4);
    } finally {
      await page.close();
    }
  },
  25000,
);

for (const engine of [chromium, webkit]) {
  it.each([
    ["steady", 1280, "en"],
    ["steady", 1280, "de"],
    ["steady", 390, "de"],
    ["auth", 1280, "en"],
    ["skew", 1280, "en"],
    ["disconnected", 1280, "en"],
    ["behind", 390, "de"],
    ["server", 1280, "de"],
    ["auth", 360, "de"],
    ["steady", 390, "en"],
    ["loading", 1280, "en"],
    ["loading", 412, "de"],
  ] as const)(engine.name() + " opens %s sync details at %i in %s", async (mode, width, lang) => {
    const driver = engine === chromium ? browser : await engine.launch();
    const page = await driver.newPage({ viewport: { width, height: 800 } });
    const phone = width < 600;
    const de = lang === "de";
    page.setDefaultTimeout(3000);
    try {
      await page.route("https://app.ohmail.test/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<html lang="${lang}" data-touch="${phone ? 1 : 0}" data-device="${phone ? "phone" : "desktop"}"
          data-scheme="${de ? "dark" : "light"}"><body class="oh-root"><div id="app" style="width:200px"></div></body></html>`,
        }),
      );
      await page.goto("https://app.ohmail.test/?" + mode);
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: script });
      if (mode === "disconnected") await page.context().setOffline(true);
      const trigger = page.locator(".oh-sync-rail .oh-railentry");
      await page.getByRole("button", { name: de ? "Synchronisierung" : "Sync activity" }).click();
      const card = page.getByRole("dialog");
      await card.waitFor();
      expect(await card.evaluate((el) => el.hasAttribute("data-sheet"))).toBe(phone);
      const entries = card.locator(".sync-entry");
      if (mode === "loading") {
        expect(await card.textContent()).toContain(de ? "12.400 von 31.000" : "12,400 of 31,000");
        expect(await card.textContent()).toContain("40%");
        if (!phone) {
          expect(await trigger.textContent()).toContain("40%");
          expect(await trigger.locator(".oh-sync-fill").evaluate((el) => el.style.width)).toBe("40%");
        }
      } else if (mode === "disconnected" || mode === "behind") {
        const offline = mode === "disconnected";
        expect(await card.getByText(offline ? "Offline" : "Mailabruf verzögert", { exact: true }).count()).toBe(1);
        expect(await entries.getByText(offline ? "Checked just now" : "Gerade geprüft").count()).toBe(offline ? 8 : 7);
        if (!offline) expect(await entries.getByText("Noch nicht geprüft").count()).toBe(1);
        expect(await entries.getByRole("button").count()).toBe(0);
        expect(await entries.getByText("Live").count()).toBe(0);
      } else if (mode === "server") {
        expect(await trigger.innerText()).toBe("1 von 8 unerreichbar");
        expect(await trigger.locator(".oh-railentry-name").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      } else if (mode === "auth") {
        if (!phone) expect(await trigger.innerText()).toBe("1 needs sign-in");
        expect(await entries.first().textContent()).toContain(
          ["box6", "mail.example"].join("@") + (de ? "Wartet auf Anmeldung" : "Waiting for sign-in"),
        );
        expect(
          await entries
            .first()
            .getByRole("button", { name: de ? "Anmelden" : "Sign in", exact: true })
            .isVisible(),
        ).toBe(true);
        expect(await entries.count()).toBe(8);
      } else {
        expect(await entries.allTextContents()).toEqual(
          Array.from({ length: 8 }, (_, i) => [i === 3 ? "projects-and-international-cooperations" : "box" + i, "mail.example"].join("@") + "Live"),
        );
        if (!phone) expect(await trigger.innerText()).toBe(de ? "Aktuell" : "Up to date");
        expect(await entries.nth(3).locator(".sync-name").evaluate((el) =>
          el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"
        )).toBe(true);
      }
      expect(await entries.locator(".sync-name").evaluateAll((names) =>
        names.length > 0 && names.every(el => el.textContent === el.getAttribute("title") && el.textContent?.includes("@"))
      )).toBe(true);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await card.getByRole("menuitem").textContent()).toContain(
        de ? "Neue Mails abrufen" : "Pull new mail",
      );
      const more = card.getByRole("link", { name: de ? "Mehr Infos" : "More info" });
      await more.click();
      expect(await page.title()).toBe("settings/mailboxes");
      expect(await card.count()).toBe(0);
    } finally {
      await page.close();
      if (driver !== browser) await driver.close();
    }
  });
}
