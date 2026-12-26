/** @vitest-environment jsdom */
/**
 * THE WEEK AND THE DAY IN GERMAN AT TEXT SIZE 1.5, IN A REAL BROWSER. jsdom has no cascade, so each view is drawn here
 * over long German words (a title, a place, the lane's name, a free stretch, what lies out of sight, the line that
 * says what is not shown), and its markup is laid out in Chromium under every sheet the product page loads, with the
 * page zoomed as the text size zooms it, in a phone's, an unfolded phone's and a desktop's room. Every part keeps its
 * words inside its own box, and every box inside the sheet: nothing spills over its neighbour or out of the view.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { CalendarHead, EventChip } from "@ohmail/ui/calendar";
import { webkit, type Page } from "@playwright/test";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DayView } from "../../src/day/index.js";
import { WeekView } from "../../src/week/index.js";
import { chromium, pageOf } from "../support/browser-page.js";
import { at, date, event, mountView, PLANS } from "../support/time-views.js";

const LONG = "Jahresabschlussbesprechung mit der Geschäftsleitung";
const PLACE = "Konferenzraum Oberwinterthur, zweiter Stock";
const events = [
  event(LONG, at(2026, 11, 18, 10), at(2026, 11, 18, 11, 30), { second: PLACE }),
  event("Kurz", at(2026, 11, 18, 10, 15), at(2026, 11, 18, 10, 45)),
  event("Frühschicht", at(2026, 11, 18, 5), at(2026, 11, 18, 5, 30)),
  event("Spätvorstellung", at(2026, 11, 18, 22), at(2026, 11, 18, 23)),
  event("Weihnachtsmarktvorbereitungen", date(2026, 11, 18), date(2026, 11, 20)),
  event("Atlantis", at(2026, 11, 18, 9), at(2026, 11, 18, 10), { zoneUnknown: true }),
];

type Room = "phone" | "fold" | "desktop";
const WIDTH: Record<Room, number> = { phone: 390, fold: 719, desktop: 1440 };

/** A view's markup in German, scrolled so that something lies above and below the hours in view. */
function drawn(view: "week" | "day", room: Room): { html: string; root: string } {
  const m = mountView(
    view === "week" ? WeekView : DayView,
    { anchor: date(2026, 11, 18), events, plan: PLANS[room] },
    "de",
  );
  const el = m.container.querySelector<HTMLElement>(".oh-tg-scroll")!;
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
  act(() => {
    el.scrollTop = 7 * 60;
    fireEvent.scroll(el);
  });
  const html = `<div class="tv-room">${m.container.innerHTML}</div>`;
  act(() => cleanup());
  return { html, root: `data-device="${room}" lang="de" style="zoom: 1.5; --ui-zoom: 1.5"` };
}

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

interface Spill {
  part: string;
  words: string;
  why: string;
}

/** Every part whose words leave its box, or whose box leaves the sheet. */
async function spillsIn(view: "week" | "day", room: Room): Promise<{ parts: number; spills: Spill[] }> {
  const page = await browser!.newPage({ viewport: { width: WIDTH[room], height: 900 } });
  try {
    await page.setContent(
      pageOf(
        drawn(view, room),
        ".tv-room { height: 100%; display: flex; flex-direction: column; padding: 8px; box-sizing: border-box }",
      ),
    );
    return await page.evaluate(() => {
      const sheet = document.querySelector(".oh-tg")!.getBoundingClientRect();
      const parts = [
        ...document.querySelectorAll<HTMLElement>(
          ".oh-ev, .oh-allday-label, .oh-tg-day, .oh-tg-free, .oh-oos, .oh-refusal, .oh-tg-hr",
        ),
      ];
      const spills: { part: string; words: string; why: string }[] = [];
      for (const el of parts) {
        const box = el.getBoundingClientRect();
        if (box.width === 0) continue;
        const words = (el.textContent ?? "").trim();
        if (box.left < sheet.left - 0.5 || box.right > sheet.right + 0.5)
          spills.push({ part: el.className, words, why: "out of the sheet" });
        /* Words wider than their part: cut by its own ellipsis is the kit's way (the part says so in its style). */
        const cut =
          getComputedStyle(el).textOverflow === "ellipsis" ||
          [...el.querySelectorAll("*")].some((c) => getComputedStyle(c).textOverflow === "ellipsis");
        if (el.scrollWidth > el.clientWidth + 1 && !cut && getComputedStyle(el).overflowX === "visible")
          spills.push({
            part: el.className,
            words,
            why: `words ${el.scrollWidth} px in ${el.clientWidth} px`,
          });
      }
      return { parts: parts.length, spills };
    });
  } finally {
    await page.close();
  }
}

