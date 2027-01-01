/**
 * THE OPENED LETTER STAYS WHERE IT LANDED WHILE THE LETTERS ABOVE IT GET THEIR PICTURES, in a real browser
 * (`thread-pictures-page.tsx`): a long conversation of framed replies, the embedded pictures arriving one part at a
 * time after the open, as the engine delivers them. A newest letter taller than the column stands on the reading
 * line; a shorter one rests on the action panel once measured, as a hand scroll to the end leaves it. Sample a
 * rendered layout after the column's observer has corrected it, including the deferred header before measurement.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "./reader-states.mjs";

const requireFromRoot = createRequire(resolve(process.cwd(), "package.json"));
const {
  chromium,
  expect: browserExpect,
  webkit,
} = requireFromRoot("@playwright/test") as typeof import("@playwright/test");
type Page = import("@playwright/test").Page;
type Browser = import("@playwright/test").Browser;

const ORIGIN = "https://thread-pictures.example";
const LINE_GAP = 14;
const NEWEST = "tp7";
const WIDTHS = [
  { width: 1440, height: 900, device: "desktop" },
  { width: 1100, height: 800, device: "desktop" },
  { width: 390, height: 844, device: "phone" },
] as const;
type Painted = { t: number; gap: number; end: number; gapAtPanel: number; ready: boolean };
/** Far enough above the panel for its own clearance, and no room left empty under the letter. */
const RESTS = { min: 0, max: 64 };

const svg = (w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#7a8"/></svg>`;

/** Open the conversation and start reading the newest letter's gap to the reading line after every paint. */
async function open(browser: Browser, view: { width: number; height: number }, query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: view, reducedMotion: "reduce" });
  const html = await pageHtml();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname !== "/img") return route.fulfill({ contentType: "text/html", body: html });
    const banner = url.searchParams.get("name") === "banner.png";
    return route.fulfill({ contentType: "image/svg+xml", body: banner ? svg(600, 150) : svg(200, 60) });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate((id) => {
    const painted: Painted[] = [];
    Object.assign(window, { painted });
    const start = (window as Window & { pageStart?: number }).pageStart ?? 0;
    let run: HTMLElement | null = null;
    let laidOutHeight: number | undefined;
    const layout = new ResizeObserver(([entry]) => {
      laidOutHeight = entry?.borderBoxSize[0]?.blockSize;
    });
    const findLetter = () =>
      document.querySelector<HTMLElement>(`[data-reading-scroll] [data-conv-id="${id}"]`);
    const mounts = new MutationObserver(() => {
      const next = findLetter()?.closest<HTMLElement>(".oh-sheet-run") ?? null;
      if (next === run) return;
      layout.disconnect();
      run = next;
      laidOutHeight = undefined;
      if (run) layout.observe(run, { box: "border-box" });
    });
    mounts.observe(document.body, { childList: true, subtree: true });
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const letter = findLetter();
      if (!letter || !run) return;
      // A deferred React commit can land after the paint that posted this task.
      if (laidOutHeight === undefined || Math.abs(run.getBoundingClientRect().height - laidOutHeight) > 0.5)
        return;
      const port = letter.closest<HTMLElement>("[data-reading-scroll]")!;
      const head = port.querySelector(".oh-readinghead");
      const line =
        head && getComputedStyle(head).position === "sticky"
          ? head.getBoundingClientRect().bottom
          : port.getBoundingClientRect().top;
      const foot = document.querySelector('.oh-sheet[data-kind="reading"] > .oh-sheet-foot')!;
      const card = letter.getBoundingClientRect();
      const panel = foot.getBoundingClientRect().top;
      painted.push({
        t: Math.round(performance.now() - start),
        gap: card.top - line,
        end: panel - card.bottom,
        gapAtPanel: panel - line - card.height,
        // These letters are framed. A fetched body may still be waiting for its deferred frame to mount.
        ready:
          letter.hasAttribute("data-body-ready") &&
          letter.querySelector("iframe.mb-frame") !== null &&
          letter.querySelector("[data-own-end]") !== null &&
          letter.querySelector("[data-body-pending]") === null,
      });
    };
    const tick = () => {
      channel.port2.postMessage(0);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, NEWEST);
  await page.getByRole("button", { name: "Autumn stay" }).click();
  return page;
}

let built: Promise<string> | null = null;
const pageHtml = () => (built ??= readerStatesPage("packages/app/test/states/thread-pictures-page.tsx"));

