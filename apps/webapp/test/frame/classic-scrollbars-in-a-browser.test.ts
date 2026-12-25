import { mailboxChipKey } from "@ohmail/app-logic/storage/persisted-ui";
import { DEMO_STORAGE_OWNER } from "@ohmail/app-logic/storage/storage-owner";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const origin = "https://mail.browser.test";
let assets: { js: string; css: string };

/* Built while the file is read: the page's bundle is seconds of work on a busy host, and a hook has ten. */
{
  const bundle = await build({
    logLevel: "silent",
    entryPoints: [join(__dirname, "demo-page/classic-scrollbars.tsx")],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    write: false,
    outdir: "out",
    alias: { "next-intl": join(__dirname, "../editor-feel/intl-shim.mjs") },
    loader: {
      ".woff2": "dataurl",
      ".woff": "dataurl",
      ".svg": "dataurl",
      ".png": "dataurl",
      ".webp": "dataurl",
    },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  });
  assets = {
    js: bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text,
    css: bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text,
  };
}

async function openMail(browser: Browser, width: number, face: string, css = assets.css) {
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    reducedMotion: "reduce",
    colorScheme: face === "mono" ? "dark" : "light",
  });
  page.setDefaultTimeout(5_000);
  await page.addInitScript(
    ({ face, chipKey }) => {
      localStorage.setItem("ohmail.face", face);
      localStorage.setItem(chipKey, "on");
    },
    { face, chipKey: mailboxChipKey(DEMO_STORAGE_OWNER) },
  );
  await page.route(`${origin}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/page.js") return route.fulfill({ contentType: "application/javascript", body: assets.js });
    if (path === "/page.css") return route.fulfill({ contentType: "text/css", body: css });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8">
        <link rel="stylesheet" href="/page.css"></head><body class="mo-canvas app-body today">
        <div id="app" style="display:contents"></div><script src="/page.js"></script></body></html>`,
    });
  });
  await page.goto(`${origin}/demo#/ohbox`);
  await page.locator(".ob-scroll .oh-row[data-listing]").first().waitFor();
  await page.getByRole("separator", { name: /list width/i }).press("Home");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page;
}

async function expectVertical(page: Page, selectors: string[]) {
  for (const selector of selectors) {
    const column = page.locator(selector).filter({ visible: true });
    const geometry = await column.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        excess: element.scrollWidth - element.clientWidth,
        horizontal: style.overflowX,
        gutter: style.scrollbarGutter,
        styled: CSS.supports("scrollbar-color", "red blue")
          ? style.scrollbarColor !== "auto"
          : style.getPropertyValue("--oh-scrollbar-thumb").trim() !== "",
      };
    });
    expect
      .soft(geometry, selector)
      .toMatchObject({ excess: 0, horizontal: "hidden", gutter: "stable", styled: true });
  }
}

const classic = {
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--disable-features=OverlayScrollbar"],
};

it.runIf(process.platform === "linux")(
  "reserves classic scrollbar space without scrollbar-gutter support",
  async () => {
    const browser = await chromium.launch(classic);
    try {
      const css = assets.css
        .replaceAll(/scrollbar-gutter:\s*stable\s*;?/g, "")
        .replaceAll(/@supports not\s*\(scrollbar-gutter:\s*stable\)/g, "@supports (display: block)");
      const page = await openMail(browser, 1440, "mono", css);
      const list = page.locator(".ob-scroll").filter({ visible: true });
      const { short, tall } = await list.evaluate((list) => {
        const row = list.querySelector('.oh-row[data-listing]')!;
        const measure = () => ({
          right: row.getBoundingClientRect().right,
          gutter: (list as HTMLElement).offsetWidth - list.clientWidth,
          overflows: list.scrollHeight > list.clientHeight,
        });
        const tall = measure();
        // Keep the row's own wrapper and remove everything that makes the list tall.
        for (let child = row; child !== list; child = child.parentElement!) {
          for (const sibling of child.parentElement!.children) {
            if (sibling !== child) (sibling as HTMLElement).style.display = "none";
          }
        }
        return { short: measure(), tall };
      });
      expect(tall.overflows).toBe(true);
      expect(short.overflows).toBe(false);
      expect(tall.gutter).toBeGreaterThan(0);
      expect(short).toMatchObject({ right: tall.right, gutter: tall.gutter });
    } finally {
      await browser.close();
    }
  },
  30_000,
);