describe("German at text size 1.5", () => {
  for (const view of ["week", "day"] as const) {
    for (const room of ["phone", "fold", "desktop"] as const) {
      it(`the ${view} in a ${room}'s room keeps every word inside its part`, async () => {
        const found = await spillsIn(view, room);
        expect(found.parts).toBeGreaterThan(10);
        expect(found.spills).toEqual([]);
      }, 60_000);
    }
  }
});

const calendarHtml = new Map<boolean, string>();

async function openCalendar(page: Page, view: string, legacy = true, query = "") {
  // Bundle in Node because the layout cases in this file draw their markup in jsdom.
  const html =
    calendarHtml.get(legacy) ??
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { statesPage } from "./packages/app/test/states/build-states.mjs"; process.stdout.write(await statesPage("packages/app/test/states/calrest-page.tsx", { legacy: ${legacy} }));`,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
  calendarHtml.set(legacy, html);
  const url = `http://calrest.test/?screen=${view}${query}`;
  await page.route(url, (route) => route.fulfill({ contentType: "text/html", body: html }), { times: 1 });
  await page.goto(url);
}

async function dayHours(page: Page, view: string, name = /Tuesday.*10/, legacy = true, query = "") {
  await openCalendar(page, view, legacy, query);
  const day = view === "month" ? page.locator(".cal-mo") : page.getByRole("group", { name });
  await day.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const box = await day.boundingBox();
  if (!box) throw new Error("The selected day has no hours");
  return {
    day,
    x: box.x + box.width / 2,
    y: (minutes: number) => box.y + (box.height * minutes) / 1440,
    editor: page.getByRole("dialog", { name: "New event" }),
  };
}

describe.each(["day", "week"])("creating a timed event in the %s view", (view) => {
  it("draws the snapped range as the pointer moves, then opens it for editing on release", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y, editor } = await dayHours(page, view);

      await page.mouse.move(x, y(581));
      await page.mouse.down();
      await page.mouse.move(x, y(617));
      const first = day.getByText("09:30–10:15", { exact: true });
      await first.waitFor({ state: "visible", timeout: 2000 });
      expect(await editor.count()).toBe(0);

      await page.mouse.move(x, y(644));
      const last = day.getByText("09:30–10:45", { exact: true });
      await last.waitFor({ state: "visible", timeout: 2000 });
      expect(await first.count()).toBe(0);
      const range = await last.evaluate((label) => {
        const block = label.closest("button")!.getBoundingClientRect();
        return { top: block.top, bottom: block.bottom };
      });
      expect(Math.abs(range.top - y(570))).toBeLessThan(2);
      expect(Math.abs(range.bottom - y(645))).toBeLessThan(3);

      await page.mouse.up();
      await editor.waitFor();
      expect(await editor.getByLabel("Start time").inputValue()).toBe("09:30");
      expect(await editor.getByLabel("End time").inputValue()).toBe("10:45");
      expect(await last.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("clears the range on Escape and leaves the editor closed after release", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y, editor } = await dayHours(page, view);

      await page.mouse.move(x, y(581));
      await page.mouse.down();
      await page.mouse.move(x, y(617));
      const draft = day.getByText("09:30–10:15", { exact: true });
      await draft.waitFor({ state: "visible", timeout: 2000 });

      await page.keyboard.press("Escape");
      await draft.waitFor({ state: "detached", timeout: 2000 });
      await page.mouse.move(x, y(644));
      await page.mouse.up();
      expect(await editor.count()).toBe(0);
      expect(await day.getByText("09:30–10:45", { exact: true }).count()).toBe(0);

      await page.mouse.move(x, y(581));
      await page.mouse.down();
      await page.keyboard.press("Escape");
      await page.mouse.move(x, y(617));
      await page.mouse.up();
      expect(await draft.count()).toBe(0);
      expect(await editor.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);
});

it("keeps the pressed quarter-hour when dragging upward", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { day, x, y, editor } = await dayHours(page, "week");
    await page.mouse.move(x, y(644));
    await page.mouse.down();
    await page.mouse.move(x, y(601));
    const draft = day.getByText("10:00–10:45", { exact: true });
    await draft.waitFor({ state: "visible", timeout: 2000 });
    await page.mouse.up();
    await editor.waitFor();
    expect(await editor.getByLabel("Start time").inputValue()).toBe("10:00");
    expect(await editor.getByLabel("End time").inputValue()).toBe("10:45");
  } finally {
    await page.close();
  }
}, 60_000);

