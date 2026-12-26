import { expect, type Browser, type Page } from "@playwright/test";
import { it } from "vitest";
import { dayLong } from "@ohmail/app-logic/calendar";
import { openCalRestPage } from "../states/calrest-page-open.js";

const label = {
  en: { draft: "New event", end: "End date", add: "Add", allDay: "All day" },
  de: { draft: "Neuer Termin", end: "Enddatum", add: "Hinzufügen", allDay: "Ganztägig" },
};

async function capture(page: Page, name: string) {
  if (process.env.OHMAIL_CALENDAR_CAPTURES === "1")
    await page.screenshot({ path: `build/calendar-captures/${name}.png`, animations: "disabled" });
}

export function calendarTimedTripCases(browser: () => Browser) {
  monthCases(browser);
  monthScrollCase(browser);
  phoneDragCases(browser);
  dayCase(browser);
  weekCase(browser);
}

function monthCases(browser: () => Browser) {
  it.each([
    [1440, "light", "en"],
    [1440, "dark", "de"],
    [390, "light", "de"],
    [390, "dark", "en"],
  ] as const)(
    "creates a timed range on Month at %s px in %s (%s)",
    async (width, scheme, lang) => {
      const phone = width < 500;
      const page = await browser().newPage({
        viewport: { width, height: phone ? 844 : 900 },
        hasTouch: phone,
      });
      try {
        await openCalRestPage(
          page,
          `screen=month&day=2026-11-16&viewport&record-times&scheme=${scheme}&lang=${lang}`,
        );
        const month = page.locator(".cal-mo");
        const date = (day: number) => month.locator(`[data-cal-drop-day="2026-11-${day}"]`);
        const initial = phone ? null : await month.locator(".oh-mo-weeks").evaluate((el) => el.scrollTop);
        const words = label[lang];
        const title = lang === "en" ? "Weekend trip" : "Wochenendreise";
        if (!phone) {
          const from = await date(20).boundingBox();
          const to = await date(22).boundingBox();
          if (!from || !to) throw new Error("The month drag cells are not visible");
          await page.mouse.move(from.x + from.width / 2, from.y + from.height - 5);
          await page.mouse.down();
          await page.mouse.move(to.x + to.width / 2, to.y + to.height - 5, { steps: 3 });
          await page.mouse.up();
        } else {
          await date(20).tap({ position: { x: 6, y: 8 } });
          await expect(month.locator(".cal-mo-day")).toBeVisible();
          await page.getByRole("button", { name: words.draft, exact: true }).click();
        }
        const editor = page.getByRole("dialog", { name: words.draft });
        await expect(editor).toBeVisible();
        await expect(month).toBeVisible();
        const end = editor.getByRole("button", { name: words.end });
        if (phone) {
          await end.press("Enter");
          await page.keyboard.press("ArrowRight");
          await page.keyboard.press("ArrowRight");
          await page.keyboard.press("Enter");
        }
        await expect(end).toHaveText(/22/);
        await expect(editor.getByRole("switch", { name: words.allDay })).toHaveAttribute(
          "aria-checked",
          "false",
        );
        await editor.getByRole("textbox", { name: words.draft }).fill(title);
        await expect(editor.getByText(lang === "en" ? /2 days/ : /2 Tage/)).toBeVisible();
        await capture(page, `app-${width}-${scheme}-${lang}-editor`);
        await editor.getByRole("button", { name: words.add, exact: true }).click();
        await expect(editor).toHaveCount(0);
        await expect(month.getByText(title, { exact: true })).toBeVisible();
        if (!phone) {
          await expect(month.locator('.oh-ev[data-record="new"] time')).toHaveText("09:00");
          expect(await month.locator(".oh-mo-weeks").evaluate((el) => el.scrollTop)).toBe(initial);
        }
        await capture(page, `app-${width}-${scheme}-${lang}-month`);
      } finally {
        await page.close();
      }
    },
    20_000,
  );
}
function monthScrollCase(browser: () => Browser) {
  it.each(["wheel", "edge"])(
    "restores the visible Month after scrolling by %s during a drag",
    async (mode) => {
      const page = await browser().newPage({ viewport: { width: 1440, height: 900 } });
      try {
        await openCalRestPage(page, "screen=month&day=2026-11-16&viewport&record-times");
        const area = page.locator(".oh-mo-weeks");
        const top = () => area.evaluate((el) => el.scrollTop);
        const blankCell = (last: boolean) =>
          area.evaluate((el, last) => {
            const viewport = el.getBoundingClientRect();
            const cells = [...el.querySelectorAll<HTMLElement>(".oh-mo-cell")];
            if (last) cells.reverse();
            for (const cell of cells) {
              const rect = cell.getBoundingClientRect();
              const x = rect.x + rect.width / 2;
              const y = rect.y + rect.height * 0.65;
              if (
                y > viewport.top + 70 &&
                y < viewport.bottom - 70 &&
                document.elementFromPoint(x, y) === cell
              )
                return { x, y, day: cell.dataset.calDropDay! };
            }
            throw new Error("No visible blank cell");
          }, last);
        await expect.poll(top).toBeGreaterThan(1000);
        const initial = await top();
        const start = await blankCell(false);
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + 8, start.y, { steps: 2 });
        await expect(page.locator(".cal-body-view[data-cal-range-held]")).toHaveCount(1);
        if (mode === "wheel") await page.mouse.wheel(0, 500);
        else {
          const viewport = (await area.boundingBox())!;
          await page.mouse.move(start.x, viewport.y + viewport.height - 18);
        }
        await expect.poll(top).toBeGreaterThan(initial + (mode === "wheel" ? 400 : 100));
        const end = await blankCell(true);
        await page.mouse.move(end.x, end.y);
        await expect(page.locator(".cal-body-view[data-cal-range-held]")).toHaveCount(1);
        await page.mouse.up();
        const editor = page.getByRole("dialog", { name: "New event" });
        await expect(editor).toBeVisible();
        const endDate = editor.getByRole("button", { name: "End date" });
        await endDate.press("Enter");
        await expect(
          page
            .getByRole("dialog", { name: "End date" })
            .getByRole("gridcell", { selected: true })
            .getByRole("button", { name: dayLong(end.day, "en", "2026") }),
        ).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect.poll(top).toBe(initial);
        await page.keyboard.press("Escape");
        await expect(editor).toHaveCount(0);
        await expect.poll(top).toBe(initial);
      } finally {
        await page.close();
      }
    },
    20_000,
  );
}

