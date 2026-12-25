import { chromium, webkit, expect as check, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

export function calendarDeleteCases() {
  for (const engine of [chromium, webkit])
    describe(engine.name(), () => {
      let browser: Browser;
      beforeAll(async () => {
        browser = await engine.launch();
      });
      afterAll(async () => browser?.close());
      for (const width of [1280, 390])
        it.each(["de", "en"])(
          "cancels only one meeting offline at " + width + " in %s",
          async (lang) => {
            const phone = width === 390;
            const page = await browser.newPage({
              viewport: { width, height: 844 },
              locale: lang,
              hasTouch: phone,
              isMobile: phone,
              reducedMotion: "reduce",
            });
            try {
              page.setDefaultTimeout(4000);
              const de = lang === "de";
              const button = (name: string) => page.getByRole("button", { name, exact: true });
              const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
              await openCalRestPage(
                page,
                "screen=month&viewport&day=2026-11-09&state=weekly-meeting&device=" +
                  (phone ? "phone" : "desktop") +
                  "&lang=" +
                  lang,
              );
              if (phone) {
                await page
                  .locator('.oh-mo-cell[data-cal-drop-day="2026-11-09"]')
                  .tap({ position: { x: 6, y: 8 } });
                await check(page.locator(".cal-mo-day")).toBeVisible();
              }
              const chips = page.getByRole("button", { name: /^(?!Resize).*Ceramics/ });
              await check(chips).toHaveCount(phone ? 1 : 4);
              const open = async () => {
                await chips.nth(phone ? 0 : 1).click();
                await page.locator(".oh-ecard-when").waitFor();
              };
              const confirm = async () => {
                await check(item(de ? "Dieser und folgende" : "This and following")).toBeVisible();
                await check(item(de ? "Alle Termine" : "All events")).toBeVisible();
                await item(de ? "Nur dieser Termin" : "Only this event").click();
                await check(
                  page.getByText(
                    de ? /Eingeladenen erhalten eine Absage/ : /Invitees will receive a cancellation/,
                  ),
                ).toBeVisible();
                await button(de ? "Absage senden" : "Send cancellation").click();
              };
              await open();
              await page
                .locator(".oh-ecard-head-actions")
                .getByRole("button", {
                  name: phone ? (de ? "Mehr" : "More") : de ? "Terminaktionen" : "Event actions",
                  exact: true,
                })
                .click();
              await item(de ? "Löschen" : "Delete").click();
              await confirm();
              await check(chips).toHaveCount(phone ? 0 : 3);
              await button(de ? "Rückgängig" : "Undo").click();
              await check(chips).toHaveCount(phone ? 1 : 4);
              await page.context().setOffline(true);
              await open();
              await page.locator(".oh-ecard-head-actions button").first().press("d");
              await confirm();
              await check(chips).toHaveCount(phone ? 0 : 3);
              await page.evaluate(() => window.dispatchEvent(new Event("advance")));
              await check(page.locator("body")).toHaveAttribute("data-queued", String(Date.UTC(2026, 10, 9)));
              await check(page.locator("body")).not.toHaveAttribute("data-delivered", /./);
              await page.context().setOffline(false);
              await check(page.locator("body")).toHaveAttribute("data-delivered", "1");
              await check(chips).toHaveCount(phone ? 0 : 3);
            } finally {
              await page.close();
            }
          },
          30000,
        );
    });
}
