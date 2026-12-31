import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

const pw = createRequire(resolve("package.json"))("@playwright/test") as typeof import("@playwright/test");
let script: string;
let styles: string;

beforeAll(async () => {
  const { outputFiles } = await build({
    entryPoints: ["apps/webapp/test/composer-menus/page.tsx"],
    outfile: "reply.js",
    write: false,
    bundle: true,
    jsx: "automatic",
    conditions: ["ohmail-source"],
    loader: { ".woff2": "dataurl" },
  });
  script = outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  styles = outputFiles.find((file) => file.path.endsWith(".css"))!.text;
}, 60_000);

async function open(page: Page, device: "desktop" | "phone", query = "", scheme?: "light" | "dark") {
  /* A letter can be planned at most a year ahead: the page's day stands before the one it offers first. */
  await page.clock.setFixedTime("2098-12-20T12:00:00Z");
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/reply.js") return route.fulfill({ contentType: "application/javascript", body: script });
    if (path === "/reply.css") return route.fulfill({ contentType: "text/css", body: styles });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" data-face="paper" data-device="${device}"
        data-touch="${device === "phone" ? 1 : 0}"${scheme ? ` data-theme="${scheme}" data-scheme="${scheme}"` : ""}><head><meta charset="utf-8">
        <link rel="stylesheet" href="/reply.css"><style>
        html, body { height: 100% } body { margin: 0 } #root { display: flex; flex-direction: column; height: 100vh }
        </style></head><body><main id="root" class="oh-root"></main><script src="/reply.js"></script></body></html>`,
    });
  });
  await page.goto(`https://composer.example.com/${query}`);
}

async function pickOverSend(page: Page, last: Locator) {
  const row = (await last.boundingBox())!;
  const send = (await page.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
  const left = Math.max(row.x, send.x);
  const right = Math.min(row.x + row.width, send.x + send.width);
  const top = Math.max(row.y, send.y);
  const bottom = Math.min(row.y + row.height, send.y + send.height);
  expect(right).toBeGreaterThan(left);
  expect(bottom).toBeGreaterThan(top);
  const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
  await expect
    .poll(() =>
      last.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point),
    )
    .toBe(true);
  await page.mouse.click(point.x, point.y);
}

it.each([
  { engine: pw.chromium, surface: "Chromium", width: 390 },
  ...(process.env.COMPOSER_WEBKIT === "1"
    ? [{ engine: pw.webkit, surface: "WebKit", width: 320 }]
    : []),
])("keeps earlier lines still while editing at the end in $surface", async ({ engine, width }) => {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 550 } });
    await open(page, "desktop", "?write");
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.click();
    const letter =
      "The morning train crossed the valley before sunrise and stopped beside the river where the road turns north " +
      "past the old station and follows the water into the village.";
    await page.keyboard.insertText(letter);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const earlierLines = () =>
      editor.locator("p").evaluate((paragraph) => {
        const text = paragraph.firstChild!;
        const range = document.createRange();
        const bounds = paragraph.getBoundingClientRect();
        const lines: number[] = [];
        let previousTop: number | undefined;
        for (let index = 0; index < 120; index++) {
          range.setStart(text, index);
          range.setEnd(text, index + 1);
          const top = range.getBoundingClientRect().top;
          if (top !== previousTop) lines.push(index);
          previousTop = top;
        }
        return { width: bounds.width, lines };
      });
    const before = await earlierLines();
    expect(before.lines.length).toBeGreaterThan(2);
    await page.keyboard.insertText(" afternoon");
    expect(await editor.textContent()).toBe(letter + " afternoon");
    expect(await earlierLines()).toEqual(before);
    await page.keyboard.press("Backspace");
    expect(await editor.textContent()).toBe(letter + " afternoo");
    expect(await earlierLines()).toEqual(before);
    await editor.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "n near the river.");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    expect(await editor.textContent()).toBe(letter + " afternoon near the river.");
    expect(await earlierLines()).toEqual(before);
  } finally {
    await browser.close();
  }
}, 30_000);

