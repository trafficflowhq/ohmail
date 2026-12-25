import type { Browser } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

export function annualCardCases(browser: () => Browser) {
  it.each(["en", "de"])(
    "fits the time and the custom rule on a phone in %s",
    async (lang) => {
      const page = await browser().newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
        locale: lang,
      });
      try {
        const de = lang === "de";
        const button = (name: string) => page.getByRole("button", { name, exact: true });
        await openCalRestPage(
          page,
          "screen=month&viewport&record-times&day=2027-01-28&device=phone&state=annual-card&lang=" + lang,
        );
        await page
          .getByRole("button", { name: /^(?!Resize).*Ceramics/ })
          .first()
          .click();
        await page.locator(".oh-ecard-when").waitFor();
        await page.evaluate(() => document.fonts.ready);
        const actions = await page.locator(".oh-ecard-head-actions").boundingBox();
        const time = await page.locator(".oh-ecard-when").boundingBox();
        expect.soft(actions!.y + actions!.height).toBeLessThanOrEqual(time!.y);
        await button(de ? "Bearbeiten" : "Edit").click();
        await button(de ? "Wiederholen" : "Repeat").click();
        await page.getByText(de ? "Eigene Regel…" : "Custom…", { exact: true }).click();
        const done = await button(de ? "Fertig" : "Done")
          .last()
          .boundingBox();
        const menu = await page.locator("#calendar-custom-repeat").boundingBox();
        expect.soft(menu!.x).toBeGreaterThanOrEqual(8);
        expect.soft(menu!.x + menu!.width).toBeLessThanOrEqual(382);
        expect(done!.x + done!.width).toBeLessThanOrEqual(382);
      } finally {
        await page.close();
      }
    },
    30000,
  );

  it.each(["en", "de"])(
    "shows the complete access explanation in %s",
    async (lang) => {
      const page = await browser().newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
        locale: lang,
      });
      try {
        await openCalRestPage(
          page,
          "screen=month&viewport&record-times&day=2027-01-28&device=phone&state=annual-reader&lang=" + lang,
        );
        await page
          .getByRole("button", { name: /^(?!Resize).*Ceramics/ })
          .first()
          .click();
        await page.locator(".oh-ecard-value").first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        const fits = await page
          .locator(".oh-ecard-value")
          .evaluateAll((rows) =>
            rows.every((row) =>
              [row, ...row.querySelectorAll(".oh-ecard-text")].every(
                (el) => el.scrollWidth <= el.clientWidth + 1,
              ),
            ),
          );
        expect(fits).toBe(true);
      } finally {
        await page.close();
      }
    },
    30000,
  );
}
