import { chromium, expect as browserExpect, type Browser, type Locator, type Page } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";

const expect = browserExpect;
import { openCalRestPage } from "../states/calrest-page-open.js";

/* The week of the twelfth of November, with the meeting's writes kept on the body. */
const WEEK = "screen=week&viewport&record-times&day=2026-11-12&motion=full";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
});

async function open(page: Page) {
  await openCalRestPage(page, WEEK);
  await page.locator(".cw-week").waitFor();
}

/** A whole control stands where a finger lands: the tap must reach it, not a clipping parent. */
async function expectReachable(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const exposed = await control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    const hit = element.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && (hit === element || element.contains(hit));
  });
  expect(exposed, "a whole control stands where a finger lands").toBe(true);
}

/** Taps a time field and waits for its list of times to open, then leaves it closed. */
async function tapTimeList(page: Page, editor: Locator, name: string) {
  const field = editor.getByRole("textbox", { name, exact: true });
  await expectReachable(field);
  await field.tap();
  const list = page.getByRole("listbox", { name, exact: true });
  await expect(list).toBeVisible();
  await expect(list.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
}

it("edits a timed meeting's fields with the phone turned sideways", async () => {
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true });
  try {
    await open(page);
    await page.getByRole("button", { name: /^(?!Resize).*Dentist/ }).tap();
    await page.getByRole("button", { name: "Edit", exact: true }).tap();
    const editor = page.getByRole("dialog", { name: "Edit event" });
    await expect(editor).toBeVisible();

    await tapTimeList(page, editor, "Start time");
    await tapTimeList(page, editor, "End time");

    await expectReachable(editor.getByRole("button", { name: "Event date" }));
    await expectReachable(editor.getByRole("button", { name: "Calendar", exact: true }));

    await editor.getByRole("textbox", { name: "Event title" }).fill("Dentist again");
    await editor.getByRole("button", { name: "Save", exact: true }).tap();
    await expect
      .poll(async () => page.locator("body").getAttribute("data-written-title"))
      .toBe("Dentist again");
  } finally {
    await page.close();
  }
}, 30_000);

it("keeps an unsaved title through the turn and reaches the start time on the side", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await open(page);
    await page.getByRole("button", { name: /^(?!Resize).*Dentist/ }).tap();
    await page.getByRole("button", { name: "Edit", exact: true }).tap();
    const editor = page.getByRole("dialog", { name: "Edit event" });
    await expect(editor).toBeVisible();
    await editor.getByRole("textbox", { name: "Event title" }).fill("Dentist again");

    await page.setViewportSize({ width: 844, height: 390 });
    await expect(editor).toBeVisible();
    await tapTimeList(page, editor, "Start time");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(editor.getByRole("textbox", { name: "Event title" })).toHaveValue("Dentist again");
    await expectReachable(editor.getByRole("button", { name: "Cancel", exact: true }));
  } finally {
    await page.close();
  }
}, 30_000);
