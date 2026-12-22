/** @vitest-environment jsdom */
/**
 * THE TWO QUICK ACTIONS AS A BROWSER DRAWS THEM: under a finger each is 44 px at least and they share the name's line
 * on a narrow phone; a running check turns its sign, and says so without turning where motion is not wanted.
 */
import { cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import type { Browser } from "@playwright/test";
import { ListHead } from "@ohmail/ui/mail";
import { ListActions } from "../../src/place-list/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };
import { chromium, pageOf } from "../support/browser-page.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(() => browser.close());
afterEach(cleanup);

function headOf(busy: boolean): string {
  const pull = { label: busy ? "Wird geprüft…" : "Neue Mails abrufen", busy, failed: false, onPress() {} };
  const markAll = { spoken: "Alle 128 markieren", disabled: false, clear: false, onPress() {} };
  return render(
    <TextProvider locale="de" messages={ohboxDe as unknown as Messages} timeZone="Europe/Zurich">
      <ListHead
        title="Belege"
        hot
        aside={
          <>
            <span className="oh-listhead-count">128 neu</span>
            <ListActions pull={pull} markAll={markAll} />
          </>
        }
      />
    </TextProvider>,
  ).container.innerHTML;
}

it.each(["paper", "mono"])("gives each a finger's room on the name's own line: %s", async (face) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  try {
    const root = `data-device="phone" data-touch="1" data-face="${face}"`;
    await page.setContent(pageOf({ root, html: headOf(false) }));
    const title = (await page.getByRole("heading", { name: "Belege" }).boundingBox())!;
    let edge = title.x + title.width;
    for (const button of await page.getByRole("button").all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(edge);
      expect(box.y).toBeLessThan(title.y + title.height);
      edge = box.x + box.width;
    }
    expect(edge).toBeLessThanOrEqual(360);
  } finally {
    await page.close();
  }
});

it.each([
  ["a small window", "fold", 'style="width: 300px"', 0],
  ["a list dragged narrow", "desktop", 'style="width: 320px; container-type: inline-size"', 0],
  ["a list at its own width", "desktop", 'style="width: 420px; container-type: inline-size"', 4],
] as const)("keeps space between the two only where there is room: %s", async (_, device, list, space) => {
  const page = await browser.newPage();
  try {
    const html = `<div ${list}>${headOf(false)}</div>`;
    await page.setContent(pageOf({ root: `data-device="${device}" data-touch="0"`, html }));
    const [pull, read] = await Promise.all(
      (await page.getByRole("button").all()).map((button) => button.boundingBox()),
    );
    expect(read!.x - pull!.x - pull!.width).toBe(space);
    expect([pull!.width, read!.width]).toEqual([40, 40]);
  } finally {
    await page.close();
  }
});

it.each([
  ["no-preference", "", true],
  ["reduce", "", false],
  ["no-preference", 'data-rm="1"', false],
] as const)(
  "a check turns its sign only where motion is wanted: %s %s",
  async (reducedMotion, own, turns) => {
    const page = await browser.newPage({ reducedMotion });
    try {
      const drawing = { root: `data-device="desktop" data-touch="0" ${own}`, html: headOf(true) };
      await page.setContent(pageOf(drawing, "", ["packages/tokens/src/design/motion.css"]));
      const pull = page.getByRole("button", { name: "Neue Mails abrufen" });
      const drawn = await pull.evaluate((button) => ({
        turning: button.getAnimations({ subtree: true }).some((motion) => motion.playState === "running"),
        ring: getComputedStyle(button).boxShadow !== "none",
      }));
      expect(drawn).toEqual({ turning: turns, ring: !turns });
    } finally {
      await page.close();
    }
  },
);
