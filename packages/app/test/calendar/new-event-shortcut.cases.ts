import { chromium, webkit, expect as browserExpect } from "@playwright/test";
import { it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

for (const engine of [chromium, webkit]) {
  it(`routes C to calendar accounts before setup and to the event editor afterwards in ${engine.name()}`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await openCalRestPage(page, "screen=calendar-settings&viewport&state=unconfigured");
      await page.locator(".cal-first-step").waitFor();
      await browserExpect(page.getByRole("button", { name: "New event", exact: true })).toBeVisible();
      await page.keyboard.press("c");
      await browserExpect(page.getByText("Add a calendar account", { exact: true }).first()).toBeVisible();

      await openCalRestPage(page, "screen=day&viewport");
      await page.locator(".cd-day").waitFor();
      await page.keyboard.press("c");
      const title = page.getByRole("textbox", { name: "New event", exact: true });
      await title.fill("Picni");
      await page.keyboard.press("c");
      await browserExpect(title).toHaveValue("Picnic");
    } finally {
      await browser.close();
    }
  }, 30000);
}