describe.each([
  { surface: "web", engine: pw.chromium, width: 1440, height: 900, phone: false },
  ...(process.env.COMPOSER_WEBKIT === "1"
    ? [{ surface: "desktop WebKit", engine: pw.webkit, width: 1440, height: 900, phone: false }]
    : []),
  { surface: "phone web", engine: pw.chromium, width: 390, height: 844, phone: true },
])("$surface composer", ({ surface, engine, width, height, phone }) => {
  it("can scroll the From menu and pick the last address above the action pill", async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone });
      await open(page, phone ? "phone" : "desktop");
      await page.getByRole("button", { name: /choose another address/ }).click();
      const menu = page.getByRole("menu", { name: "From" });
      const last = menu.getByRole("menuitemradio", { name: "sender-40@example.com" });
      await last.waitFor();
      expect(await menu.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
        await menu.evaluate((element) => element.clientHeight),
      );
      await menu.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const screenshots = process.env.COMPOSER_SCREENSHOTS;
      if (surface === "web" && screenshots) {
        await page.screenshot({ path: screenshots, animations: "disabled" });
      }
      const bounds = (await menu.boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      if (phone) {
        await last.tap({ timeout: 2000 });
      } else {
        await pickOverSend(page, last);
      }
      await page.getByRole("button", { name: /From sender-40/ }).waitFor();
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("can pick the last To suggestion, then open and use Send later", async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone });
      await open(page, phone ? "phone" : "desktop", "?compact");
      const to = page.getByRole("combobox", { name: "To" });
      await to.fill("contact");
      const last = page.getByRole("option", { name: /contact-18@example.com/ });
      await last.waitFor();
      await last.scrollIntoViewIfNeeded();
      if (phone) await last.tap({ timeout: 2000 });
      else await last.click({ timeout: 2000 });
      expect(await to.inputValue()).toBe("contact-18@example.com");

      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: "Send later" }).click({ timeout: 2000 });
      const schedule = page.getByRole("dialog", { name: "Send later" });
      await schedule.getByRole("menuitem", { name: /Pick a date and time/ }).click({ timeout: 2000 });
      const confirm = schedule.getByRole("button", { name: "Schedule send" });
      await confirm.click({ timeout: 2000 });
      await page.getByRole("status", { name: "Schedule result" }).waitFor();
    } finally {
      await browser.close();
    }
  }, 30_000);
});

