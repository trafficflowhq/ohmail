/** @vitest-environment jsdom */
/**
 * THE STAMP OF THE UPDATE NOTICE, IN A REAL BROWSER, under the sheets the product page loads. Pressed, the button's
 * face goes down; let go, it comes back and its outline spreads and stays, inside the card. The button keeps its size
 * and its place all the while. Where the person asked for less motion nothing moves and no outline is drawn.
 */
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Notice } from "@ohmail/ui/base";
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const later = { label: "Later", onPress: () => {}, kind: "quiet" as const };
function markup(): string {
  const view = render(
    <Notice
      place="rail"
      title="2.2.54 is ready"
      icon="restart"
      compact="split"
      acts={[{ label: "Restart to update", onPress: () => {} }, later]}
    />,
  );
  const html = `<div class="oh-root" style="width: 260px; padding: 24px">${view.container.innerHTML}</div>`;
  cleanup();
  return html;
}

async function pageWith(root: string) {
  const page = await browser.newPage({ viewport: { width: 360, height: 200 } });
  await page.setContent(pageOf({ html: markup(), root }));
  /* The component's own mark, set as it sets it. */
  await page.evaluate(() => {
    const press = document.querySelector<HTMLElement>(".oh-split-press")!;
    press.addEventListener("click", () => (press.dataset.stamped = "true"));
  });
  const look = () =>
    page.evaluate(() => {
      const press = document.querySelector<HTMLElement>(".oh-split-press")!;
      const wide = (pseudo: string) => {
        const { transform } = getComputedStyle(press, pseudo);
        return transform === "none" ? 1 : new DOMMatrix(transform).a;
      };
      const box = press.getBoundingClientRect();
      const card = document.querySelector(".oh-split")!.getBoundingClientRect();
      return {
        size: [box.width, box.height],
        room: card.right - box.right,
        face: wide("::before"),
        outline: wide("::after"),
        shown: Number(getComputedStyle(press, "::after").opacity),
        sign: Number(getComputedStyle(press.querySelector(".oh-icon")!).opacity),
      };
    });
  return { page, look };
}

it("goes down under the press and leaves an outline inside the card", async () => {
  const { page, look } = await pageWith('data-theme="light" data-scheme="light" data-face="paper"');
  const rest = await look();
  expect(rest).toMatchObject({ size: [36, 36], face: 1, shown: 0, sign: 1 });
  await page.locator(".oh-split-press").hover();
  await page.mouse.down();
  await expect.poll(async () => (await look()).face).toBeCloseTo(0.87, 2);
  await page.mouse.up();
  await expect.poll(async () => (await look()).outline).toBeGreaterThan(1.19);
  const after = await look();
  expect(after.size).toEqual([36, 36]);
  expect(after.shown).toBeGreaterThan(0.2);
  expect((after.outline - 1) * 18).toBeLessThan(after.room);
  await expect.poll(async () => (await look()).face).toBe(1);
  await page.close();
});

it("moves nothing and draws no outline where less motion is asked", async () => {
  const { page, look } = await pageWith(
    'data-theme="light" data-scheme="light" data-face="paper" data-rm="1"',
  );
  await page.locator(".oh-split-press").hover();
  await page.mouse.down();
  expect(await look()).toMatchObject({ face: 1, outline: 1, shown: 0 });
  await page.mouse.up();
  await expect.poll(async () => (await look()).sign).toBeCloseTo(0.72, 2);
  expect(await look()).toMatchObject({ face: 1, outline: 1, shown: 0 });
  await page.close();
});
