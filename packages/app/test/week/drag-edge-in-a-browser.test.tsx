/**
 * Only our own scrolling may move the hours while a time is dragged. Chromium scrolls the same box by itself while a
 * press rests inside its edge; the mousedown that pairs with that press must never reach the browser's own handling,
 * so the hours move by our ten pixels a frame only and stand still the moment Escape ends the drag with the button
 * still held. A press on a free hour also takes the focus from a field elsewhere on the page, as before.
 */
import { execFileSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

async function dayHours(page: Page, view: string, name = /Tuesday.*10/) {
  // Bundled in Node exactly as the sister week test does it.
  const html = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `import { statesPage } from "./packages/app/test/states/build-states.mjs"; process.stdout.write(await statesPage("packages/app/test/states/calrest-page.tsx", { legacy: true }));`,
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const url = `http://calrest.test/?screen=${view}`;
  await page.route(url, (route) => route.fulfill({ contentType: "text/html", body: html }), { times: 1 });
  await page.goto(url);
  const day = page.getByRole("group", { name });
  await day.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const box = await day.boundingBox();
  if (!box) throw new Error("The selected day has no hours");
  return {
    day,
    x: box.x + box.width / 2,
    y: (minutes: number) => box.y + (box.height * minutes) / 1440,
  };
}

function hoursViewport(day: Locator) {
  return day.locator("xpath=ancestor::*[@data-today-scroll]");
}

/** The scroller's scrollTop once per animation frame, `wanted` times. */
function frameScrolls(hours: Locator, wanted: number) {
  return hours.evaluate(
    (el, frames) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        const tick = () => {
          seen.push(el.scrollTop);
          if (seen.length >= frames) resolve(seen);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    wanted,
  );
}

it.each(["top", "bottom"])(
  "moves the hours by at most our own step a frame while the press rests at the %s edge",
  async (edge) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y } = await dayHours(page, "week");
      const hours = hoursViewport(day);
      const box = (await hours.boundingBox())!;
      await page.mouse.move(x, y(720));
      await page.mouse.down();
      await page.mouse.move(x, edge === "top" ? box.y + 12 : box.y + box.height - 12);
      const seen = await frameScrolls(hours, 20);
      await page.mouse.up();
      const steps = seen.slice(1).map((now, i) => Math.abs(now - seen[i]));
      expect(Math.max(...steps)).toBeLessThanOrEqual(10);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each(["top", "bottom"])(
  "stops the hours at once when Escape ends the drag with the button still held at the %s edge",
  async (edge) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y } = await dayHours(page, "week");
      const hours = hoursViewport(day);
      const box = (await hours.boundingBox())!;
      const edgeY = edge === "top" ? box.y + 12 : box.y + box.height - 12;
      await page.mouse.move(x, y(720));
      await page.mouse.down();
      await page.mouse.move(x, edgeY);
      await page.keyboard.press("Escape");
      const seen: number[] = [];
      // A small nudge each frame keeps the held button and its drag motion alive for whatever may still scroll.
      for (let i = 0; i < 10; i += 1) {
        await page.mouse.move(x, edgeY + (i % 2));
        seen.push(...(await frameScrolls(hours, 1)));
      }
      await page.mouse.up();
      expect(new Set(seen).size).toBe(1);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("takes the focus from a field elsewhere when the press lands on a free hour", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { x, y } = await dayHours(page, "week");
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.dataset.role = "elsewhere";
      field.style.position = "fixed";
      field.style.top = "0";
      document.body.append(field);
      field.focus();
    });
    await page.mouse.move(x, y(720));
    await page.mouse.down();
    const held = await page.evaluate(
      () => (document.activeElement as HTMLElement | null)?.dataset.role ?? "",
    );
    await page.mouse.up();
    expect(held).not.toBe("elsewhere");
  } finally {
    await page.close();
  }
}, 60_000);