it("leaves a touch swipe free to scroll", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  try {
    const { day, x, y, editor } = await dayHours(page, "day");
    const cdp = await page.context().newCDPSession(page);
    const touchPoint = { x: Math.round(x), y: Math.round(y(720)) };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touchPoint] });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ ...touchPoint, y: touchPoint.y - 80 }],
    });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await editor.count()).toBe(0);
    await expect.poll(async () => (await day.boundingBox())!.y).toBeLessThan(y(0));
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps the one-hour slot on tap", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  try {
    const { x, y, editor } = await dayHours(page, "day");
    await page.touchscreen.tap(x, y(581));
    await editor.waitFor();
    expect(await editor.getByLabel("Start time").inputValue()).toBe("09:45");
    expect(await editor.getByLabel("End time").inputValue()).toBe("10:45");
  } finally {
    await page.close();
  }
}, 60_000);

function hoursViewport(day: ReturnType<Page["getByRole"]>) {
  return day.locator("xpath=ancestor::*[@data-today-scroll]");
}

it.each(["header", "all-day lane", "below the grid"])(
  "clears the draft and cancels an outside release (%s)",
  async (where) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y, editor } = await dayHours(page, "week");
      const hours = (await hoursViewport(day).boundingBox())!;
      const header = (await page
        .getByRole("button", { name: "Tue 10 November 2026", exact: true })
        .boundingBox())!;
      const allDay = (await page.locator("[data-cal-all-day-lane]").boundingBox())!;
      const exits = {
        header: { x, y: header.y + header.height / 2 },
        "all-day lane": { x, y: allDay.y + allDay.height / 2 },
        "below the grid": { x, y: hours.y + hours.height + 2 },
      };
      const outside = exits[where as keyof typeof exits];

      await page.mouse.move(x, y(581));
      await page.mouse.down();
      await page.mouse.move(x, y(617));
      const draft = day.getByText("09:30–10:15", { exact: true });
      await draft.waitFor({ state: "visible", timeout: 2000 });
      await page.mouse.move(outside.x, outside.y);
      await page.mouse.up();
      await draft.waitFor({ state: "detached", timeout: 2000 });
      expect(await editor.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("updates the held draft when the hours scroll and opens that range on the pressed date", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { day, x, y, editor } = await dayHours(page, "week", /Wednesday.*11/);
    await page.mouse.move(x, y(581));
    await page.mouse.down();
    await page.mouse.move(x, y(617));
    await day.getByText("09:30–10:15", { exact: true }).waitFor({ state: "visible", timeout: 2000 });

    await hoursViewport(day).evaluate(
      (hours, delta) => {
        hours.scrollTop += delta;
      },
      y(60) - y(0),
    );
    const afterScroll = day.getByText("09:30–11:15", { exact: true });
    await afterScroll.waitFor({ state: "visible", timeout: 2000 });
    await page.mouse.up();

    await editor.waitFor();
    expect(await editor.getByLabel("Start time").inputValue()).toBe("09:30");
    expect(await editor.getByLabel("End time").inputValue()).toBe("11:15");
    expect(await editor.getByRole("button", { name: "Event date" }).textContent()).toContain("11");
  } finally {
    await page.close();
  }
}, 60_000);