describe("composer popovers in the reader", () => {
  it.each(["light", "dark"] as const)("preserves the phone inline Reply footer in %s", async (scheme) => {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        colorScheme: scheme,
      });
      await open(page, "phone", "?scope=phone", scheme);
      const sheet = page.getByRole("region", { name: "Reading", exact: true });
      await sheet.getByRole("button", { name: "Send", exact: true }).waitFor();
      const gaps = await sheet.locator(":scope > .oh-sheet-foot").evaluate((foot) => {
        const sheet = foot.parentElement!.getBoundingClientRect();
        const bar = foot.getBoundingClientRect();
        return {
          bottom: Math.round(sheet.bottom - bar.bottom),
          right: Math.round(sheet.right - bar.right),
          marginEnd: getComputedStyle(foot).marginBlockEnd,
        };
      });
      expect(gaps).toEqual({ bottom: 16, right: 0, marginEnd: "16px" });
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("leaves the active To field in sight when suggestions open upward", async () => {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      await open(page, "phone", "?lower");
      const to = page.getByRole("combobox", { name: "To" });
      await to.fill("contact");
      const line = page.getByRole("group", { name: "To" });
      const list = page.getByRole("listbox", { name: "Address suggestions" });
      const bounds = async () => {
        const row = (await line.boundingBox())!;
        const menu = (await list.boundingBox())!;
        return menu.y + menu.height - row.y;
      };
      await expect.poll(bounds).toBeLessThanOrEqual(1);
      expect(await to.evaluate((el) => document.activeElement === el)).toBe(true);
      await to.press("x");
      expect(await to.inputValue()).toBe("contactx");
    } finally {
      await browser.close();
    }
  }, 30_000);

  it.each([
    { scope: "phone", name: "Reading column", phone: true },
    { scope: "reply-run", name: "Reply run", phone: false },
  ])(
    "keeps From and To inside the $scope modal",
    async ({ scope, name, phone }) => {
      const browser = await pw.chromium.launch();
      try {
        const page = await browser.newPage({
          viewport: { width: phone ? 390 : 1440, height: 844 },
          hasTouch: phone,
        });
        await open(page, phone ? "phone" : "desktop", `?scope=${scope}`);
        const modal = page.getByRole("dialog", { name });
        await modal.getByRole("button", { name: /choose another address/ }).click({ timeout: 3000 });
        await page.getByRole("menu", { name: "From" }).waitFor({ timeout: 2000 });
        expect.soft(await modal.getByRole("menu", { name: "From" }).count()).toBe(1);
        await page.keyboard.press("Escape");
        await modal.getByRole("combobox", { name: "To" }).fill("contact");
        const nameOfFirst = /contact-1@example.com/;
        await page.getByRole("option", { name: nameOfFirst }).waitFor({ timeout: 2000 });
        expect(await modal.getByRole("option", { name: nameOfFirst }).count()).toBe(1);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  it.each(["?report", "?report&scope=phone"])(
    "leaves Undo and the bottom of the sender menu usable together (%s)",
    async (scene) => {
      const browser = await pw.chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
        await open(page, "phone", scene);
        const choose = page.getByRole("button", { name: /choose another address/ });
        await choose.tap();
        const menu = page.getByRole("menu", { name: "From" });
        const last = menu.getByRole("menuitemradio", { name: "sender-40@example.com" });
        await menu.waitFor();
        const undo = page.getByRole("button", { name: "Undo" });
        await undo.tap({ trial: true, timeout: 2000 });
        const roomAboveUndo = async () => {
          const sheet = (await menu.boundingBox())!;
          const button = (await undo.boundingBox())!;
          return sheet.y + sheet.height - button.y;
        };
        await expect.poll(roomAboveUndo).toBeLessThanOrEqual(1);
        await last.tap({ timeout: 2000 });
        const selected = page.getByRole("button", { name: /From sender-40/ });
        await selected.tap();
        await menu.waitFor();
        await undo.tap({ timeout: 2000 });
        await page.getByRole("status", { name: "Undo result" }).waitFor();
        expect(await menu.isVisible()).toBe(true);
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  it.each(["?report", "?report&scope=phone"])(
    "keeps To options and Undo tappable together (%s)",
    async (scene) => {
      const browser = await pw.chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
        await open(page, "phone", scene);
        const to = page.getByRole("combobox", { name: "To" });
        await to.fill("contact");
        const suggestions = page.getByRole("listbox", { name: "Address suggestions" });
        const report = page.getByRole("status").filter({ hasText: "Draft discarded" });
        const last = suggestions.getByRole("option", { name: /contact-18@example.com/ });
        await last.waitFor();
        await report.waitFor();
        await expect
          .poll(async () => {
            const list = (await suggestions.boundingBox())!;
            const toast = (await report.boundingBox())!;
            return list.y + list.height - toast.y;
          })
          .toBeLessThanOrEqual(1);
        const undo = report.getByRole("button", { name: "Undo" });
        await undo.tap({ trial: true, timeout: 2000 });
        await last.tap({ timeout: 2000 });
        expect(await to.inputValue()).toBe("contact-18@example.com");

        await to.fill("contact");
        await suggestions.waitFor();
        await undo.tap({ timeout: 2000 });
        await page.getByRole("status", { name: "Undo result" }).waitFor();
      } finally {
        await browser.close();
      }
    },
    30_000,
  );

  it("keeps the keyboard-selected recipient visible when Undo arrives", async () => {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      await open(page, "phone", "?scope=phone");
      const to = page.getByRole("combobox", { name: "To" });
      await to.fill("contact");
      const list = page.getByRole("listbox", { name: "Address suggestions" });
      await list.waitFor();
      await to.press("ArrowUp");
      const selected = list.getByRole("option", { selected: true });
      const visible = () => selected.evaluate((row) => {
        const bounds = row.getBoundingClientRect();
        const port = row.closest('[role="listbox"]')!.getBoundingClientRect();
        return bounds.top >= port.top - 1 && bounds.bottom <= port.bottom + 1;
      });
      await expect.poll(visible).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("show-report")));
      const report = page.getByRole("status").filter({ hasText: "Draft discarded" });
      await report.waitFor();
      await expect.poll(async () => {
        const { y, height } = (await list.boundingBox())!;
        return y + height - (await report.boundingBox())!.y;
      }).toBeLessThanOrEqual(1);
      await expect.poll(visible).toBe(true);
      await to.press("Enter");
      expect(await to.inputValue()).toBe("contact-18@example.com");
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("reveals keyboard focus in the sender menu without scrolling the reader", async () => {
    const browser = await pw.chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 600 } });
      await open(page, "desktop", "?lower");
      await page.getByRole("button", { name: /choose another address/ }).click();
      const reader = page.getByRole("region", { name: "Conversation" });
      const before = await reader.evaluate((el) => el.scrollTop);
      const menu = page.getByRole("menu", { name: "From" });
      const visibleFocus = async (address: string) => {
        const row = menu.getByRole("menuitemradio", { name: address });
        expect(await row.evaluate((el) => document.activeElement === el)).toBe(true);
        const a = (await row.boundingBox())!;
        const b = (await menu.boundingBox())!;
        expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
        expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
      };
      await page.keyboard.press("End");
      await visibleFocus("sender-40@example.com");
      await page.keyboard.press("ArrowDown");
      await visibleFocus("sender-1@example.com");
      expect(await reader.evaluate((el) => el.scrollTop)).toBe(before);
    } finally {
      await browser.close();
    }
  }, 30_000);
});

