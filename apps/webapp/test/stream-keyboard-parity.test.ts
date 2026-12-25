import { chromium, type Browser, type Locator } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";

import { statesDoor, type StatesDoor } from "../../../test/support/states-door.js";
let browser: Browser;
let door: StatesDoor;

beforeAll(async () => {
  door = await statesDoor(await readerStatesPage("apps/webapp/test/stream-keyboard-page.tsx"));
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => { await Promise.all([browser?.close(), door?.close()]); });

async function waitForSettledScroll(scroller: Locator): Promise<void> {
  await scroller.evaluate(async (el) => {
    let top = el.scrollTop;
    let steady = 0;
    // Allow the landing's stable frames and the scroll-spy frame after them.
    while (steady < 4) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      steady = el.scrollTop === top ? steady + 1 : 0;
      top = el.scrollTop;
    }
  });
}

it.each([
  { width: 1440, place: "news", label: "News stream", face: "paper" },
  { width: 1440, place: "receipts", label: "Receipts stream", face: "paper" },
  { width: 390, place: "news", label: "News stream", face: "paper" },
  { width: 1440, place: "news", label: "News stream", face: "mono" },
  { width: 1440, place: "receipts", label: "Receipts stream", face: "mono" },
])("$label at $width in $face opens and closes a keyboard reply in its own card", async ({ width, place, label, face }) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === door.origin ? route.continue() : route.abort(),
    );
    await page.goto(`${door.origin}/?place=${place}&face=${face}`);
    const stream = page.getByRole("region", { name: label, exact: true });
    const scroller = stream.locator("[data-reading-scroll]");
    await stream.getByRole("heading", { name: "Short letter" }).waitFor({ timeout: 5000 });
    if (face === "mono") {
      await stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Long letter" }) })
        .getByRole("button", { name: "Expand", exact: true }).click();
    } else {
      await page.keyboard.press("j");
    }
    const selected = stream.locator("[data-stream-item][data-open]");
    await selected.waitFor({ timeout: 3000 });
    const item = selected.locator("..");
    const title = await selected.getByRole("heading").textContent();
    const card = (await item.elementHandle())!;
    const bar = stream.getByRole("toolbar", { name: "Actions", exact: true });
    const replyButton = bar.getByRole("button", { name: "Reply", exact: true });
    await replyButton.waitFor({ timeout: 3000 });
    await waitForSettledScroll(scroller);
    await expect.poll(() => replyButton.getAttribute("aria-keyshortcuts")).toBe("r");
    if (face === "mono") {
      for (const [name, key, hint] of [
        ["Reply", "r", "r"], ["Forward", "Shift+F", "⇧ f"], ["Later, Park, Resurface", "a", "a"],
      ] as const) {
        const button = bar.getByRole("button", { name, exact: true });
        await expect.poll(() => button.getAttribute("aria-keyshortcuts"), { message: name }).toBe(key);
        expect(await button.locator("kbd").isVisible()).toBe(true);
        expect(await button.locator("kbd").textContent()).toBe(hint);
      }
      await bar.getByRole("button", { name: "Later, Park, Resurface" }).click();
      const menu = page.getByRole("menu", { name: "Later" });
      for (const [name, key] of [["Later", "a"], ["Park", "e"], ["Resurface", "b"]] as const) {
        const item = menu.getByRole("menuitemradio", { name, exact: true });
        await expect.poll(() => item.getAttribute("aria-keyshortcuts"), { message: name }).toBe(key);
        expect(await item.locator("kbd").isVisible()).toBe(true);
        expect(await item.locator("kbd").textContent()).toBe(key.toUpperCase());
      }
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      const read = bar.getByRole("button", { name: /^Mark (un)?read$/ });
      await expect.poll(async () => {
        const key = await read.getAttribute("aria-keyshortcuts");
        const cap = read.locator("kbd");
        if (!(await cap.isVisible())) return false;
        const text = await cap.textContent();
        return (key === "Shift+I" && text === "⇧ i") || (key === "u" && text === "u");
      }).toBe(true);
    }
    await page.keyboard.press("r");
    const reply = stream.getByRole("textbox", { name: "Reply body" });
    await reply.waitFor({ timeout: 3000 });
    expect(await reply.evaluate((editor, original) => original.contains(editor), card)).toBe(true);
    expect(await page.getByRole("dialog", { name: "Reading" }).count()).toBe(0);
    await page.keyboard.press("Escape");
    await reply.waitFor({ state: "detached", timeout: 3000 });
    expect(await card.evaluate((node) => node.isConnected)).toBe(true);
    expect(await stream.getByRole("heading", { name: title!, exact: true }).count()).toBe(1);
    if (face === "mono") {
      const target = await selected.getAttribute("data-stream-item");
      expect(target).toBeTruthy();
      await page.keyboard.press("a");
      await page.waitForFunction((id) => Reflect.get(window, "streamFiled").includes(id), target);
    }
    if (width === 390) {
      await waitForSettledScroll(scroller);
      await page.keyboard.press("Shift+KeyF");
      const forward = stream.getByRole("textbox", { name: "Forward body" });
      await forward.waitFor({ timeout: 3000 });
      expect(await forward.evaluate((editor, original) => original.contains(editor), card)).toBe(true);
      expect(await page.getByRole("dialog", { name: "Reading" }).count()).toBe(0);
      await page.keyboard.press("Escape");
      await forward.waitFor({ state: "detached", timeout: 3000 });
      const long = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Long letter" }) });
      await long.getByRole("button", { name: "Read in full" }).click({ timeout: 3000 });
      const reader = page.getByRole("dialog", { name: "Reading" });
      await reader.getByRole("heading", { name: "Long letter" }).waitFor({ timeout: 3000 });
    }
  } finally {
    await page.close();
  }
}, 60_000);