it.each(["top", "bottom"])(
  "scrolls to further hours while dragging at the %s edge",
  async (edge) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { day, x, y, editor } = await dayHours(page, "week");
      const hours = hoursViewport(day);
      const box = (await hours.boundingBox())!;
      const scrollTop = () => hours.evaluate((el) => el.scrollTop);
      const before = await scrollTop();
      const direction = edge === "top" ? -1 : 1;
      await page.mouse.move(x, y(720));
      await page.mouse.down();
      await page.mouse.move(x, edge === "top" ? box.y + 12 : box.y + box.height - 12);
      await expect
        .poll(async () => ((await scrollTop()) - before) * direction, { timeout: 2000 })
        .toBeGreaterThan(20);
      expect(await editor.count()).toBe(0);
      const draft = day.locator('[data-state="draft"][data-drag="copy"]');
      await draft.waitFor({ state: "attached", timeout: 2000 });
      await page.keyboard.press("Escape");
      await draft.waitFor({ state: "detached", timeout: 2000 });
      const stopped = await scrollTop();
      await page.mouse.up();
      const nextFrame = await hours.evaluate(
        (el) =>
          new Promise<number>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)));
          }),
      );
      expect(nextFrame).toBe(stopped);
      expect(await editor.count()).toBe(0);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("uses the editor's midnight time in a live draft ending at the next day", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { day, x, editor } = await dayHours(page, "day");
    await hoursViewport(day).evaluate((hours) => {
      hours.scrollTop = hours.scrollHeight;
    });
    const box = (await day.boundingBox())!;
    const y = (minutes: number) => box.y + (box.height * minutes) / 1440;
    await page.mouse.move(x, y(1381));
    await page.mouse.down();
    await page.mouse.move(x, y(1438));
    await day.getByText("23:00–00:00", { exact: true }).waitFor({ state: "visible", timeout: 2000 });

    await page.mouse.up();
    await editor.waitFor();
    expect(await editor.getByLabel("Start time").inputValue()).toBe("23:00");
    expect(await editor.getByLabel("End time").inputValue()).toBe("00:00");
    const endDate = editor.getByRole("button", { name: "End date" });
    expect(await endDate.isVisible()).toBe(true);
    expect(await endDate.textContent()).toContain("11");
  } finally {
    await page.close();
  }
}, 60_000);

describe("calendar arrival motion", () => {
  it("fades the connector as it opens along the event's edge", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await dayHours(page, "week", undefined, false);
      await page.evaluate(() => document.documentElement.removeAttribute("data-rm"));
      await page.getByRole("button", { name: /^Dentist.*09:30/ }).click();
      const frame = await page.locator(".oh-bridge").evaluate((element) => {
        const effect = element.getAnimations().find((animation) => animation instanceof CSSAnimation)
          ?.effect as KeyframeEffect | undefined;
        return effect?.getKeyframes().at(0);
      });
      expect(frame?.transform).toMatch(/^scale\((1, 0|0, 1)\)$/);
      expect(frame?.opacity).toBe("0");
    } finally {
      await page.close();
    }
  });

  it("does not replay the draft chip arrival after a drag or a date change", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { x, y, editor } = await dayHours(page, "week");
      await page.evaluate(() => {
        document.documentElement.removeAttribute("data-rm");
        document.body.dataset.draftArrivals = "0";
        document.addEventListener("animationstart", (event) => {
          if (event.animationName === "oh-ev-draft-in") {
            document.body.dataset.draftArrivals = String(Number(document.body.dataset.draftArrivals) + 1);
          }
        });
      });
      await page.mouse.click(x, y(812));
      // The arrival begins with the next frame: the switch pressed before it would take the chip away unseen.
      await page.waitForFunction(() => document.body.dataset.draftArrivals === "1");
      await editor.getByRole("switch", { name: "All day" }).click();
      const chip = page.getByRole("button", { name: "New event, all day" });
      await chip.evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
      const start = (await chip.boundingBox())!;
      const next = (await page
        .getByRole("button", { name: "Wed 11 November 2026", exact: true })
        .boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(next.x + next.width / 2, start.y + start.height / 2, { steps: 8 });
      await page.mouse.up();
      await editor.getByRole("button", { name: "Event date" }).getByText(/11/).waitFor();
      await expectDraftStill(chip);
      await editor.getByRole("button", { name: "Event date" }).click();
      // The spoken day reads the number before the month since the stamp changed ("Thursday, 12 November 2026").
      await page
        .getByRole("dialog", { name: "Event date" })
        .getByRole("gridcell", { name: /Thursday,? 12 November/ })
        .click();
      await editor.getByRole("button", { name: "Event date" }).getByText(/12/).waitFor();
      await expectDraftStill(chip);
      expect(await page.locator("body").getAttribute("data-draft-arrivals")).toBe("1");
    } finally {
      await page.close();
    }
  }, 20_000);

  it.each(["no-preference", "reduce"] as const)(
    "opens the event card with the %s motion preference",
    async (reducedMotion) => {
      const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion });
      try {
        await dayHours(page, "week");
        if (reducedMotion === "no-preference") {
          await page.evaluate(() => document.documentElement.removeAttribute("data-rm"));
        }
        await page.getByRole("button", { name: /^Dentist.*09:30/ }).click();
        const card = page.getByRole("dialog", { name: "Dentist" });
        const arrival = await card.evaluate((element) => {
          const effect = element.getAnimations().find((animation) => animation instanceof CSSAnimation)
            ?.effect as KeyframeEffect | undefined;
          return (
            effect && {
              duration: effect.getTiming().duration,
              transform: effect.getKeyframes().at(0)?.transform,
              opacity: effect.getKeyframes().at(0)?.opacity,
            }
          );
        });
        expect(arrival).toEqual(
          reducedMotion === "reduce"
            ? { duration: 150, transform: undefined, opacity: "0" }
            : { duration: 160, transform: "scale(0.9)", opacity: "0" },
        );
      } finally {
        await page.close();
      }
    },
  );

  it.each(["no-preference", "reduce"] as const)(
    "animates the new draft chip with the %s motion preference",
    async (reducedMotion) => {
      const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion });
      try {
        const { day, x, y } = await dayHours(page, "week");
        if (reducedMotion === "no-preference") {
          await page.evaluate(() => document.documentElement.removeAttribute("data-rm"));
        }
        await page.mouse.click(x, y(812));
        const draft = day.getByRole("button", { name: /^New event, 13:30/ });
        const arrival = await draft.evaluate((element) => {
          const effect = element.getAnimations().find((animation) => animation instanceof CSSAnimation)
            ?.effect as KeyframeEffect | undefined;
          return (
            effect && {
              duration: effect.getTiming().duration,
              transform: effect.getKeyframes().at(0)?.transform,
              opacity: effect.getKeyframes().at(0)?.opacity,
            }
          );
        });
        expect(arrival).toEqual(
          reducedMotion === "reduce"
            ? { duration: 150, transform: "none", opacity: "0" }
            : { duration: 160, transform: "scale(0.96) translateY(4px)", opacity: "0" },
        );
      } finally {
        await page.close();
      }
    },
  );
});

