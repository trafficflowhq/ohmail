import { chromium, webkit } from "@playwright/test";
import { expect, it } from "vitest";

const stylesheets = [
  "packages/tokens/src/faces.css",
  "packages/tokens/src/tokens.css",
  "packages/tokens/src/design/tokens.css",
  "packages/ui/src/base.css",
  "packages/ui/src/mail/Lists/row.css",
  "packages/app/src/frame/scrollbars.css",
];

const scrollers = ["ob-scroll", "pl-scroll", "sc-scroll", "sr-scroll"];

it.each([
  { browserName: "Chromium", engine: chromium, device: "desktop", scheme: "light", width: 1280 },
  { browserName: "WebKit", engine: webkit, device: "desktop", scheme: "dark", width: 1280 },
  { browserName: "WebKit", engine: webkit, device: "phone", scheme: "dark", width: 390 },
])(
  "keeps the focus indicator on the row in $browserName at $device width",
  async ({ engine, device, scheme, width }) => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height: 720 }, hasTouch: device === "phone" });
      await page.setContent(`
      <html data-device="${device}" data-face="paper" data-scheme="${scheme}">
        <input aria-label="Quick search">
        ${scrollers.map((name) => `<div class="${name}" tabindex="-1"><button class="oh-row">Letter</button></div>`).join("")}
      </html>
    `);
      for (const path of stylesheets) await page.addStyleTag({ path });
      await page.keyboard.press("Tab");
      expect(await page.getByRole("textbox").evaluate((field) => getComputedStyle(field).outlineStyle)).toBe(
        "solid",
      );

      for (const name of scrollers) {
        const scroller = page.locator(`.${name}`);
        await scroller.focus();
        expect
          .soft(
            await scroller.evaluate((element) => {
              const { outlineStyle, boxShadow } = getComputedStyle(element);
              return { focusVisible: element.matches(":focus-visible"), outlineStyle, boxShadow };
            }),
            name,
          )
          .toEqual({ focusVisible: true, outlineStyle: "none", boxShadow: "none" });

        const row = scroller.getByRole("button");
        await row.focus();
        expect(await row.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
        expect(await row.evaluate((element) => getComputedStyle(element).boxShadow)).toContain("inset");
      }
    } finally {
      await browser.close();
    }
  },
);
