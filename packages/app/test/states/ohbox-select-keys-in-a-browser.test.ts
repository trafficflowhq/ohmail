/**
 * PICKING ROWS WITH THE MOUSE AND DELETING THEM WITH EITHER KEY, IN TWO REAL ENGINES. The Ohbox's states page with its
 * own keys bound (`keys`) and the Trash window held (`trash-refusal`), in Chromium and in WebKit (the engine the
 * Linux and macOS apps draw in). A Shift-click on a row's circle runs the range from the row the person stands on: the
 * last one picked, else the open letter, as Shift+arrow does. The forward Delete key does what Backspace does over a
 * pick, with Undo, and inside a text field it stays the field's.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser, BrowserType, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { statesPage } from "./build-states.mjs";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const ORIGIN = "https://ohbox.select.states.invalid";
const ENGINES: [string, BrowserType][] = [
  ["Chromium", chromium],
  ["WebKit", webkit],
];
let html = "";
let lists = "";
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  const states = (await import("./ohbox-states.mjs")) as { ohboxStatesPage: () => Promise<string> };
  lists = await statesPage("packages/app/test/states/filter-page.tsx");
  html = await states.ohboxStatesPage();
  for (const [name, engine] of ENGINES) browsers.set(name, await engine.launch());
}, 120_000);
afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
});

async function ohbox(name: string): Promise<Page> {
  const page = await browsers.get(name)!.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(`${ORIGIN}/?open=none&keys&trash-refusal`);
  await page.locator(".ob-scroll .oh-selection-circle").nth(4).waitFor();
  return page;
}

const circles = (page: Page) => page.locator(".ob-scroll .oh-selection-circle");
/* A circle stands beside its row in the row's slot. */
const rowOf = (circle: Element) =>
  circle.closest(".oh-row-slot")!.querySelector<HTMLElement>(".oh-row[data-id]")!.dataset.id!;
const idOf = (page: Page, n: number) => circles(page).nth(n).evaluate(rowOf);
const picked = (page: Page) =>
  page
    .locator('.ob-scroll .oh-selection-circle[aria-pressed="true"]')
    .evaluateAll((list) =>
      list.map(
        (circle) =>
          circle.closest(".oh-row-slot")!.querySelector<HTMLElement>(".oh-row[data-id]")!.dataset.id!,
      ),
    );
// Let the entire fixture fit so the comparison includes every message, even after windowing.
async function fullList(page: Page) {
  await page.setViewportSize({ width: 1440, height: 2400 });
  const port = page.locator(".ob-scroll");
  await expect.poll(async () => (await listed(page)).length).toBe(20);
  expect(await port.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  return listed(page);
}
const listed = (page: Page) =>
  page
    .locator(".ob-scroll .oh-row[data-listing][data-id]")
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.id!));
const current = (page: Page, id: string) =>
  page.locator(`.ob-scroll .oh-row[data-id="${id}"] .oh-row-open[aria-current="true"]`);
const firstFour = async (page: Page) => Promise.all([0, 1, 2, 3].map((n) => idOf(page, n)));

