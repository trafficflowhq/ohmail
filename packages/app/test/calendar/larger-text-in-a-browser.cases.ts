import type { Browser, Page } from "@playwright/test";
import { expect, it } from "vitest";
import { openCalRestPage } from "../states/calrest-page-open.js";

/**
 * A PHONE'S LARGER TEXT. Android makes the app's words larger and leaves every length as it is drawn;
 * `text-size-adjust` on a phone's page does the same in this browser.
 */
const SIZES = [1.3, 1.5, 2];

async function textAt(page: Page, scale: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.setProperty("text-size-adjust", `${size * 100}%`);
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, scale);
}

/** How far the words of each `box` stand in from its four sides; below zero they are outside. */
function roomIn(page: Page, box: string) {
  return page.locator(box).evaluateAll((found) =>
    found.map((el) => {
      const words = document.createRange();
      words.selectNodeContents(el);
      const [at, edge] = [words.getBoundingClientRect(), el.getBoundingClientRect()];
      return {
        said: el.textContent,
        left: at.left - edge.left,
        right: edge.right - at.right,
        above: at.top - edge.top,
        below: edge.bottom - at.bottom,
      };
    }),
  );
}

export function calendarLargerTextCases(browser: () => Browser): void {
  async function phone(query: string, ready: string, check: (page: Page) => Promise<void>, width = 360) {
    const context = await browser().newContext({
      viewport: { width, height: 700 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const page = await context.newPage();
      await openCalRestPage(page, `viewport&${query}&device=phone`);
      await page.locator(ready).first().waitFor();
      await check(page);
    } finally {
      await context.close();
    }
  }

  it.each(["paper", "mono"])(
    "the hours of a day stand whole inside the sheet at every text size (%s)",
    async (face) => {
      await phone(`screen=day&day=2026-11-12&face=${face}`, ".oh-tg-hr", async (page) => {
        const least = () =>
          page
            .locator(".oh-tg-hr")
            .evaluateAll((hours) => Math.min(...hours.map((hour) => hour.getBoundingClientRect().left)));
        const column = () => page.locator(".oh-tg-axis").evaluate((axis) => axis.offsetWidth);
        const usual = await column();
        // Late in the evening the current time takes the last hour's place: the others still tell the width.
        await page
          .locator(".oh-tg-hr:not([data-second])")
          .last()
          .evaluate((hour) => hour.remove());
        for (const size of SIZES) {
          await textAt(page, size);
          await expect.poll(least, { message: `at ${size}` }).toBeGreaterThanOrEqual(0);
        }
        await textAt(page, 1);
        await expect.poll(column, { message: "the usual column is back" }).toBe(usual);
      });
    },
    60_000,
  );

  it.each(["paper", "mono"])(
    "the hours of two time zones stand whole and clear of each other at every text size (%s)",
    async (face) => {
      await phone(
        `screen=day&day=2026-11-12&zone2=1&face=${face}`,
        ".oh-tg-hr[data-second]",
        async (page) => {
          const gaps = () =>
            page.locator(".oh-tg-axis").evaluate((axis) => {
              const at = (which: string) =>
                [...axis.querySelectorAll(which)].map((hour) => hour.getBoundingClientRect());
              const second = at(".oh-tg-hr[data-second]");
              return Math.min(
                ...second.map((hour) => hour.left),
                Math.min(...at(".oh-tg-hr:not([data-second])").map((hour) => hour.left)) -
                  Math.max(...second.map((hour) => hour.right)),
              );
            });
          const column = () => page.locator(".oh-tg-axis").evaluate((axis) => axis.offsetWidth);
          expect(await column(), "the usual column").toBe(96);
          for (const size of [1, ...SIZES]) {
            await textAt(page, size);
            await expect.poll(gaps, { message: `at ${size}` }).toBeGreaterThanOrEqual(0);
          }
          await textAt(page, 1);
          await expect.poll(column, { message: "the usual column is back" }).toBe(96);
        },
      );
    },
    60_000,
  );

  it("the arrow after a long month takes a press on its whole box", async () => {
    await phone("screen=month&day=2026-09-12", ".oh-calhead-goto", async (page) => {
      for (const size of [1, 1.3]) {
        await textAt(page, size);
        const pressed = await page
          .locator('.oh-calhead-part[data-part="before"] button')
          .evaluate((arrow) => {
            const at = arrow.getBoundingClientRect();
            return [1, at.width / 2, at.width - 1].map(
              (x) =>
                document.elementFromPoint(at.left + x, at.top + at.height / 2)?.closest("button") === arrow,
            );
          });
        expect(pressed, `at ${size}`).toEqual([true, true, true]);
      }
    });
  }, 60_000);

  it("a number in the month stands inside its circle at every text size", async () => {
    await phone("screen=month&day=2026-11-12", ".oh-mo-n[data-today] .oh-mo-disc", async (page) => {
      for (const size of [1, ...SIZES]) {
        await textAt(page, size);
        const discs = await roomIn(page, ".oh-mo-n:is([data-today], [data-picked]) .oh-mo-disc");
        expect(discs).toHaveLength(2);
        for (const { said, left, right, above, below } of discs) {
          expect.soft(Math.min(left, right), `${said} at ${size}`).toBeGreaterThanOrEqual(0);
          expect.soft(Math.abs(above - below), `${said} in the middle at ${size}`).toBeLessThan(2);
        }
      }
    });
  }, 60_000);

  it("the days over a day's hours stand in the middle of their boxes at every text size", async () => {
    await phone("screen=day&day=2026-11-12", ".oh-mini-disc", async (page) => {
      for (const size of [1, ...SIZES]) {
        await textAt(page, size);
        for (const box of [".oh-mini-wd", ".oh-mini-disc"]) {
          const all = await roomIn(page, box);
          expect(all.length).toBeGreaterThanOrEqual(7);
          for (const { said, above, below } of all)
            expect.soft(Math.abs(above - below), `${said} at ${size}`).toBeLessThan(2);
        }
      }
    });
  }, 60_000);

  it.each([
    [360, 1],
    [360, 1.5],
    [390, 1.3],
    [412, 2],
  ])(
    "a month's name stands whole with its dot, and every month's head is as high (%i wide, %f)",
    async (width, size) => {
      const heads: number[] = [];
      for (const day of ["2026-05-12", "2026-09-12", "2027-05-12", "2027-09-12"])
        await phone(
          `screen=month&day=${day}`,
          ".oh-calhead-goto",
          async (page) => {
            await textAt(page, size);
            const title = await page.locator(".oh-calhead-goto").evaluate((el) => {
              const words = document.createRange();
              words.selectNodeContents(el.firstChild!);
              const dot = el.querySelector(".oh-dot")!.getBoundingClientRect();
              const last = [...words.getClientRects()].at(-1)!;
              return {
                cut: el.scrollWidth - el.clientWidth,
                dotBeside: dot.bottom <= last.bottom && dot.top >= last.top,
              };
            });
            expect.soft(title, day).toEqual({ cut: 0, dotBeside: true });
            heads.push(await page.locator(".oh-calhead").evaluate((head) => head.offsetHeight));
          },
          width,
        );
      expect(heads[1], "September's head is as high as May's").toBe(heads[0]);
      expect(heads[3], "and with the year beside them").toBe(heads[2]);
    },
    60_000,
  );

  it.each([448, 480, 640])(
    "the arrows stay under the finger at the turn of the year in a wider phone's head (%i wide)",
    async (width) => {
      const stands: (number | undefined)[][] = [];
      for (const day of ["2026-12-12", "2027-01-12"])
        await phone(
          `screen=month&day=${day}`,
          ".oh-calhead-goto",
          async (page) => {
            const arrows = ["before", "after"].map(async (part) =>
              page.locator(`.oh-calhead-part[data-part="${part}"] button`).boundingBox(),
            );
            const height = await page.locator(".oh-calhead").evaluate((head) => head.offsetHeight);
            stands.push([...(await Promise.all(arrows)).map((at) => at?.x), height]);
          },
          width,
        );
      expect(stands[0]!.every((x) => x !== undefined)).toBe(true);
      expect(stands[1], "January of the next year stands as December does").toEqual(stands[0]);
    },
    60_000,
  );

  it.each(["en", "de"])(
    "the ways on over an invitation stay on the sheet at every text size (%s)",
    async (lang) => {
      await phone(`screen=agenda&day=2026-11-12&lang=${lang}`, ".cal-invitation-nav", async (page) => {
        for (const size of [1, ...SIZES]) {
          await textAt(page, size);
          const ways = await page.locator(".cal-invitation-head").evaluate((head) => {
            const [sheet, words] = [
              head.getBoundingClientRect(),
              head.querySelector(".cal-invitation-picker")!.getBoundingClientRect(),
            ];
            const buttons = [...head.querySelectorAll(".cal-invitation-nav button")];
            return buttons.map((button) => {
              const at = button.getBoundingClientRect();
              return {
                inside: at.right <= sheet.right && at.left >= sheet.left,
                clear: at.left >= words.right || at.top >= words.bottom - 1,
                touch: at.width >= 44 && at.height >= 44,
              };
            });
          });
          expect.soft(ways, `at ${size}`).toEqual(Array(3).fill({ inside: true, clear: true, touch: true }));
        }
      });
    },
    60_000,
  );

  it("an event's tile shows whole lines of its title only, at every text size", async () => {
    await phone(
      "screen=week&device=fold&day=2026-11-12",
      '.oh-ev[data-size="block"]',
      async (page) => {
        const tile = page.locator('.oh-ev[data-size="block"]', { hasText: "Lunch" });
        const look = () =>
          tile.evaluate((block) => {
            const words = document.createRange();
            words.selectNodeContents(block.querySelector(".oh-ev-tt")!);
            const lines = new Set([...words.getClientRects()].map((line) => Math.round(line.bottom)));
            return { lines: lines.size, inside: Math.max(...lines) <= block.getBoundingClientRect().bottom };
          });
        expect(await look()).toEqual({ lines: 2, inside: true });
        for (const [size, lines] of [
          [1.3, 1],
          [1.5, 1],
          [2, 1],
          [1, 2],
        ] as const) {
          await textAt(page, size);
          await expect.poll(look, { message: `at ${size}` }).toEqual({ lines, inside: true });
        }
      },
      840,
    );
  }, 60_000);
}
