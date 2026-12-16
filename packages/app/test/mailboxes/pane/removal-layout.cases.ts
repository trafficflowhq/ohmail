import { chromium, webkit } from "@playwright/test";
import { beforeAll, describe, expect, it } from "vitest";
import { statesPage } from "../../states/build-states.mjs";
import messages from "../../../messages/mailboxes.en.json" with { type: "json" };

describe("mailbox removal", () => {
  let html: string;
  beforeAll(async () => {
    html = await statesPage("packages/app/test/mailboxes/pane/removal-page.tsx");
  });

  for (const engine of [chromium, webkit]) {
    it(`shows the first removal sentence above both mailbox choices in ${engine.name()}`, async () => {
      const browser = await engine.launch();
      try {
        for (const width of [1440, 390]) {
          const page = await browser.newPage({ viewport: { width, height: 844 } });
          await page.setContent(html);
          const dialog = page.getByRole("dialog");
          const note = dialog.getByText(messages.mailboxes.removeStops, { exact: true });
          await note.waitFor();
          await page.evaluate(() => document.fonts.ready);
          for (const erase of [false, true]) {
            if (erase)
              await dialog.getByRole("radio", { name: messages.mailboxes.removeEraseChoice }).click();
            const top = await note.evaluate((text) => {
              const body = text.closest(".oh-dialog-body")!;
              body.scrollTop = 0;
              return text.getBoundingClientRect().top - body.getBoundingClientRect().top;
            });
            expect.soft(top, `width ${width}, erase ${erase}`).toBeGreaterThanOrEqual(0);
          }
          await dialog.getByRole("button", { name: messages.mailboxes.removeCancel }).click();
          await page.close();
        }
      } finally {
        await browser.close();
      }
    }, 30000);
  }
});