async function expectDraftStill(chip: ReturnType<Page["getByRole"]>) {
  const arrival = await chip.evaluate((element) =>
    element
      .getAnimations()
      .some(
        (animation) =>
          animation instanceof CSSAnimation &&
          animation.animationName === "oh-ev-draft-in" &&
          animation.playState === "running",
      ),
  );
  expect(arrival).toBe(false);
}

it.each([false, true])(
  "creates a three-day Week range in either direction (backwards=%s)",
  async (backwards) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { x, y, editor } = await dayHours(page, "week", undefined, true, backwards ? "&scheme=dark" : "");
      const thursday = await page.getByRole("group", { name: /Thursday.*12/ }).boundingBox();
      const end = thursday!.x + thursday!.width / 2;
      await page.mouse.move(backwards ? end : x, y(backwards ? 645 : 570));
      await page.mouse.down();
      await page.mouse.move(backwards ? x : end, y(backwards ? 570 : 645));
      await expect.poll(() => page.locator(".oh-tg-in [data-drag=copy]").count()).toBe(3);
      await captureRange(page, "week", backwards ? "dark" : "light");
      await page.mouse.up();
      await editor.waitFor();
      expect(await editor.getByLabel("Start time").inputValue()).toBe("09:30");
      expect(await editor.getByLabel("End time").inputValue()).toBe("10:45");
      expect(await editor.getByRole("button", { name: "End date" }).textContent()).toContain("12");
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each(["start", "end"] as const)(
  "resizes the Week %s into another day",
  async (edge) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { x, y } = await dayHours(page, "week", undefined, true, "&record-times");
      const event = page.getByRole("button", { name: /^Dentist.*09:30/ });
      const handle = event.locator(`[data-cal-resize=${edge}]`);
      const grip = (await handle.boundingBox())!;
      const friday = (await page.getByRole("group", { name: /Friday.*13/ }).boundingBox())!;
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(edge === "start" ? x : friday.x + friday.width / 2, y(660));
      await expect
        .poll(() => page.locator(".oh-tg-in [data-drag=copy]").count())
        .toBe(edge === "start" ? 3 : 2);
      await page.mouse.up();
      await expect
        .poll(() => writtenTimes(page))
        .toEqual({
          start: {
            kind: "zoned",
            value: edge === "start" ? "20261110T110000" : "20261112T093000",
            zone: "Europe/Zurich",
          },
          end: {
            kind: "zoned",
            value: edge === "end" ? "20261113T110000" : "20261112T103000",
            zone: "Europe/Zurich",
          },
        });
    } finally {
      await page.close();
    }
  },
  60_000,
);

