import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const require_ = createRequire(resolve("package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
let browser: Awaited<ReturnType<typeof chromium.launch>>;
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
    const origin = "https://app.ohmail.test";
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