function dayCase(browser: () => Browser) {
  it("extends a Day selection into tomorrow while keeping the original day behind the editor", async () => {
    const page = await browser().newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openCalRestPage(page, "screen=day&day=2026-11-12&viewport&record-times");
      const time = (day: number) =>
        page.locator(`[data-cal-drop-kind="time"][data-cal-drop-day="2026-11-${day}"]`);
      const area = page.locator("[data-today-scroll]");
      const column = await time(12).boundingBox();
      const viewport = await area.boundingBox();
      if (!column || !viewport) throw new Error("The day grid is not visible");
      const y = viewport.y + viewport.height / 2;
      await page.mouse.move(column.x + column.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(column.x + column.width - 8, y, { steps: 3 });
      await expect(time(13)).toHaveCount(1);
      await expect(time(13).locator('.oh-ev[data-drag="copy"][data-before]')).toBeVisible();
      await page.mouse.move(column.x + column.width / 2, y + 30);
      await page.mouse.up();
      const editor = page.getByRole("dialog", { name: "New event" });
      await expect(editor.getByRole("button", { name: "Event date" })).toHaveText(/12/);
      await expect(editor.getByRole("button", { name: "End date" })).toHaveText(/13/);
      await expect(time(12)).toHaveCount(1);
      await capture(page, "app-day-continued-draft");
    } finally {
      await page.close();
    }
  }, 15_000);
}
function weekCase(browser: () => Browser) {
  it("draws and saves the three parts of a timed trip selected in Week", async () => {
    const page = await browser().newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openCalRestPage(page, "screen=week&day=2026-11-16&viewport&record-times");
      const day = (n: number) =>
        page.locator(`[data-cal-drop-kind="time"][data-cal-drop-day="2026-11-${n}"]`);
      const friday = await day(20).boundingBox();
      const sunday = await day(22).boundingBox();
      if (!friday || !sunday) throw new Error("The week columns are not visible");
      await page.mouse.move(friday.x + friday.width / 2, friday.y + (friday.height * 18) / 24);
      await page.mouse.down();
      await page.mouse.move(sunday.x + sunday.width / 2, sunday.y + (sunday.height * 11) / 24, { steps: 6 });
      await expect(day(20).locator('[data-drag="copy"][data-after]:not([data-before])')).toHaveCount(1);
      await expect(day(21).locator('[data-drag="copy"][data-before][data-after]')).toBeVisible();
      await expect(day(22).locator('[data-drag="copy"][data-before]:not([data-after])')).toBeVisible();
      await page.mouse.up();
      const editor = page.getByRole("dialog", { name: "New event" });
      await expect(editor.getByText("1 day, 17 hours", { exact: true })).toBeVisible();
      await editor.getByRole("textbox", { name: "New event" }).fill("Weekend trip");
      await editor.getByRole("button", { name: "Add", exact: true }).click();
      const chips = page.locator('.oh-ev[data-record="new"]');
      await expect(chips).toHaveCount(3);
      const visibleTitles = await chips.evaluateAll((els) => {
        const top = els[0]!.closest(".oh-tg-scroll")!.getBoundingClientRect().top;
        return els.map((el) => el.querySelector(".oh-ev-t")!.getBoundingClientRect().top >= top);
      });
      expect(visibleTitles).toEqual([true, true, true]);
      const parts = await page.locator('.oh-ev[data-record="new"]').evaluateAll((els) =>
        els.map((el) => ({
          title: el.querySelector(".oh-ev-tt")?.textContent,
          corners: [getComputedStyle(el).borderTopLeftRadius, getComputedStyle(el).borderBottomLeftRadius],
        })),
      );
      expect(parts.map((part) => part.title)).toEqual(["Weekend trip", "Weekend trip", "Weekend trip"]);
      expect(parts.map((part) => part.corners.map((r) => Number.parseFloat(r) === 0))).toEqual([
        [false, true],
        [true, true],
        [true, false],
      ]);
      await capture(page, "app-week-timed-trip");
    } finally {
      await page.close();
    }
  }, 15_000);
}

