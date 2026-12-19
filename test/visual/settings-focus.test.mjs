import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { openPage, start } from "./bench.mjs";

test("tabbing back from privacy keeps the focused setting below the heading", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { origin } = await start("desktop");
  const { page } = await openPage(browser, { origin, surface: "desktop", width: 1920, language: "de" }, "full");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin + "/#/settings/general");
  const reports = page.getByRole("switch", { name: "Fehlerberichte senden" });
  await reports.scrollIntoViewIfNeeded();
  await reports.focus();

  let visited = 0;
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press("Shift+Tab");
    const focus = await page.evaluate(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const control = document.activeElement;
      const pane = control.closest("[data-reading-scroll]");
      if (!pane) return null;
      const heading = pane.querySelector(".oh-settingshead");
      return {
        bottom: control.getBoundingClientRect().bottom,
        edge: heading.getBoundingClientRect().bottom,
      };
    });
    if (!focus) break;
    visited++;
    assert.ok(focus.bottom > focus.edge, `Focus ends at ${focus.bottom}px behind the heading ending at ${focus.edge}px`);
  }
  assert.ok(visited > 0, "Shift+Tab must reach the controls above privacy");
});