const painted = (page: Page) =>
  page.evaluate(() => (window as Window & { painted?: Painted[] }).painted ?? []);
const arrivals = (page: Page) =>
  page.evaluate(() =>
    ((window as Window & { pictureEvents?: { e: string }[] }).pictureEvents ?? [])
      .map((x) => x.e)
      .filter((e) => e.startsWith("cid ")),
  );
const worst = (gaps: Painted[], at: number) => Math.max(...gaps.map((p) => Math.abs(p.gap - at)));
const largestMove = (gaps: Painted[]) =>
  Math.max(0, ...gaps.slice(1).map((p, i) => Math.abs(p.gap - gaps[i]!.gap)));
const show = (gaps: Painted[]) =>
  gaps
    .filter((p, i) => i === 0 || Math.abs(p.gap - gaps[i - 1]!.gap) > 1)
    .slice(0, 12)
    .map((p) => `${p.t}ms ${Math.round(p.gap)}`)
    .join(", ");
const showEnds = (gaps: Painted[]) =>
  gaps
    .filter((p, i) => i === 0 || Math.abs(p.end - gaps[i - 1]!.end) > 1 || p.ready !== gaps[i - 1]!.ready)
    .slice(0, 12)
    .map((p) => `${p.t}ms ${Math.round(p.end)}${p.ready ? "" : " (measuring)"}`)
    .join(", ");
/** The frames from the first one that drew the letter measured. */
const measured = (gaps: Painted[]) => {
  const first = gaps.findIndex((p) => p.ready);
  expect(first, "the newest frame was measured").toBeGreaterThanOrEqual(0);
  return gaps.slice(first);
};
/** A deferred header can rest above the panel while its body is still unmeasured. */
const expectSteadyHeader = (waiting: Painted[]) => {
  const clearance = waiting[0]?.end;
  const restsAtPanel = clearance !== undefined && clearance >= RESTS.min && clearance <= RESTS.max;
  const misplaced = waiting.filter(
    (p) =>
      Math.abs(p.gap - LINE_GAP) > 2 && !(restsAtPanel && Math.abs(p.gap - (p.gapAtPanel - clearance)) <= 2),
  );
  expect(misplaced, `deferred header gaps: ${show(waiting)}; ends: ${showEnds(waiting)}`).toEqual([]);
};
const worstEnd = (gaps: Painted[], at: number) => Math.max(...gaps.map((p) => Math.abs(p.end - at)));

