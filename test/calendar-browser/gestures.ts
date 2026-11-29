import { expect, type Locator, type Page } from "@playwright/test";
import { addDays } from "@ohmail/app-logic/calendar";
import type { Bench } from "../journeys/bench/seam.js";
import { PlaywrightPerson } from "../journeys/bench/dom-playwright.js";

export type View = "day" | "week" | "month" | "year" | "agenda" | "find";
export const grid = (page: Page, kind: "time" | "month", day: string) =>
  page.locator(`[data-cal-drop-kind="${kind}"][data-cal-drop-day="${day}"]`);

export async function browserPerson(bench: Bench, phone: boolean) {
  const account = await bench.account();
  const fixture = await account.planter.plantCalendarInvitation("Workshop");
  const person = await bench.person({ account, lang: "en" });
  if (!(person instanceof PlaywrightPerson)) throw new Error("Calendar needs a web browser");
  const { page } = person;
  page.setDefaultTimeout(6_000);
  await page.setViewportSize({ width: phone ? 390 : 1440, height: phone ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const device = await page.context().newCDPSession(page);
  await device.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Zurich" });
  if (phone) await device.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const follow = (fragment: string) => person.follow(bench.origin + "/" + fragment);
  const go = async (route: string) => {
    await follow(route);
    await expect(page.getByRole("button", { name: "New event", exact: true })).toBeVisible();
    const month = page.locator(".oh-mo-weeks[data-run]");
    if (route.startsWith("#/cal/month/") && !phone)
      await expect.poll(() => month.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  };
  return { account, fixture, page, device, go, follow, phone };
}

export type CalendarBrowser = Awaited<ReturnType<typeof browserPerson>>;
export type Point = { x: number; y: number };
export const box = async (node: Locator) => {
  const rect = await node.boundingBox();
  if (!rect) throw new Error("The calendar control is outside the view");
  return rect;
};
export async function cellPoint(node: Locator, fraction = 0.66): Promise<Point> {
  const rect = await box(node);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height * fraction };
}

export async function timePoint(page: Page, day: string, minute: number) {
  const column = grid(page, "time", day);
  await expect(column).toHaveCount(1);
  const { x, y, width, height } = await box(column);
  const scroller = page.locator("[data-today-scroll]");
  const area = await box(scroller);
  let top = y + (height * minute) / 1440;
  if (top < area.y + 50 || top > area.y + area.height - 50) {
    await scroller.evaluate(
      (el, shift) => {
        el.scrollTop += shift;
      },
      top - area.y - area.height / 2,
    );
    const refreshed = await box(column);
    top = refreshed.y + (refreshed.height * minute) / 1440;
  }
  return { x: x + width / 2, y: top };
}

export async function hold({ page, phone, device }: CalendarBrowser, from: Point, touchGrip = false) {
  const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", point?: Point) =>
    device.send("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
  if (phone) {
    await send("touchStart", from);
    if (!touchGrip) {
      try {
        await expect(page.locator(".cal-body-view[data-cal-range-held]")).toHaveCount(1);
      } catch (error) {
        await send("touchCancel");
        throw error;
      }
    }
  } else {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
  }
  return {
    move: async (p: Point) => {
      if (phone) await send("touchMove", p);
      else await page.mouse.move(p.x, p.y, { steps: 4 });
    },
    release: () => (phone ? send("touchEnd") : page.mouse.up()),
  };
}

export async function reachDay(
  browser: CalendarBrowser,
  move: (point: Point) => Promise<void>,
  view: "day" | "week",
  from: string,
  days: number,
  y: number,
) {
  if (view === "week" && !browser.phone) return;
  const direction = Math.sign(days);
  for (let step = 0; step < Math.abs(days); step++) {
    const column = grid(browser.page, "time", addDays(from, step * direction));
    const rect = await box(column);
    await move({ x: direction > 0 ? rect.x + rect.width - 7 : rect.x + 7, y });
    await expect(grid(browser.page, "time", addDays(from, (step + 1) * direction))).toHaveCount(1);
  }
}

export function workingWeek(day: string) {
  const weekday = new Date(day).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

export const newEditor = (page: Page) => page.getByRole("dialog", { name: "New event", exact: true });
export const editEditor = (page: Page) => page.getByRole("dialog", { name: "Edit event", exact: true });
export const pageRoute = (page: Page) => new URL(page.url()).hash;

export async function dateField(editor: Locator, name: "Event date" | "End date", day: string) {
  await editor.getByRole("button", { name, exact: true }).click();
  await editor.page().getByRole("dialog", { name, exact: true }).locator(`[data-day="${day}"]`).click();
}

export function failureMessage(error: unknown) {
  return String(error)
    .split("\n")
    .filter(Boolean)
    .slice(0, 8)
    .join("\n")
    .replace(/[^\s@]+@[^\s@]+/g, "[address]");
}
