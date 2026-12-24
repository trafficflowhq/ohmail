import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { backStep } from "./back-step.mjs";
import { openPage, start } from "./bench.mjs";
import { inspectScreen, settleScreen, viewReady } from "./guard.mjs";
import { piles } from "./world.mjs";
import { tour } from "./tour.mjs";

const calendarPreview = process.env.OHCAL_VIEWS === "mail-patterns";
const widths = calendarPreview ? [360, 390, 412, 1440] : [1280, 1024, 390];
const languages = ["en", "de"];
const surfaces = calendarPreview ? ["web"] : ["web", "desktop"];
export async function prepareScreen(page, name, reach, issues) {
  try {
    await reach();
    await page.waitForFunction(viewReady, name);
  } catch (error) {
    issues.push({ rule: "unreached", detail: error.name });
  }
  await page.mouse.move(0, 0);
  await page.evaluate(settleScreen);
}

async function walk(browser, options) {
  const { surface, width, language } = options;
  const folder = join("build", "visual", surface, String(width), language);
  await mkdir(folder, { recursive: true });
  const results = {};
  for (const state of calendarPreview && surface === "web"
    ? ["calendar-preview", "calendar-read"]
    : ["full", "empty", "reports", "signin"]) {
    const { page, unknown } = await openPage(browser, options, state);
    const errors = [];
    page.on("pageerror", () => errors.push({ rule: "page error" }));
    page.on("console", (msg) => {
      if (/MISSING_MESSAGE|MISSING_TRANSLATION|FORMATTING_ERROR/.test(msg.text()))
        errors.push({ rule: "translation" });
      if (/render failed|could not draw/.test(msg.text())) errors.push({ rule: "render error" });
    });
    async function visit(name, reach) {
      const issues = (results[name] = []);
      await prepareScreen(page, name, reach, issues);
      await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
      const emptyPath = name.endsWith("-empty") ? piles[name.slice(0, -6)] : undefined;
      issues.push(
        ...(await page.evaluate(inspectScreen, { screen: name, language, surface, emptyPath })),
        ...errors.splice(0),
      );
      if (unknown.size) {
        issues.push({ rule: "unknown response", detail: String(unknown.size) });
        unknown.clear();
      }
      if (issues.length)
        console.error(surface, width, language, name, [...new Set(issues.map((i) => i.rule))].join(","));
    }
    try {
      await tour(page, visit, { ...options, state });
    } finally {
      await page.close();
      await writeFile(join(folder, "results.json"), JSON.stringify(results, null, 2));
    }
  }
  const failed = Object.values(results).filter((rows) => rows.length).length;
  console.log(surface, width, language, Object.keys(results).length, "screens,", failed, "failed");
  if (failed) process.exitCode = 1;
}

async function parallel(values, run) {
  const results = await Promise.allSettled(values.map(run));
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

async function main() {
  const [oneSurface, oneWidth, oneLanguage] = process.argv.slice(2);
  if (
    (oneSurface && !surfaces.includes(oneSurface)) ||
    (oneWidth && !widths.includes(Number(oneWidth))) ||
    (oneLanguage && !languages.includes(oneLanguage))
  )
    throw Error("Use [web|desktop] [1280|1024|390] [en|de]");
  const browser = await chromium.launch();
  try {
    await parallel(oneSurface ? [oneSurface] : surfaces, async (surface) => {
      const app = await start(surface);
      try {
        const phone = (!oneWidth || oneWidth === "390") && (!oneLanguage || oneLanguage === "en");
        if (surface === "web" && !calendarPreview && phone) {
          try {
            await backStep(browser, app.origin);
          } catch (error) {
            console.error("web 390 en", error.message);
            process.exitCode = 1;
          }
        }
        // Keep one browser context per build active while the web server loads its first mailbox.
        for (const width of oneWidth ? [Number(oneWidth)] : widths) {
          for (const language of oneLanguage ? [oneLanguage] : languages) {
            try {
              await walk(browser, { surface, width, language, origin: app.origin });
            } catch (error) {
              console.error(surface, width, language, "Tour interrupted", error.name);
              process.exitCode = 1;
            }
          }
        }
      } finally {
        app.close();
      }
    });
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