it.each([
  { width: 1440, key: "r", body: "Reply body", face: "paper" },
  { width: 1440, key: "r", body: "Reply body", face: "mono" },
  { width: 390, key: "Shift+KeyF", body: "Forward body", face: "paper" },
  // The case keeps its title. The panel acts on the card at the reading line: with the addressed card scrolled away,
  // the key answers the card that is there; back at the addressed card, the key answers it.
])("$key at $width in $face waits until the addressed card is visible", async ({ width, key, body, face }) => {
  const page = await browser.newPage({ viewport: { width, height: 660 }, reducedMotion: "reduce" });
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === door.origin ? route.continue() : route.abort(),
    );
    await page.goto(`${door.origin}/?place=news&older=1&face=${face}`);
    const stream = page.getByRole("region", { name: "News stream", exact: true });
    const scroller = stream.locator("[data-reading-scroll]");
    const short = stream.getByRole("heading", { name: "Short letter", exact: true });
    await short.waitFor();
    if (width === 1440) await short.click();
    else await page.keyboard.press("j");
    const selected = stream.locator("[data-stream-item][data-open]");
    await selected.waitFor();
    const card = (await selected.elementHandle())!;
    const bar = stream.getByRole("toolbar", { name: "Actions", exact: true });
    const replyButton = bar.getByRole("button", { name: "Reply", exact: true });
    await replyButton.waitFor();
    const hint = replyButton.locator("kbd");
    if (face === "mono") await hint.waitFor();
    await scroller.hover();
    await page.mouse.wheel(0, 680);
    const bottom = () => card.evaluate((item) => {
      const port = item.closest("[data-reading-scroll]")!.getBoundingClientRect();
      return item.getBoundingClientRect().bottom - port.top;
    });
    await expect.poll(bottom).toBeLessThan(-10);
    // The panel stays where it is and has moved on to the card at the reading line: the answer key is that card's,
    // and the addressed card, off screen now, acquires nothing.
    await expect.poll(() => selected.evaluate((item, original) => item !== original, card)).toBe(true);
    await waitForSettledScroll(scroller);
    if (face === "mono") await hint.waitFor();
    const atLine = (await selected.elementHandle())!;
    await page.keyboard.press(key);
    const editor = stream.getByRole("textbox", { name: body, exact: true });
    await editor.waitFor();
    expect(
      await editor.evaluate((box, original) => original.parentElement?.contains(box), card),
      "an offscreen card acquired an editor",
    ).toBe(false);
    expect(
      await editor.evaluate((box, at) => at.parentElement?.contains(box), atLine),
      "the editor opened outside the card at the reading line",
    ).toBe(true);
    await page.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });

    // Wheeled back to the top, the panel is the card's at the reading line there, and the key answers that one.
    await scroller.hover();
    await page.mouse.wheel(0, -6000);
    await expect.poll(bottom, { timeout: 5000 }).toBeGreaterThan(0);
    await waitForSettledScroll(scroller);
    await expect.poll(() => selected.evaluate((item, was) => item !== was, atLine), { timeout: 5000 }).toBe(true);
    if (face === "mono") await hint.waitFor();
    const atTop = (await selected.elementHandle())!;
    await page.keyboard.press(key);
    await editor.waitFor();
    expect(
      await editor.evaluate((box, at) => at.parentElement?.contains(box), atTop),
      "the editor opened outside the card at the reading line",
    ).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);