describe.each(ENGINES.map(([name]) => name))("picking rows with the mouse in %s", (name) => {
  it("Shift-click on a circle picks the rows from the last circle picked", async () => {
    const page = await ohbox(name);
    try {
      const four = await firstFour(page);
      await circles(page).nth(0).click();
      await circles(page)
        .nth(3)
        .click({ modifiers: ["Shift"] });
      expect(await picked(page)).toEqual(four);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("Shift-click on a circle picks the rows from the open letter", async () => {
    const page = await ohbox(name);
    try {
      const four = await firstFour(page);
      await page.locator(`.ob-scroll .oh-row[data-id="${four[0]}"]`).click();
      await current(page, four[0]!).waitFor();
      await circles(page)
        .nth(3)
        .click({ modifiers: ["Shift"] });
      expect(await picked(page)).toEqual(four);
    } finally {
      await page.close();
    }
  }, 30_000);

  it("Shift-click on a circle picks the rows from the keyboard's cursor", async () => {
    const page = await ohbox(name);
    try {
      const four = await firstFour(page);
      await page.locator(`.ob-scroll .oh-row[data-id="${four[0]}"]`).click();
      await page.keyboard.press("j");
      await current(page, four[1]!).waitFor();
      await circles(page)
        .nth(3)
        .click({ modifiers: ["Shift"] });
      expect(await picked(page)).toEqual(four.slice(1));
    } finally {
      await page.close();
    }
  }, 30_000);

  it("Shift+Down still extends the pick from the open letter, and Ctrl or Cmd-click picks one row", async () => {
    const page = await ohbox(name);
    try {
      const four = await firstFour(page);
      await page.locator(`.ob-scroll .oh-row[data-id="${four[0]}"]`).click();
      await current(page, four[0]!).waitFor();
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+ArrowDown");
      expect(await picked(page)).toEqual(four.slice(0, 3));
      await page.keyboard.press("Escape");
      expect(await picked(page)).toEqual([]);
      await circles(page)
        .nth(1)
        .click({ modifiers: ["ControlOrMeta"] });
      await circles(page)
        .nth(3)
        .click({ modifiers: ["ControlOrMeta"] });
      expect(await picked(page)).toEqual([four[1], four[3]]);
    } finally {
      await page.close();
    }
  }, 30_000);
});

describe.each(ENGINES.map(([name]) => name))("the Delete key in %s", (name) => {
  it.each(["Delete", "Backspace"])(
    "%s moves the picked rows to Trash, and Undo brings them back",
    async (key) => {
      const page = await ohbox(name);
      try {
        const before = await fullList(page);
        /* The New rows: a resurfaced row is no row the page's Trash window holds. */
        const three = (await firstFour(page)).slice(1);
        await circles(page).nth(1).click();
        await circles(page)
          .nth(3)
          .click({ modifiers: ["Shift"] });
        expect(await picked(page)).toEqual(three);
        await page.keyboard.press(key);
        const undo = page.getByRole("button", { name: "Undo" });
        await undo.waitFor({ timeout: 3_000 });
        const after = await listed(page);
        expect(after.filter((id) => three.includes(id))).toEqual([]);
        await undo.click();
        await expect.poll(() => listed(page), { timeout: 3_000 }).toEqual(before);
      } finally {
        await page.close();
      }
    },
    30_000,
  );

  it("Delete in a text field deletes the next character and leaves the picked rows", async () => {
    const page = await ohbox(name);
    try {
      const before = await fullList(page);
      const two = (await firstFour(page)).slice(0, 2);
      await circles(page).nth(0).click();
      await circles(page)
        .nth(1)
        .click({ modifiers: ["Shift"] });
      const field = page.getByRole("textbox", { name: "Search the Ohbox" });
      await field.fill("abc");
      await field.press("Home");
      await field.press("Delete");
      expect(await field.inputValue()).toBe("bc");
      expect(await picked(page)).toEqual(two);
      expect(await listed(page)).toEqual(before);
      expect(await page.getByRole("button", { name: "Undo" }).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);
});

describe.each(ENGINES.map(([name]) => name))("deleting a selection beside an open letter in %s", (name) => {
  for (const place of ["folder", "history"]) {
    it.each(["Delete", "Backspace"])(
      place + " moves only the picks with %s and undoes them together",
      async (key) => {
        const page = await browsers.get(name)!.newPage({ viewport: { width: 1440, height: 900 } });
        try {
          await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: lists }));
          await page.goto(ORIGIN + "/?place=" + place);
          const rows = page.locator(".fr-list .oh-row[data-id]");
          const ids = () => rows.evaluateAll((all) => all.map((row) => row.getAttribute("data-id")));
          await rows.nth(4).waitFor({ timeout: 5000 });
          const before = await ids();
          const picks = page.locator(".fr-list .oh-selection-circle");
          await picks.nth(2).click();
          await picks.nth(3).click();
          await page.evaluate(() => {
            const input = document.body.appendChild(document.createElement("input"));
            input.value = "abc";
            input.focus();
            input.setSelectionRange(1, 1);
          });
          await page.keyboard.press(key);
          const field = page.locator("body > input");
          expect(await field.inputValue()).toBe(key === "Delete" ? "ac" : "bc");
          expect(await page.locator('.fr-list .oh-selection-circle[aria-pressed="true"]').count()).toBe(2);
          await field.blur();
          await page.keyboard.press(key);
          await expect.poll(ids, { timeout: 2500 }).toEqual(before.filter((_, i) => i !== 2 && i !== 3));
          await page.getByRole("button", { name: "Undo", exact: true }).click({ timeout: 3000 });
          await expect.poll(ids).toEqual(before);
        } finally {
          await page.close();
        }
      },
      30000,
    );
  }
});