export function threadPictureCases() {
  describe("the opened letter while the letters above get their pictures", () => {
    beforeAll(async () => {
      await pageHtml();
    }, 120_000);

    for (const [browserName, engine] of [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const) {
      describe.runIf(existsSync(engine.executablePath()))(browserName, () => {
        let browser: Browser;
        beforeAll(async () => {
          browser = await engine.launch();
        }, 120_000);
        afterAll(async () => {
          await browser?.close();
        });

        it.each(
          WIDTHS.flatMap((view) =>
            ["paper", "mono"].flatMap((face) =>
              ["auto", "blocked"].map((consent) => ({ ...view, face, consent })),
            ),
          ),
        )(
          "rests a short newest letter on the panel at $width in $face with pictures $consent while batches arrive above",
          async ({ width, height, device, face, consent }) => {
            const page = await open(
              browser,
              { width, height },
              `device=${device}&face=${face}&consent=${consent}`,
            );
            try {
              await page.waitForTimeout(10_000);
              const gaps = await painted(page);
              const above = (await arrivals(page)).filter((e) => e !== `cid ${NEWEST}`);
              const world = await page.evaluate((id) => {
                const port = document.querySelector<HTMLElement>("[data-reading-scroll]")!;
                const letters = [...port.querySelectorAll<HTMLElement>("[data-conv-id]")];
                return {
                  framed: letters.filter((l) => l.querySelector("iframe")).length,
                  earliest: letters[0]!.getBoundingClientRect().height,
                  newest: port.querySelector(`[data-conv-id="${id}"]`)!.getBoundingClientRect().height,
                  view: port.clientHeight,
                };
              }, NEWEST);
              expect(world.framed, "every letter is a framed reply").toBe(8);
              expect(world.earliest, "the earliest letter is thousands of pixels tall").toBeGreaterThan(3000);
              expect(world.newest, "the newest letter is shorter than the column").toBeLessThan(world.view);
              expect(above.length, "picture batches arrived above the opened letter").toBeGreaterThan(2);
              const rest = measured(gaps);
              const at = rest[0]!.end;
              expect(rest.length, "frames drew the measured letter").toBeGreaterThan(10);
              expect(
                at,
                `the letter's end rests just above the panel: ${showEnds(gaps)}`,
              ).toBeGreaterThanOrEqual(RESTS.min);
              expect(at, `no room stands empty under the letter: ${showEnds(gaps)}`).toBeLessThanOrEqual(
                RESTS.max,
              );
              // Batches above never move it: every frame draws it resting on the panel, or, once its own picture
              // has grown it past the room between the reading line and the panel, on the reading line.
              const elsewhere = rest.filter(
                (p) => Math.abs(p.end - at) > 2 && Math.abs(p.gap - LINE_GAP) > 2,
              );
              expect(elsewhere, `painted ends: ${showEnds(gaps)}; gaps: ${show(gaps)}`).toEqual([]);
            } finally {
              await page.close();
            }
          },
          40_000,
        );

        it.each(WIDTHS)(
          "never moves a newest letter taller than the column at $width while batches arrive above",
          async ({ width, height, device }) => {
            const page = await open(browser, { width, height }, `device=${device}&newest=tall`);
            try {
              await page.waitForTimeout(10_000);
              const gaps = await painted(page);
              const newest = await page
                .locator(`[data-conv-id="${NEWEST}"]`)
                .evaluate(
                  (l) => l.getBoundingClientRect().height - l.closest("[data-reading-scroll]")!.clientHeight,
                );
              expect(newest, "the newest letter is taller than the column").toBeGreaterThan(0);
              expect((await arrivals(page)).length, "picture batches arrived").toBeGreaterThan(2);
              const rest = measured(gaps);
              const waiting = gaps.slice(0, gaps.length - rest.length);
              expect(waiting.length, "frames drew the deferred header").toBeGreaterThan(0);
              expectSteadyHeader(waiting);
              expect(rest.length, "frames drew the measured letter").toBeGreaterThan(10);
              expect(
                Math.abs(rest[0]!.gap - LINE_GAP),
                `first measured gap: ${show(rest)}`,
              ).toBeLessThanOrEqual(2);
              expect(largestMove(rest), `painted gaps: ${show(rest)}`).toBeLessThanOrEqual(1);
            } finally {
              await page.close();
            }
          },
          40_000,
        );

        it.each(WIDTHS)(
          "holds a short newest letter on the reading line until it is measured, then rests it on the panel for good at $width",
          async ({ width, height, device }) => {
            const page = await open(browser, { width, height }, `device=${device}&lat=0`);
            try {
              // A busy browser frames the letter late: the watched time starts once it was drawn measured.
              await expect
                .poll(async () => (await painted(page)).some((p) => p.ready), { timeout: 15_000 })
                .toBe(true);
              await page.waitForTimeout(3_000);
              const gaps = await painted(page);
              expect(gaps.length).toBeGreaterThan(10);
              const rest = measured(gaps);
              expectSteadyHeader(gaps.slice(0, gaps.length - rest.length));
              const at = rest.at(-1)!.end;
              expect(at, `painted ends: ${showEnds(gaps)}`).toBeGreaterThanOrEqual(RESTS.min);
              expect(at, `painted ends: ${showEnds(gaps)}`).toBeLessThanOrEqual(RESTS.max);
              expect(worstEnd(rest, at), `painted ends: ${showEnds(gaps)}`).toBeLessThanOrEqual(2);
            } finally {
              await page.close();
            }
          },
          30_000,
        );

        // This page's file door is a stand-in that moves a `first` ask to the front of its own line, so this case
        // covers only the handoff: the letter on screen tells the files seam its pictures come first. The order of
        // the engine's real line is held by client-engine's inline-images-first.test.ts.
        it("draws the opened letter's own picture in the first pass, before the letters above", async () => {
          const page = await open(browser, { width: 1440, height: 900 }, "device=desktop");
          try {
            const picture = page
              .locator(`[data-conv-id="${NEWEST}"]`)
              .frameLocator("iframe")
              .locator('img[width="507"]');
            // File delivery and the iframe's decoded image share one deadline.
            const timeout = 8_000;
            await Promise.all([
              expect
                .poll(async () => (await arrivals(page)).includes(`cid ${NEWEST}`), { timeout })
                .toBe(true),
              browserExpect(picture).toHaveJSProperty("naturalWidth", 507, { timeout }),
            ]);
            const order = await arrivals(page);
            expect(order.indexOf(`cid ${NEWEST}`), `arrivals: ${order.join(", ")}`).toBeLessThanOrEqual(1);
          } finally {
            await page.close();
          }
        }, 30_000);

        // WebKit scrolls a wheel's way in steps, and any write of the scroll ends it, also one of the value that stands.
        it.each([
          ["down from the letter's top", 300],
          ["up from the column's end", -300],
        ] as const)(
          "lets a wheel go its whole way while the letter under it is measured again, %s",
          async (_from, by) => {
            const page = await open(browser, { width: 390, height: 844 }, "device=phone&newest=tall&lat=0");
            const column = page.locator("[data-reading-scroll]");
            const rest = () => page.waitForTimeout(1_200);
            try {
              await expect
                .poll(async () => (await painted(page)).at(-1)?.ready ?? false, { timeout: 15_000 })
                .toBe(true);
              await column.hover();
              if (by < 0) {
                await page.mouse.wheel(0, 9_000);
                await rest();
              }
              const from = await column.evaluate((port, id) => {
                const doc = port.querySelector<HTMLIFrameElement>(
                  `[data-conv-id="${id}"] iframe`,
                )!.contentDocument!;
                let steps = 0;
                port.addEventListener("scroll", () => {
                  if ((steps += 1) > 4) return;
                  doc.body.append(Object.assign(doc.createElement("p"), { textContent: "One line more." }));
                });
                return port.scrollTop;
              }, NEWEST);
              await page.mouse.wheel(0, by);
              await rest();
              const way = (await column.evaluate((port) => port.scrollTop)) - from;
              expect(Math.abs(way - by), `went ${way} px`).toBeLessThanOrEqual(1);
            } finally {
              await page.close();
            }
          },
          30_000,
        );

        it.each([WIDTHS[0], WIDTHS[2]])(
          "moves the letter by exactly a wheel gesture at $width, and no further as batches keep arriving",
          async ({ width, height, device }) => {
            const page = await open(browser, { width, height }, `device=${device}`);
            try {
              // Measure the gesture after the open letter has its own picture. Its placeholder can
              // still be growing when the earlier letters start to arrive on a busy browser.
              const picture = page
                .locator(`[data-conv-id="${NEWEST}"]`)
                .frameLocator("iframe")
                .locator('img[width="507"]');
              await browserExpect(picture).toHaveJSProperty("naturalWidth", 507, { timeout: 8_000 });
              await picture.evaluate((img: HTMLImageElement) => img.decode());
              // Start the gesture during a real batch, after the opening scroll has settled.
              await expect
                .poll(
                  async () =>
                    (await arrivals(page)).some((e) => e.startsWith("cid ") && e !== `cid ${NEWEST}`),
                  {
                    timeout: 8_000,
                  },
                )
                .toBe(true);
              const decoded = (await painted(page)).at(-1)?.t ?? -1;
              await expect
                .poll(
                  async () => {
                    const frame = (await painted(page)).at(-1);
                    return frame && frame.t > decoded && frame.ready;
                  },
                  { timeout: 8_000 },
                )
                .toBe(true);
              // The squares forward the wheel. Wait for them to settle under the pointer.
              if (device === "desktop") {
                await page.locator(".oh-sheet-gutter .oh-readsquares").hover();
              } else {
                const box = (await page.locator("[data-reading-scroll]").boundingBox())!;
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
              }
              const delivered = await arrivals(page);
              expect(delivered).toContain(`cid ${NEWEST}`);
              const before = (await painted(page)).at(-1)!.gap;
              await page.mouse.wheel(0, -300);
              // A browser may deliver the gesture a few frames late: read from the frame it took effect.
              const last = async () => (await painted(page)).at(-1)!;
              await expect
                .poll(async () => (await last()).gap, { timeout: 5_000 })
                .toBeGreaterThan(before + 150);
              const movedAt = (await last()).t;
              await page.waitForTimeout(7_000);
              expect(
                (await arrivals(page)).length,
                "more batches arrived during the gesture",
              ).toBeGreaterThan(delivered.length);
              const after = (await painted(page)).filter((p) => p.t > movedAt + 300);
              expect(after.length).toBeGreaterThan(10);
              expect(
                worst(after, before + 300),
                `painted after the wheel: ${show(after)}`,
              ).toBeLessThanOrEqual(2);
            } finally {
              await page.close();
            }
          },
          30_000,
        );
      });
    }
  });
}
