/**
 * THE PHONE IS TURNED OR UNFOLDED WHILE A LETTER IS READ. The column gets another width and every letter another height;
 * the line that was being read stays where the eye left it.
 */
import { webkit, type Browser, type Page } from "@playwright/test";
import { expect, it } from "vitest";

const NARROW = { width: 320, height: 780 };
const WIDE = { width: 780, height: 780 };

/** Scrolls as a hand does, until `part` of the way is behind. */
async function wheelTo(page: Page, part: number): Promise<void> {
  const column = page.locator(".oh-sheet-scroll");
  await column.hover();
  const left = () =>
    column.evaluate((el, part) => (el.scrollHeight - el.clientHeight) * part - el.scrollTop, part);
  await expect
    .poll(
      async () => {
        const step = await left();
        if (Math.abs(step) > 1) await page.mouse.wheel(0, Math.max(-3_000, Math.min(3_000, step)));
        await settled(page);
        return Math.abs(await left());
      },
      { interval: 0, timeout: 20_000 },
    )
    .toBeLessThanOrEqual(1);
}

/** The column stands still and was measured after that: WebKit scrolls a wheel's way in steps. */
const settled = (page: Page) =>
  page.evaluate(async () => {
    const column = document.querySelector(".oh-sheet-scroll")!;
    for (let at = Number.NaN, still = 0; still < 6; at = column.scrollTop) {
      await new Promise((done) => requestAnimationFrame(done));
      still = column.scrollTop === at ? still + 1 : 0;
    }
  });

/** The number of the letter's line that is read next, and how far under the column's top it stands. */
const reading = (page: Page, under = 60) =>
  page.locator(".oh-sheet-scroll").evaluate((column, under) => {
    const bodies = [...column.querySelectorAll("[data-read-body]")];
    const body = bodies.find((el) => el.querySelector("iframe") ?? /Line 1 /.test(el.textContent ?? ""))!;
    // A letter with a layout of its own stands in a frame, and is measured from the frame's top.
    const frame = body.querySelector("iframe");
    const top = column.getBoundingClientRect().top - (frame?.getBoundingClientRect().top ?? 0);
    const doc = frame?.contentDocument ?? document;
    const words = doc.createTreeWalker(frame ? doc.body : body, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      const said = /^Line (\d+)/.exec(node.nodeValue ?? "");
      if (!said) continue;
      range.setStart(node, 0);
      const at = range.getBoundingClientRect().top - top;
      if (at >= under) return { line: Number(said[1]), at };
    }
    return null;
  }, under);

