import type { Browser } from "@playwright/test";
import { expect, it } from "vitest";

const origin = "https://reader-growth.example";
const tagNames = ["Workshop opening", "Volunteer planning", "Garden"];

export function threadSquaresEntryCases(states: () => { browser: Browser; html: string }) {
  it("leaves room for the subject beside a long conversation on a narrow phone", async () => {
    const { browser, html } = states();
    const { readerStatesPage } = await import("./reader-states.mjs");
    const thread = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
    const page = await browser.newPage({ viewport: { width: 344, height: 882 }, reducedMotion: "reduce" });
    try {
      let body = html;
      await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body }));
      const title = page.locator(".oh-sheet-title");
      await page.goto(`${origin}/?open=growth-first&threadGrowth&device=phone`);
      await title.waitFor();
      expect(await title.evaluate((node) => node.clientWidth)).toBeGreaterThanOrEqual(44);

      body = thread;
      await page.goto(`${origin}/?device=phone&n=40&open=20`);
      await page.locator(".oh-sheet-top .oh-readsquares").waitFor();
      await page.evaluate(() => document.fonts.ready);
      expect(await title.evaluate((node) => node.clientWidth)).toBeGreaterThanOrEqual(44);
      expect(await page.locator(".oh-sheet-top").evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(
        344,
      );
    } finally {
      await page.close();
    }
  }, 60_000);

  it.each([
    { device: "desktop", width: 1440, sent: true, reduced: false, tagged: false },
    { device: "desktop", width: 1440, sent: false, reduced: false, tagged: false },
    { device: "desktop", width: 1440, sent: false, reduced: true, tagged: false },
    { device: "phone", width: 390, sent: false, reduced: false, tagged: false },
    { device: "fold", width: 740, sent: false, reduced: false, tagged: false },
    { device: "fold", width: 740, sent: false, reduced: false, tagged: true },
  ])(
    "keeps the reader steady as squares enter on $device (sent $sent, reduced motion $reduced, tagged $tagged)",
    async ({ device, width, sent, reduced, tagged }) => {
      const { browser, html } = states();
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        reducedMotion: reduced ? "reduce" : "no-preference",
      });
      try {
        await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
        const tags = tagged ? "&growthTags" : "";
        await page.goto(`${origin}/?open=growth-first&threadGrowth&motion=full&device=${device}${tags}`);
        const reader = page.locator("[data-read-column]");
        const steady = [
          ".oh-sheet-title, .oh-readinghead-subject",
          '[data-conv-id="growth-first"] [data-reader-card]',
          ".oh-readinghead-sub, .oh-readinghead > .oh-readinghead-byline",
          ...(tagged ? [".oh-readinghead .oh-tag"] : []),
        ];
        const firstCard = reader.locator(steady[1]!);
        const squares = reader.getByRole("group", { name: /^2 messages/ });
        await firstCard.waitFor();
        if (tagged) {
          for (const name of tagNames) {
            expect(await reader.getByText(name, { exact: true }).isVisible()).toBe(true);
          }
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
          // The sheet's scroll-driven animation has no finite end time.
          const openings = document.getAnimations().filter((animation) => {
            const end = animation.effect?.getComputedTiming().endTime;
            return typeof end === "number" && Number.isFinite(end);
          });
          await Promise.all(openings.map((animation) => animation.finished.catch(() => {})));
        });
        expect(await reader.locator('.oh-readsquares[role="group"]').count()).toBe(0);

        const entry = await reader.evaluateHandle((column, selectors) => {
          const sample = () => {
            const card = column.querySelector(selectors[1]!);
            const sheet = card?.closest(".oh-sheet-run > *");
            // Hold the independent sheet tilt at its end while comparing the painted bounds.
            const tilt = sheet
              ?.getAnimations()
              .find(
                (animation) =>
                  animation instanceof CSSAnimation && animation.animationName === "oh-sheet-pull",
              );
            if (tilt) {
              tilt.pause();
              tilt.currentTime = new CSSUnitValue(100, "percent");
            }
            return selectors.flatMap((selector) =>
              Array.from(column.querySelectorAll(selector), (element) => {
                const { x, y, width } = element.getBoundingClientRect();
                return { x, y, width };
              }),
            );
          };
          const result = {
            name: "",
            duration: 0,
            easing: "",
            opacity: [] as number[],
            samples: [] as ReturnType<typeof sample>[],
          };
          const observe = new MutationObserver(() => {
            const capsule = column.querySelector('.oh-readsquares[role="group"]');
            if (!capsule) return;
            observe.disconnect();
            const style = getComputedStyle(capsule);
            result.name = style.animationName;
            result.easing = style.animationTimingFunction;
            result.samples.push(sample());
            const entry = capsule.getAnimations().find((animation) => animation instanceof CSSAnimation);
            if (entry) {
              result.duration = Number(entry.effect!.getTiming().duration);
              entry.pause();
              entry.currentTime = 0;
              result.opacity.push(Number(style.opacity));
              entry.currentTime = result.duration / 2;
              result.opacity.push(Number(style.opacity));
              result.samples.push(sample());
              entry.finish();
            }
            result.opacity.push(Number(style.opacity));
            result.samples.push(sample());
          });
          observe.observe(column, { childList: true, subtree: true });
          return { before: sample(), sample, result };
        }, steady);
        const before = await entry.evaluate((value) => value.before);
        expect(before).toHaveLength(tagged ? steady.length - 1 + tagNames.length : steady.length);
        await page.evaluate(
          (sent) => (window as unknown as { addThreadReply(sent: boolean): void }).addThreadReply(sent),
          sent,
        );
        await expect.poll(() => squares.count()).toBe(1);
        await expect
          .poll(() => entry.evaluate((value) => value.result.samples.length))
          .toBeGreaterThanOrEqual(2);
        const { name, duration, easing, opacity, samples } = await entry.evaluate((value) => value.result);
        expect.soft(name).toBe(reduced ? "none" : "rd-squares-enter");
        if (reduced) {
          expect.soft(opacity).toEqual([1]);
        } else {
          expect.soft(duration).toBe(380);
          expect.soft(easing).toBe("cubic-bezier(0.16, 1, 0.3, 1)");
          expect.soft(opacity[0]).toBe(0);
          expect.soft(opacity[1]).toBeGreaterThan(0);
          expect.soft(opacity[1]).toBeLessThan(1);
          expect.soft(opacity[2]).toBe(1);
        }
        const group = (await squares.boundingBox())!;
        for (const sample of [...samples, await entry.evaluate((value) => value.sample())]) {
          expect(sample).toHaveLength(before.length);
          for (const [index, box] of sample.entries()) {
            expect.soft(box.x).toBeCloseTo(before[index]!.x, 0);
            expect.soft(box.y).toBeCloseTo(before[index]!.y, 0);
            // A phone's bar lends a long subject the empty place beside it, and the squares take that back.
            if (device === "phone" && index === 0) {
              expect.soft(before[0]!.x + before[0]!.width).toBeGreaterThan(group.x);
              expect.soft(box.x + box.width).toBeLessThanOrEqual(group.x);
            } else expect.soft(box.width).toBeCloseTo(before[index]!.width, 0);
          }
        }
      } finally {
        await page.close();
      }
    },
    30_000,
  );
}
