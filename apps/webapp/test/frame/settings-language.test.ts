import { chromium, type Browser } from "@playwright/test";
import { build } from "esbuild";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

let browser: Browser;
let js: string;
let css: string;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: [join(__dirname, "demo-page/settings-language.tsx")],
    bundle: true,
    write: false,
    outdir: "out",
    jsx: "automatic",
    format: "iife",
    alias: { "next-intl": join(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: {
      ".woff": "dataurl",
      ".woff2": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    banner: { js: "window.process = { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function settings(locale: string, width: number) {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    locale: locale === "de" ? "en-US" : "de-DE",
    timezoneId: "Europe/Zurich",
  });
  await page.route("**/*", (route) => route.abort());
  await page.setContent(
    `<!doctype html><html lang="${locale}" data-device="${width < 500 ? "phone" : "desktop"}"><body><div id="app" class="oh-root"></div></body></html>`,
  );
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.locator("output").waitFor({ state: "attached", timeout: 5000 });
  return page;
}

it.each(["de", "en"])("uses the chosen %s language for sync and rule dates", async (locale) => {
  const page = await settings(locale, 1280);
  try {
    expect
      .soft(await page.locator("#sync").innerText())
      .toContain(locale === "de" ? "16.12.2026" : "Dec 16, 2026");
    expect(await page.locator("output").innerText()).toBe(locale === "de" ? "16. Dez. 2026" : "16 Dec 2026");
  } finally {
    await page.close();
  }
});

it.each([390, 1280])("translates the publisher details at %i", async (width) => {
  for (const locale of ["de", "en"]) {
    const page = await settings(locale, width);
    try {
      const line = page.getByText(/UID CHE/);
      expect(await line.isVisible()).toBe(true);
      const text = await line.innerText();
      expect(text.includes(locale === "de" ? "Schweiz" : "Switzerland")).toBe(true);
      expect(
        text.includes(
          locale === "de" ? "Handelsregister des Kantons Zürich" : "Commercial Register, Canton of Zurich",
        ),
      ).toBe(true);
    } finally {
      await page.close();
    }
  }
});