for (const { name, engine } of [
  { name: "Chromium", engine: chromium },
  { name: "WebKit", engine: webkit },
]) {
  describe.runIf(engine === chromium || existsSync(engine.executablePath()))(
    `${name} mail scrollports`,
    () => {
      it.each([
        [1280, "paper"],
        [1440, "mono"],
      ] as const)(
        "keeps the expanded date inside a threaded row at %i px in %s",
        async (width, face) => {
          const browser = await engine.launch(engine === chromium ? classic : {});
          try {
            const page = await openMail(browser, width, face);
            const row = page
              .getByRole("button", { name: /Giulia Ferrari.*Glaze order/ }).locator("xpath=parent::*[@data-listing]")
              .filter({ has: page.locator(".oh-readsquares[data-long]") });
            await row.locator(".oh-row-mailbox").waitFor({ state: "attached" });
            await row.locator(".oh-row-file").waitFor();
            const time = row.locator(".oh-row-when[data-press]");
            const full = await time.getAttribute("title");
            const compact = await time.textContent();
            expect(full).toBeTruthy();
            expect(full).not.toBe(compact);
            const handle = page.getByRole("separator", { name: /list width/i });
            for (const columnWidth of [320, 400]) {
              if (columnWidth === 400) {
                for (let step = 0; step < 5; step++) await handle.press("ArrowRight");
              }
              await time.click();
              expect(await time.textContent()).toBe(full);
              expect(await row.getAttribute("data-open")).toBeNull();
              const capture = process.env.OHMAIL_SCROLLBAR_CAPTURES;
              if (capture && columnWidth === 320) {
                await page.screenshot({ path: join(capture, `${engine.name()}-${width}-expanded-date.png`) });
              }
              const geometry = await time.evaluate((time) => {
                const row = time.closest('.oh-row[data-listing]')!;
                const list = time.closest(".ob-scroll")!;
                const range = document.createRange();
                range.selectNodeContents(time);
                const words = range.getBoundingClientRect();
                const box = row.getBoundingClientRect();
                return {
                  excess: list.scrollWidth - list.clientWidth,
                  fits: words.left >= box.left && words.right <= box.right && words.bottom <= box.bottom,
                };
              });
              expect.soft(geometry, `${columnWidth} px list`).toEqual({ excess: 0, fits: true });
              await time.click();
              expect(await time.textContent()).toBe(compact);
              expect(await row.getAttribute("data-open")).toBeNull();
            }
          } finally {
            await browser.close();
          }
        },
        30_000,
      );
      it.each([
        [1280, "paper"],
        [1440, "mono"],
      ] as const)(
        "fits the main mail columns and holds the row edges at %i px in %s",
        async (width, face) => {
          const browser = await engine.launch(engine === chromium ? classic : {});
          try {
            const page = await openMail(browser, width, face);
            const row = page.getByRole("button", { name: /Giulia Ferrari.*Glaze order/ }).locator("xpath=parent::*[@data-listing]");
            await row.locator(".oh-readsquares[data-long]").waitFor({ timeout: 4000 });
            await row.locator(".oh-row-mailbox").waitFor({ state: "attached", timeout: 4000 });
            await row.locator(".oh-row-subject").click({ position: { x: 4, y: 4 } });
            await page.locator(".fr-reading .oh-sheet-scroll .oh-message").first().waitFor();
            const screenshotDir = process.env.OHMAIL_SCROLLBAR_CAPTURES;
            if (screenshotDir)
              await page.screenshot({ path: join(screenshotDir, `${engine.name()}-${width}.png`) });
            await expectVertical(page, [
              ".oh-rail-scroll",
              ".ob-scroll",
              ".fr-reading .oh-sheet-scroll",
              ".oh-composer-scroll",
            ]);
            expect
              .soft(
                await row.evaluate((row) => {
                  const when = row.querySelector(".oh-row-when")!;
                  return when.getBoundingClientRect().right <= row.getBoundingClientRect().right;
                }),
              )
              .toBe(true);

            const positions = await row.evaluate((row) => {
              const list = row.closest<HTMLElement>(".ob-scroll")!;
              const before = list.style.overflowY;
              function measure(overflowY: string) {
                list.style.overflowY = overflowY;
                const { left, right } = row.getBoundingClientRect();
                return { left, right, gutter: list.offsetWidth - list.clientWidth };
              }
              const quiet = measure("hidden");
              const scrolling = measure("scroll");
              list.style.overflowY = before;
              return { quiet, scrolling };
            });
            // Linux Chromium is launched with classic scrollbars. Other engines can retain system overlays.
            if (engine === chromium && process.platform === "linux") {
              expect.soft(positions.scrolling.gutter).toBeGreaterThan(0);
            }
            expect.soft(positions.scrolling).toEqual(positions.quiet);

            await page.evaluate(() => {
              location.hash = "#/settings/general";
            });
            await page.locator(".settings-menu-scroll").waitFor();
            await expectVertical(page, [".settings-menu-scroll", ".fr-reading .oh-sheet-scroll"]);
          } finally {
            await browser.close();
          }
        },
        30_000,
      );
    },
  );
}
