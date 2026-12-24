import { afterAll, beforeAll, expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

it("the space a long list reserves above and below its rows stands at once, also with less motion", async () => {
  for (const reducedMotion of ["reduce", "no-preference"] as const) {
    const page = await browser.newPage({ reducedMotion });
    await page.setContent(
      pageOf({
        root: "",
        html: `<div data-window-top aria-hidden="true" style="height:0px"></div>
          <p>A row</p><div id="below" aria-hidden="true" style="height:900px"></div>`,
      }),
    );
    const heights = await page.evaluate(() => {
      const above = document.querySelector<HTMLElement>("[data-window-top]")!;
      const below = document.querySelector<HTMLElement>("#below")!;
      const before = [above.offsetHeight, below.offsetHeight];
      above.style.height = "664px";
      below.style.height = "236px";
      return [...before, above.offsetHeight, below.offsetHeight];
    });
    expect(heights, reducedMotion).toEqual([0, 900, 664, 236]);
    await page.close();
  }
});