it.each(["light", "dark"])(
  "creates an inclusive Month range across a week row in %s",
  async (scheme) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const { editor } = await dayHours(page, "month", undefined, true, `&state=all&scheme=${scheme}`);
      const from = (await page.locator(".oh-mo-cell[data-cal-drop-day='2026-11-13']").boundingBox())!;
      const to = (await page.locator(".oh-mo-cell[data-cal-drop-day='2026-11-17']").boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height - 8);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height - 8);
      await expect.poll(() => page.locator(".oh-mo-week [data-drag=copy]").count()).toBe(2);
      await captureRange(page, "month", scheme);
      await page.mouse.up();
      await editor.waitFor();
      expect(await editor.getByRole("switch", { name: "All day" }).getAttribute("aria-checked")).toBe(
        "false",
      );
      expect(await editor.getByLabel("Start time").inputValue()).toBe("09:00");
      expect(await editor.getByLabel("End time").inputValue()).toBe("10:00");
      expect(await editor.getByRole("button", { name: "End date" }).textContent()).toContain("17");
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("moves a Month band's last edge into the next week", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await dayHours(page, "month", undefined, true, "&state=all&record-times");
    const event = page.getByRole("button", { name: /Glaze order/ });
    const grip = (await event.locator("[data-cal-resize=end]").boundingBox())!;
    const to = (await page.locator(".oh-mo-cell[data-cal-drop-day='2026-11-17']").boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height - 8);
    await expect.poll(() => page.locator(".cal-day-range-preview").count()).toBe(2);
    await page.mouse.up();
    await expect
      .poll(() => writtenTimes(page))
      .toEqual({
        start: { kind: "date", value: "20261112" },
        end: { kind: "date", value: "20261118" },
      });
  } finally {
    await page.close();
  }
}, 60_000);

async function writtenTimes(page: Page) {
  const data = await page.locator("body").getAttribute("data-written-times");
  return data && JSON.parse(data);
}

async function captureRange(page: Page, view: string, scheme: string) {
  const folder = process.env.OHMAIL_CALENDAR_RANGE_SHOTS;
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: `${folder}/${view}-${scheme}.png` });
}

it("keeps the pressed day when a held Week range steps past the right edge", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { x, y, editor } = await dayHours(page, "week");
    const sunday = (await page
      .locator("[data-cal-drop-day='2026-11-15'][data-cal-drop-kind=time]")
      .boundingBox())!;
    await page.mouse.move(x, y(573));
    await page.mouse.down();
    await page.mouse.move(sunday.x + sunday.width - 7, y(645));
    const monday = page.locator("[data-cal-drop-day='2026-11-16'][data-cal-drop-kind=time]");
    await monday.waitFor({ state: "visible", timeout: 3000 });
    const box = (await monday.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + (box.height * 645) / 1440);
    await page.mouse.up();
    await editor.waitFor();
    expect(await editor.getByRole("button", { name: "Event date" }).textContent()).toContain("10");
    expect(await editor.getByRole("button", { name: "End date" }).textContent()).toContain("16");
  } finally {
    await page.close();
  }
}, 60_000);

it("holds and extends a Month selection across dates on a phone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await dayHours(page, "month", undefined, true, "&device=phone");
    await page.locator('.oh-mo-date[aria-current="date"]').tap();
    const cdp = await page.context().newCDPSession(page);
    const center = async (day: string) => {
      const box = (await page.locator(`.cal-mo-pick [data-cal-drop-day="${day}"]`).boundingBox())!;
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    };
    const first = await center("2026-11-10");
    const last = await center("2026-11-12");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
    await page.locator(".cal-mo-pick [data-band=only]").waitFor();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [last] });
    await expect.poll(() => page.locator(".cal-mo-pick [data-band]").count()).toBe(3);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const editor = page.getByRole("dialog", { name: "New event" });
    await editor.waitFor();
    expect(await editor.getByRole("button", { name: "End date" }).textContent()).toContain("12");
  } finally {
    await page.close();
  }
}, 60_000);

