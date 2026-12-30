/**
 * When a row is added by its button in New event, the field that appears takes the focus, so the words typed
 * next go into it and not into the title. Seen with the mouse and with the keyboard at a pointer window the
 * reports came from: 720 by 480.
 */
import { chromium, expect } from "@playwright/test";
import { it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

const SIZE = { width: 720, height: 480 };

it("words typed after adding place or notes go to that field, not the title", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: SIZE });
    await openCalRestPage(page, "screen=day&viewport");
    await page.locator(".cd-day").waitFor();
    await page.keyboard.press("c");
    const title = page.getByRole("textbox", { name: "New event", exact: true });
    await title.fill("Station meeting");
    await page.getByRole("button", { name: "Place", exact: true }).click();
    const place = page.getByRole("combobox", { name: "Place", exact: true });
    await expect(place).toBeFocused();
    await page.keyboard.type("Hall");
    await expect(place).toHaveValue("Hall");
    await expect(title).toHaveValue("Station meeting");

    await page.getByRole("button", { name: "Notes", exact: true }).click();
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    await expect(notes).toBeFocused();
    await page.keyboard.type("Maps");
    await expect(notes).toHaveValue("Maps");
    await expect(title).toHaveValue("Station meeting");
    await expect(place).toHaveValue("Hall");

    await title.click();
    await page.keyboard.type("s");
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("Station meetings");
  } finally {
    await browser.close();
  }
}, 30000);

it("on a phone the notes added by a tap take the words typed next", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 820 },
      hasTouch: true,
      isMobile: true,
    });
    await openCalRestPage(page, "screen=week&viewport&device=phone");
    await page.getByRole("button", { name: "New event", exact: true }).tap();
    const editor = page.getByRole("dialog", { name: "New event" });
    const title = editor.getByRole("textbox").first();
    await title.fill("Station meeting");
    await editor.getByRole("button", { name: "Notes", exact: true }).tap();
    const notes = editor.getByRole("textbox", { name: "Notes", exact: true });
    await expect(notes).toBeFocused();
    await page.keyboard.type("Maps");
    await expect(notes).toHaveValue("Maps");
    await expect(title).toHaveValue("Station meeting");
  } finally {
    await browser.close();
  }
}, 30000);

it("notes added by keyboard take the first typed character", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: SIZE });
    await openCalRestPage(page, "screen=day&viewport");
    await page.locator(".cd-day").waitFor();
    await page.keyboard.press("c");
    await page.getByRole("button", { name: "Notes", exact: true }).focus();
    await page.keyboard.press("Enter");
    const notes = page.getByRole("textbox", { name: "Notes", exact: true });
    await expect(notes).toBeFocused();
    await page.keyboard.type("Map");
    await expect(notes).toHaveValue("Map");
    await expect(page.getByRole("textbox", { name: "New event", exact: true })).toHaveValue("");
  } finally {
    await browser.close();
  }
}, 30000);