for (const room of ["desktop", "phone"] as const) {
  it(`books the day the keys rest on, in this month and the next (${room})`, async () => {
    const browser = await pw.chromium.launch({ headless: process.env.OHMAIL_TEST_HEADED !== "1" });
    try {
      for (const [keys, month, date] of [
        [["ArrowRight"], 0, 2],
        [["ArrowRight", "PageDown"], 1, 2],
      ] as const) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
        await open(page, room, "?compact");
        await page.getByRole("button", { name: "More", exact: true }).click();
        await page.getByRole("menuitem", { name: "Send later" }).click();
        const schedule = page.getByRole("dialog", { name: "Send later" });
        await schedule.getByRole("menuitem", { name: /Pick a date and time/ }).click();
        const word = schedule.getByRole("button", { name: /^(Day|Date)/ });
        await word.click();
        // A finger's press leaves the keys on the word: there they are put on the chosen day by hand.
        await schedule.getByRole("gridcell", { selected: true }).getByRole("button").focus();
        for (const key of keys) await page.keyboard.press(key);
        /* The month draws before the keys stand on its day: a slow machine is a frame or two behind. */
        const day = `\\b${date} ${month ? "February" : "January"}`;
        await page.waitForFunction((text) => new RegExp(text).test(document.activeElement?.getAttribute("aria-label") ?? ""), day);
        const held = await page.evaluate(() => document.activeElement!.getAttribute("aria-label"));
        expect(held).toMatch(new RegExp(`\\b${date} ${month ? "February" : "January"}`));
        const chosen = schedule.getByRole("gridcell", { selected: true }).getByRole("button");
        expect(await chosen.getAttribute("aria-label")).toBe(held);
        await page.keyboard.press("ControlOrMeta+Enter");
        const result = page.getByRole("status", { name: "Schedule result" });
        await result.waitFor();
        const at = new Date((await result.getAttribute("data-at"))!);
        expect([at.getUTCMonth(), at.getUTCDate()]).toEqual([month, date]);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  }, 60_000);
}

it.each(["13:3", "25:00", ""])("leaves the unread hour %j to the arrows and to the send keys", async (typed) => {
  const browser = await pw.chromium.launch({ headless: process.env.OHMAIL_TEST_HEADED !== "1" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    await open(page, "desktop");
    await page.getByRole("button", { name: "Send later", exact: true }).press("Enter");
    const schedule = page.getByRole("dialog", { name: "Send later" });
    await page.keyboard.press("4");
    const time = schedule.getByLabel("Time", { exact: true });
    await time.fill(typed);
    for (const key of ["ArrowDown", "ArrowUp"]) {
      await time.press(key);
      expect(await time.inputValue()).toBe(typed);
    }
    expect(await schedule.getByRole("button", { name: "Schedule send" }).isDisabled()).toBe(true);
    await time.press("ControlOrMeta+Enter");
    expect(await page.getByRole("status", { name: "Schedule result" }).count()).toBe(0);
    expect(await schedule.isVisible()).toBe(true);
  } finally {
    await browser.close();
  }
}, 30_000);

it.each([{ isComposing: true }, { keyCode: 229 }])("leaves the send keys to an input method at work (%j)", async (at) => {
  const browser = await pw.chromium.launch({ headless: process.env.OHMAIL_TEST_HEADED !== "1" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    await open(page, "desktop");
    await page.getByRole("button", { name: "Send later", exact: true }).press("Enter");
    const schedule = page.getByRole("dialog", { name: "Send later" });
    await page.keyboard.press("4");
    const time = schedule.getByLabel("Time", { exact: true });
    await time.fill("13:30");
    await time.evaluate((input, how) => {
      const keys = { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true, ...how };
      input.dispatchEvent(new KeyboardEvent("keydown", keys));
    }, at);
    expect(await page.getByRole("status", { name: "Schedule result" }).count()).toBe(0);
    expect(await schedule.isVisible()).toBe(true);
    await time.press("ControlOrMeta+Enter");
    await page.getByRole("status", { name: "Schedule result" }).waitFor();
  } finally {
    await browser.close();
  }
}, 30_000);

it("steps the Send later hour along its list by the arrows and confirms the edited time", async () => {
  const browser = await pw.chromium.launch({ headless: process.env.OHMAIL_TEST_HEADED !== "1" });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
    await open(page, "desktop");
    await page.getByRole("button", { name: "Send later", exact: true }).press("Enter");
    const schedule = page.getByRole("dialog", { name: "Send later" });
    await page.keyboard.press("4");
    const time = schedule.getByLabel("Time", { exact: true });
    await time.fill("13:30");
    await time.click({ position: { x: 10, y: 12 } });
    await page.getByRole("dialog", { name: "Time", exact: true }).waitFor();
    await page.keyboard.press("ArrowDown");
    expect(await time.inputValue()).toBe("13:45");
    await page.keyboard.press("ControlOrMeta+Enter");
    const result = page.getByRole("status", { name: "Schedule result" });
    await result.waitFor();
    expect(await result.getAttribute("data-at")).toBe(new Date(Date.UTC(2099, 0, 1, 13, 45)).toISOString());
  } finally {
    await browser.close();
  }
}, 30_000);