it("changes the date of a timed Month band's end and keeps its clock time", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await dayHours(page, "month", undefined, true, "&state=range&record-times");
    const band = page.getByRole("button", { name: /Night watch/ });
    const grip = (await band.locator("[data-cal-resize=end]").boundingBox())!;
    const day = (await page.locator(".oh-mo-cell[data-cal-drop-day='2026-11-17']").boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(day.x + day.width / 2, day.y + day.height - 8);
    await expect.poll(() => page.locator(".cal-day-range-preview").count()).toBe(2);
    await page.mouse.up();
    await expect
      .poll(() => writtenTimes(page))
      .toEqual({
        start: { kind: "zoned", value: "20261112T211500", zone: "Europe/Zurich" },
        end: { kind: "zoned", value: "20261117T084500", zone: "Europe/Zurich" },
      });
  } finally {
    await page.close();
  }
}, 60_000);

const navigationDates = ["2027-01-04", "2027-05-24", "2027-09-29", "2027-12-06", "2027-12-27"];
const navigationTitles = {
  en: { week: [/4 – 10 January 2027/, /24 – 30 May 2027/, /27 Dec 2027 – 2 Jan 2028/] },
  de: { week: [/Januar 2027/, /Mai 2027/, /Dez\.? 2027.*Jan\.? 2028/] },
};