function phoneDragCases(browser: () => Browser) {
  for (const surface of ["grid", "agenda"]) phoneDragOn(browser, surface);
}

function phoneDragOn(browser: () => Browser, surface: string) {
  it.each([
    ["move", 14, "20261114T211500", "20261115T084500"],
    ["start", 11, "20261111T211500", "20261113T084500"],
    ["end", 15, "20261112T211500", "20261115T084500"],
  ])("can %s a timed trip by touch in phone Month " + surface, async (handle, day, start, end) => {
    const page = await browser().newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await openCalRestPage(page, "screen=month&day=2026-11-12&viewport&record-times&state=range");
      const first = page.locator('.oh-mo-cell[data-cal-drop-day="2026-11-12"]');
      if (surface === "agenda") await first.tap({ position: { x: 6, y: 8 } });
      const month = page.locator(surface === "agenda" ? ".cal-mo-day" : ".cal-mo-grid");
      const row = month.locator('[data-record="ev-night-watch"]');
      await expect(row).toBeVisible();
      const grip = handle === "move" ? row : row.locator(`[data-cal-resize="${handle}"]`);
      await expect(grip).toBeVisible({ timeout: 1500 });
      const date = page.locator(`[data-cal-drop-day="2026-11-${day}"]`);
      const point = async (el: typeof row) => {
        const box = await el.boundingBox();
        if (!box) throw new Error("The drag target is outside the view");
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const touch = await page.context().newCDPSession(page);
      const source = await point(grip);
      if (surface === "grid" && handle === "move") source.x = (await point(first)).x;
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [source] });
      await expect(row).toHaveAttribute("data-drag", "lifted");
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [await point(date)] });
      await expect(date).toHaveAttribute("data-cal-drop-active", "");
      await expect(page.locator(".cal-drag-when")).toContainText("08:45");
      if (handle === "end") await capture(page, "phone-month-resize-" + surface);
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect
        .poll(async () => {
          const written = await page.locator("body").getAttribute("data-written-times");
          return written ? JSON.parse(written) : null;
        })
        .toEqual({
          start: { kind: "zoned", value: start, zone: "Europe/Zurich" },
          end: { kind: "zoned", value: end, zone: "Europe/Zurich" },
        });
      await expect(page.locator(".cal-mo[data-device=phone]")).toBeVisible();
    } finally {
      await page.close();
    }
  });
}