export function readerTurnCases(browser: () => Browser, serve: (page: Page) => Promise<string>): void {
  const opened = async (
    query: string,
    check: (page: Page) => Promise<void>,
    open = "rd-a",
    { viewport = NARROW, by = browser(), motion = "reduce" as "reduce" | "no-preference" } = {},
  ) => {
    const page = await by.newPage({ viewport, reducedMotion: motion });
    try {
      await page.goto(`${await serve(page)}/?read=1&open=${open}&viewport&device=phone${query}`);
      await page.locator("[data-body-ready]").first().waitFor();
      await settled(page);
      await check(page);
    } finally {
      await page.close();
    }
  };

  it.each([
    ["in a conversation", ""],
    ["alone", "&solo"],
  ])(
    "the line read in a long letter stays when the phone is turned and turned back (%s)",
    async (_what, query) => {
      await opened(query, async (page) => {
        await wheelTo(page, 0.5);
        const before = (await reading(page))!;
        expect(before.line).toBeGreaterThan(20);
        await page.setViewportSize(WIDE);
        await settled(page);
        const wide = (await reading(page))!;
        expect(Math.abs(wide.line - before.line), "the same lines are read").toBeLessThanOrEqual(1);
        await page.setViewportSize(NARROW);
        await settled(page);
        const back = (await reading(page))!;
        expect(back.line).toBe(before.line);
        expect(Math.abs(back.at - before.at)).toBeLessThanOrEqual(2);
      });
    },
  );

  /* On a wide window the heading stays over the letter: the line read goes on under it, not behind it. */
  it.each([
    ["plain", ""],
    ["after the heading gave up its height", "&late"],
  ])("the line read stands under the heading of a wider window (%s)", async (_what, query) => {
    await opened("", async (page) => {
      const head = () =>
        page.locator(".oh-readinghead").evaluate((el) => {
          const top = el.closest(".oh-sheet-scroll")!.getBoundingClientRect().top;
          return getComputedStyle(el).position === "sticky" ? el.getBoundingClientRect().bottom - top : 0;
        });
      if (query) await page.setViewportSize({ width: 1100, height: 780 });
      await settled(page);
      await wheelTo(page, 0.5);
      const from = (await reading(page, await head()))!;
      await page.setViewportSize(query ? NARROW : { width: 1100, height: 780 });
      await settled(page);
      const to = (await reading(page, await head()))!;
      expect(Math.abs(to.line - from.line), "the same lines are read").toBeLessThanOrEqual(1);
    });
  });

  /* Turned wide, the column fills the window for a moment before the list stands beside it: shorter than it ends up,
     and the browser cuts the scroll at that moment's end. */
  it("the end of a conversation stays when the column is shorter for a moment while it turns", async () => {
    await opened("", async (page) => {
      await wheelTo(page, 1);
      const last = () =>
        page
          .locator("[data-conv-id]")
          .last()
          .evaluate(
            (el) =>
              el.getBoundingClientRect().top - el.closest(".oh-sheet-scroll")!.getBoundingClientRect().top,
          );
      const before = await last();
      const cut = await page.locator(".oh-sheet-scroll").evaluate((column: HTMLElement) => {
        const pane = column.closest<HTMLElement>(".fr-reading")!;
        const from = column.scrollTop;
        pane.style.width = "900px";
        const cutTo = Math.min(column.scrollTop, column.scrollHeight - column.clientHeight);
        pane.style.width = "360px";
        return { from, cutTo, max: column.scrollHeight - column.clientHeight };
      });
      expect(cut.cutTo).toBeLessThan(cut.max - 100);
      expect(cut.max).toBeLessThan(cut.from);
      await settled(page);
      expect(Math.abs((await last()) - before)).toBeLessThanOrEqual(2);
    });
  });

  it("the line read stays when the window turns with a reply open under the letter", async () => {
    await opened("&solo&replying", async (page) => {
      await page.getByText("A reply being written.").waitFor();
      await wheelTo(page, 0.5);
      const before = (await reading(page))!;
      await page.setViewportSize({ width: 500, height: 780 });
      await settled(page);
      const turned = (await reading(page, 0))!;
      expect(Math.abs(turned.line - before.line), "the lines read stand there still").toBeLessThanOrEqual(1);
      await page.setViewportSize(NARROW);
      await settled(page);
      const back = (await reading(page))!;
      expect(back.line).toBe(before.line);
      expect(Math.abs(back.at - before.at)).toBeLessThanOrEqual(2);
    });
  });

  /* Opening, the reply puts the letter's sheet under the foot for one frame, where sheets are drawn tilted. */
  it("a reply opened and closed again moves nothing of the letter", async () => {
    await opened(
      "&solo&replying",
      async (page) => {
        const reply = async (stands: boolean) => {
          await page.evaluate(
            (on) => (window as unknown as { replyStands(on: boolean): void }).replyStands(on),
            stands,
          );
          await settled(page);
        };
        await reply(false);
        await wheelTo(page, 0.6);
        const before = (await reading(page))!;
        for (let time = 0; time < 4; time += 1) {
          await reply(true);
          await reply(false);
        }
        const after = (await reading(page))!;
        expect(after.line).toBe(before.line);
        expect(Math.abs(after.at - before.at)).toBeLessThanOrEqual(1);
      },
      "rd-a",
      { viewport: { width: 1000, height: 900 }, motion: "no-preference" },
    );
  });

  /* Read to its end, the letter gives up most of its height at once, and nothing is left of the line that was read. */
  it.each([
    ["alone", "&solo", "rd-a"],
    ["the last of a conversation", "", "rd-c"],
  ])(
    "a letter is seen once its quoted text is hidden again (%s)",
    async (_what, query, open) => {
      const quoted = `${query}&quoted`;
      await opened(
        quoted,
        async (page) => {
          const letter = page.locator(`[data-conv-id="${open}"]`);
          await letter.getByRole("button", { name: "Show quoted text" }).click();
          await settled(page);
          await wheelTo(page, 1);
          await letter.getByRole("button", { name: "Hide quoted text" }).click();
          await settled(page);
          const { from, to, room } = await letter.evaluate((el) => {
            const column = el.closest<HTMLElement>(".oh-sheet-scroll")!;
            const { top } = column.getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return { from: box.top - top, to: box.bottom - top, room: column.clientHeight };
          });
          expect(from, "its first line is on screen").toBeGreaterThanOrEqual(0);
          expect(to, "its end is on screen").toBeLessThanOrEqual(room);
        },
        open,
      );
    },
    60_000,
  );

  /* What a press draws anew is another text for the browser: the line read is held by its letter then. */
  it("the line read stays when the quoted text is shown after a turn", async () => {
    await opened(
      "&solo&wordy&quoted=long",
      async (page) => {
        await wheelTo(page, 1);
        await page.setViewportSize({ width: 884, height: 1104 });
        await settled(page);
        const before = (await reading(page))!;
        await page.getByRole("button", { name: "Show quoted text" }).click();
        await settled(page);
        const shown = (await reading(page))!;
        expect(shown.line).toBe(before.line);
        expect(Math.abs(shown.at - before.at)).toBeLessThanOrEqual(2);
      },
      "rd-a",
      { viewport: { width: 412, height: 915 } },
    );
  });

  /* Made wider, the column ends higher up. The browser cuts the scroll there itself and tells it after the measure. */
  it("the end of a letter is found again when the window is made wider and narrow again", async () => {
    const narrow = { width: 1000, height: 900 };
    await opened(
      "&solo&wordy&short",
      async (page) => {
        await wheelTo(page, 1);
        const top = () => page.locator(".oh-sheet-scroll").evaluate((el) => el.scrollTop);
        const before = await top();
        expect(before).toBeGreaterThan(50);
        await page.setViewportSize({ width: 1440, height: 900 });
        await settled(page);
        expect(await top()).toBeLessThan(before - 20);
        await page.setViewportSize(narrow);
        await settled(page);
        expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
      },
      "rd-a",
      { viewport: narrow },
    );
  });

  it("a letter that joins after a turn moves nothing of what is read at the end", async () => {
    await opened(
      "&wordy&joins",
      async (page) => {
        await wheelTo(page, 1);
        await page.setViewportSize({ width: 884, height: 1104 });
        await settled(page);
        const before = (await reading(page))!;
        const count = await page.locator("[data-conv-id]").count();
        await page.evaluate(() => (window as unknown as { letterJoins(): void }).letterJoins());
        await expect.poll(() => page.locator("[data-conv-id]").count()).toBe(count + 1);
        await settled(page);
        const joined = (await reading(page))!;
        expect(joined.line).toBe(before.line);
        expect(Math.abs(joined.at - before.at)).toBeLessThanOrEqual(2);
      },
      "rd-a",
      { viewport: { width: 412, height: 915 } },
    );
  });

  /* A wide window draws the sheets under its foot tilted, and a long one looks far shorter than it is. Read on into it,
     the place is known all the same, and its line is measured as it lies once the sheet is up. */
  it("the line read stays with motion, in a letter that came up tilted", async () => {
    const wide = { width: 1440, height: 900 };
    await opened(
      "&wordy&quoted=long",
      async (page) => {
        const column = page.locator(".oh-sheet-scroll");
        await wheelTo(page, 0);
        // Measured while the long letter's sheet stands under the foot.
        await page.setViewportSize({ ...wide, height: 500 });
        await settled(page);
        await column.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.9));
        await settled(page);
        const before = (await reading(page))!;
        expect(before.line).toBeGreaterThan(10);
        for (let turn = 0; turn < 2; turn += 1) {
          await page.setViewportSize(NARROW);
          await settled(page);
          expect(Math.abs((await reading(page))!.line - before.line)).toBeLessThanOrEqual(1);
          await page.setViewportSize({ ...wide, height: 500 });
          await settled(page);
          const back = (await reading(page))!;
          expect(back.line).toBe(before.line);
          expect(Math.abs(back.at - before.at)).toBeLessThanOrEqual(2);
        }
      },
      "rd-c",
      { viewport: wide, motion: "no-preference" },
    );
  });

  it("a short letter is whole on a wide window, and stands where it was each time the window is narrow again", async () => {
    await opened("&solo&short", async (page) => {
      await wheelTo(page, 1);
      const top = () => page.locator("[data-conv-id]").evaluate((el) => el.getBoundingClientRect().top);
      const before = await top();
      for (let turn = 0; turn < 3; turn += 1) {
        await page.setViewportSize({ width: 1100, height: 780 });
        await settled(page);
        const { from, empty } = await page.locator(".oh-sheet-scroll").evaluate((column: HTMLElement) => ({
          from:
            column.querySelector("[data-conv-id]")!.getBoundingClientRect().top -
            column.getBoundingClientRect().top,
          empty: column.style.getPropertyValue("--oh-thread-landing-room"),
        }));
        expect(from, "it is seen from its first line where it fits").toBeGreaterThanOrEqual(0);
        expect(empty, "nothing empty stands under it").toBe("");
        await page.setViewportSize(NARROW);
        await settled(page);
      }
      expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
    });
  }, 60_000);

  /* Two engines, letters on the page and in a frame of their own, whose height follows its text; a phone that is turned,
     one that is folded, and a tablet's window made as narrow as a phone. Each is read on, and the way back is exact. */
  const FLAT = { width: 844, height: 390 };
  const UPRIGHT = { width: 390, height: 844 };
  const OPEN = { width: 884, height: 1104 };
  const FOLDED = { width: 412, height: 915 };
  const TABLET = { width: 1180, height: 820 };
  it.each([
    ["turned upright", FLAT, UPRIGHT, 0.5],
    ["turned flat", UPRIGHT, FLAT, 0.5],
    ["folded", OPEN, FOLDED, 0.95],
    ["unfolded", FOLDED, OPEN, 1],
    ["a tablet's window made narrow", TABLET, UPRIGHT, 1],
    ["a narrow window made a tablet's", UPRIGHT, TABLET, 1],
  ] as const)(
    "the line read stays, and is exactly there on the way back: %s",
    async (_what, from, to, part) => {
      const other = await webkit.launch();
      try {
        for (const by of [browser(), other])
          for (const query of ["&wordy", "&wordy&framed", "&wordy&framed&solo"])
            await opened(
              query,
              async (page) => {
                const said = `${by === other ? "webkit" : "chromium"} ${query}`;
                await wheelTo(page, part);
                const before = (await reading(page))!;
                for (let turn = 0; turn < 2; turn += 1) {
                  await page.setViewportSize(to);
                  await settled(page);
                  const there = (await reading(page))!;
                  // Read to its end, a wider column stands at its own end: a few lines more are seen above.
                  expect
                    .soft(Math.abs(there.line - before.line), `${said}: the same lines are read`)
                    .toBeLessThanOrEqual(part === 1 ? 12 : 1);
                  await page.setViewportSize(from);
                  await settled(page);
                  const back = (await reading(page))!;
                  expect.soft(back.line, said).toBe(before.line);
                  expect.soft(Math.abs(back.at - before.at), said).toBeLessThanOrEqual(2);
                }
              },
              "rd-a",
              { viewport: from, by },
            );
      } finally {
        await other.close();
      }
    },
    120_000,
  );
}