it.each([320, 390, 719, 1030, 1440])(
  "fits every toolbar control and keeps date navigation in place at %i px",
  async (width) => {
    const device = width < 400 ? "phone" : width === 719 ? "fold" : "desktop";
    const page = await browser!.newPage({ viewport: { width, height: 900 }, hasTouch: device !== "desktop" });
    try {
      const head = page.locator(".oh-calhead");
      for (const lang of ["en", "de"] as const) {
        const beforeByView = new Map<string, number>();
        for (const view of ["day", "week", "month"]) {
          const positions = [];
          const titles = new Set<string | null>();
          for (const day of navigationDates) {
            await openCalendar(
              page,
              view,
              false,
              `&day=${day}&lang=${lang}&weeks=1&device=${device}&viewport`,
            );
            const title = head.locator(".oh-calhead-goto");
            await title.waitFor();
            await page.evaluate(() => document.fonts.ready);
            titles.add(await title.getAttribute("aria-label"));
            const controls = await head.getByRole("button").evaluateAll((buttons) =>
              buttons.map((button) => {
                const { left, right } = button.getBoundingClientRect();
                return { left, right, part: button.closest("[data-part]")?.getAttribute("data-part") };
              }),
            );
            const label = `${width}px ${lang} ${view} ${day}`;
            expect(
              controls.some(({ part }) => part === "more"),
              label,
            ).toBe(true);
            if (width === 320) {
              const fit = await title.evaluate((button) => ({
                width: button.clientWidth,
                full: button.scrollWidth,
                overflow: getComputedStyle(button).textOverflow,
              }));
              expect(fit.width, label).toBeGreaterThan(16);
              expect(fit.overflow, label).toBe("ellipsis");
              if (day === "2027-09-29") expect(fit.full, label).toBeGreaterThan(fit.width);
            }
            expect(
              controls.filter(({ left, right }) => left < 0 || right > width),
              label,
            ).toEqual([]);
            const navigation = controls.filter(
              ({ part }) => part === "before" || part === "after" || part === "today",
            );
            expect(
              navigation.map(({ part }) => part),
              label,
            ).toEqual(width === 1030 ? ["before", "after"] : ["before", "after", "today"]);
            positions.push(navigation.map(({ left }) => left));
          }
          expect(titles.size).toBeGreaterThanOrEqual(4);
          expect(positions, `${width}px ${lang} ${view}`).toEqual(positions.map(() => positions[0]));
          beforeByView.set(view, positions[0][0]);
          if (width === 1440 && view === "week") {
            const labels = [...titles];
            navigationTitles[lang].week.forEach((sample) =>
              expect(labels.some((label) => sample.test(label ?? ""))).toBe(true),
            );
          }
        }
        if (width === 1440) expect(beforeByView.get("month")).toBeLessThan(beforeByView.get("week")!);
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("paints each week divider as a one-pixel dash pattern through scrolling", async () => {
  const page = await browser!.newPage({ viewport: { width: 1443, height: 900 }, deviceScaleFactor: 1 });
  try {
    await openCalendar(page, "week", false, "&viewport");
    const columns = page.locator(".oh-tg-col[data-divider]");
    const scroller = page.locator(".oh-tg-scroll");
    await columns.first().waitFor();
    expect(await columns.count()).toBe(6);
    await page.addStyleTag({ content: ".oh-tg-col::after { --cal-rule-color: red }" });

    for (const scrollTop of [0, 97]) {
      await scroller.evaluate((element, offset) => (element.scrollTop = offset), scrollTop);
      const viewport = (await scroller.boundingBox())!;
      for (const divider of await columns.all()) {
        const column = (await divider.boundingBox())!;
        const clip = { x: Math.round(column.x) - 1, y: Math.ceil(viewport.y) + 24, width: 3, height: 24 };
        const png = await page.screenshot({ clip });
        const rows = await page.evaluate(
          async (src) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
            return Array.from({ length: canvas.height }, (_, y) =>
              Array.from({ length: canvas.width }, (_, x) => {
                const pixel = (y * canvas.width + x) * 4;
                return data[pixel] - data[pixel + 1] > 60 ? x : -1;
              }).filter((x) => x >= 0),
            );
          },
          `data:image/png;base64,${png.toString("base64")}`,
        );
        expect(rows.slice(4)).toEqual(rows.slice(0, -4));
        expect(rows.slice(0, 4).flat().length).toBeGreaterThanOrEqual(1);
        expect(rows.slice(0, 4).flat().length).toBeLessThanOrEqual(2);
        expect(rows.flat().every((x) => x === 1)).toBe(true);
      }
    }
    // A thin rule in the scrolling grid must paint without a separate full-height mask.
    expect(await columns.first().evaluate((el) => getComputedStyle(el, "::after").maskImage)).toBe("none");

    await openCalendar(page, "day", false);
    await page.locator(".oh-tg-col").waitFor();
    expect(await columns.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

const tapTargets = renderToStaticMarkup(
  <div>
    <CalendarHead
      title="9 – 15 November"
      shortTitle="9 – 15 Nov"
      hot
      goTo={{ label: "Choose a date" }}
      before={{ label: "Before" }}
      after={{ label: "After" }}
      today={{ label: "Today", alwaysOnPhone: true }}
      more={{ label: "More" }}
    />
    <div className="oh-tg-col" style={{ height: 260 }}>
      <div className="oh-tg-in">
        {[40, 62, 160, 212].map((top, index) => (
          <EventChip
            key={top}
            size="block"
            tone={243}
            title={["Review", "Lunch", "Call", "Coffee"][index]!}
            place={{ top, height: [16, 16, 26, 40][index]! }}
          />
        ))}
      </div>
    </div>
  </div>,
);
for (const engine of [chromium, webkit]) {
  it(
    engine.name() + " keeps Calendar taps clear of adjacent events and controls",
    async () => {
      const browser = await engine.launch();
      try {
        for (const [device, width] of [
          ["phone", 390],
          ["phone", 344],
          ["fold", 719],
        ] as const) {
          const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true });
          await page.setContent(pageOf({ html: tapTargets, root: `data-device="${device}" data-touch="1"` }));
          const hits = await page.locator(".oh-calhead-part button, .oh-ev").evaluateAll((buttons) =>
            buttons.map((button) => {
              const r = button.getBoundingClientRect();
              const x = Math.floor(r.x + r.width / 2),
                y = Math.floor(r.y + r.height / 2);
              const hit = (x: number, y: number) => button.contains(document.elementFromPoint(x, y));
              const span = (dx: number, dy: number) => {
                let count = 0;
                for (const direction of [-1, 1])
                  for (
                    let i = direction === 1 ? 0 : 1;
                    i < 80 && hit(x + i * dx * direction, y + i * dy * direction);
                    i++
                  )
                    count++;
                return count;
              };
              return {
                width: span(1, 0),
                height: span(0, 1),
                drawn: r.height,
                intact: hit(x, r.top + 1) && hit(x, r.bottom - 1),
              };
            }),
          );
          expect(hits.slice(-4).map((h) => h.drawn)).toEqual([20, 20, 24, 38]);
          expect(hits.length).toBeGreaterThanOrEqual(8);
          for (const h of hits) {
            expect.soft(h.intact).toBe(true);
            expect.soft(Math.min(h.width, h.height), String(width)).toBeGreaterThanOrEqual(40);
          }
          await page.close();
        }
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}
