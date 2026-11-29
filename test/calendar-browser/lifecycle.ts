import { expect, type Locator, type Page } from "@playwright/test";
import { addDays, dayLong, dayShort, eventTimeOf } from "@ohmail/app-logic/calendar";
import { intlZones, momentOrUtc } from "@ohmail/cal-core";
import { calendarPool, passDb } from "@ohmail/organizer/calendar-sync";
import { calendarWriteDrain } from "@ohmail/organizer/calendar/write-drain";
import { createLogger } from "@trafficflow/core";
import type { Tx } from "@trafficflow/db";
import type { CalendarAct } from "@ohmail/wire";
import { connection, google } from "../../packages/cal-providers/test/support/google-events-fake.js";
import type { startBench } from "../journeys/bench/web.js";
import {
  box,
  browserPerson,
  failureMessage,
  cellPoint,
  dateField,
  editEditor,
  grid,
  hold,
  newEditor,
  reachDay,
  timePoint,
  workingWeek,
  type CalendarBrowser,
} from "./gestures.js";

type Bench = Awaited<ReturnType<typeof startBench>>;
type TripView = "day" | "week" | "month";
const route = (view: TripView, day: string) => `#/cal/${view}/${day}`;
const titleOf = (page: Page, title: string) =>
  page.locator(".cal-body-view [data-record]").filter({ hasText: title });
const field = (card: Locator, name: string) => card.getByRole("textbox", { name, exact: true });
const calendar = { id: "studio" };
const zones = intlZones();
const signal = new AbortController().signal;
const zoned = (day: string, time: string) =>
  eventTimeOf({
    kind: "zoned",
    zone: "Europe/Zurich",
    value: day.replaceAll("-", "") + "T" + time.replace(":", "") + "00",
  });

function providerFor(bench: Bench, browser: CalendarBrowser) {
  const turn = bench.calendarWriteTurn;
  if (!turn) throw new Error("The calendar journey needs its write drain");
  const fake = google({ calendarId: calendar.id });
  const drain = calendarWriteDrain({
    clock: { now: Date.now },
    zones,
    log: createLogger({ service: "worker", level: "error", sink: () => {} }),
  });
  const key = { accountId: browser.account.accountId, id: browser.fixture.connectionId };
  const flush = () =>
    turn(async (db) => {
      await drain({
        db: passDb(calendarPool(db as unknown as Tx), key.accountId),
        key,
        connection,
        provider: { ...fake, notices: null },
        signal,
      });
    });
  const read = async () => {
    const result = await fake.reader.readChanges(
      connection,
      calendar,
      null,
      { limit: 250, cursor: null, window: null },
      signal,
    );
    if (!result.ok) throw new Error("The fake calendar could not be read");
    return result.value.items;
  };
  return { read, flush };
}

async function write(page: Page, command: () => Promise<unknown>, timeout: number) {
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith("/calendar/writes") && r.request().method() === "POST",
    { timeout },
  );
  await command();
  const answer = await response;
  let hint: string | undefined;
  if (answer.status() !== 202) {
    const text = await answer.text();
    hint = text
      .split("\n", 1)[0]
      ?.replace(/[^\s@]+@[^\s@]+/g, "[address]")
      .slice(0, 220);
  }
  expect(answer.status(), hint).toBe(202);
  return answer;
}

async function edit(browser: CalendarBrowser, view: TripView, day: string, title: string) {
  await browser.go(route(view, day));
  const chip = titleOf(browser.page, title).first();
  await chip.click();
  await browser.page.getByRole("button", { name: "Edit", exact: true }).click();
  const card = editEditor(browser.page);
  await expect(card).toBeVisible();
  return card;
}

async function drawTrip(browser: CalendarBrowser, view: TripView, from: string, days: number) {
  const { page, phone } = browser;
  const end = addDays(from, days);
  const first =
    view === "month"
      ? await cellPoint(grid(page, "month", from), phone ? 0.5 : 0.65)
      : await timePoint(page, from, 603);
  const drag = await hold(browser, first);
  if (view !== "month") await reachDay(browser, drag.move, view, from, days, first.y);
  const last =
    view === "month"
      ? await cellPoint(grid(page, "month", end), phone ? 0.5 : 0.65)
      : await timePoint(page, end, 660);
  await drag.move(last);
  if (view !== "month") await expect(grid(page, "time", end).locator('[data-drag="copy"]')).toBeVisible();
  await drag.release();
}

async function dragTrip(
  browser: CalendarBrowser,
  view: TripView,
  title: string,
  from: string,
  grip: "move" | "end",
) {
  const { page, phone, go } = browser;
  const end = addDays(from, 1);
  await go(route(view, from));
  const kind = view === "month" ? "month" : "time";
  const chip =
    view === "month"
      ? titleOf(page, title).first()
      : grid(page, "time", from).locator(".oh-ev").filter({ hasText: title });
  const part = grip === "end" ? chip.locator('[data-cal-resize="end"]') : chip;
  await part.scrollIntoViewIfNeeded();
  const source = await cellPoint(part, grip === "end" ? 0.5 : 0.18);
  if (view === "month" && !phone && grip === "move") source.x = (await cellPoint(grid(page, kind, from))).x;
  const drag = await hold(browser, source, view !== "month" && grip === "end");
  if (view !== "month") await reachDay(browser, drag.move, view, from, 1, source.y);
  const target = await cellPoint(grid(page, kind, end), phone ? 0.5 : 0.65);
  await drag.move({ x: target.x, y: kind === "time" ? source.y : target.y });
  await expect(page.locator(".cal-drag-when")).toBeVisible();
  if (view === "month" && phone) {
    await expect(grid(page, kind, end)).toHaveAttribute("data-cal-drop-active", "");
  } else {
    await expect(page.locator('[data-drag="copy"]').first()).toBeVisible();
  }
  return drag.release;
}

async function walkTrip(bench: Bench, browser: CalendarBrowser, view: TripView) {
  const { page, go, fixture } = browser;
  const provider = providerFor(bench, browser);
  const commit = async (step: string, command: () => Promise<unknown>, timeout = 6_000) => {
    try {
      await write(page, command, timeout);
      await provider.flush();
    } catch (error) {
      throw new Error(`${step}: ${failureMessage(error)}`);
    }
  };
  const mon = workingWeek(fixture.date);
  const [tue, wed, thu, fri, sat, sun] = [1, 2, 3, 4, 5, 6].map((n) => addDays(mon, n)) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const title = "Weekend trip";
  const changed = "Weekend rail trip";
  const drawn = "Trip drawn on the calendar";
  let id: string | undefined;
  const confirm = async (name: string, from: string, start: string, to: string, end: string) => {
    const rows = await provider.read();
    const row = rows.find((item) => item.kind === "upsert" && item.event.summary === name);
    if (row?.kind !== "upsert") throw new Error("The event did not arrive at the provider");
    expect(row.event.start).toEqual(zoned(from, start));
    expect(row.event.end).toEqual(zoned(to, end));
    if (id !== undefined) expect(row.id).toBe(id);
    id = row.id;
    await page.reload({ waitUntil: "domcontentloaded" });
    const chip = titleOf(page, name).first();
    await expect(chip).toBeVisible();
    await expect(chip).not.toHaveAttribute("aria-busy", "true");
  };
  const remove = async (name: string, day: string, menu: boolean) => {
    await go(route(view, day));
    const chip = titleOf(page, name).first();
    if (menu) {
      await chip.press("ContextMenu");
      await commit(
        "delete from menu",
        () => page.getByRole("menuitem", { name: "Delete", exact: true }).click(),
        20_000,
      );
    } else {
      await chip.click();
      await commit(
        "delete from card",
        () => page.getByRole("button", { name: "Delete event", exact: true }).click(),
        20_000,
      );
    }
    expect((await provider.read()).find((item) => item.id === id)).toMatchObject({ kind: "gone" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "New event", exact: true })).toBeVisible();
    await expect(titleOf(page, name)).toHaveCount(0);
    id = undefined;
  };
  if (view === "month" && browser.phone) {
    await go(route(view, fixture.date));
    await expect(titleOf(page, "Workshop").first()).toBeVisible();
  }
  await go(route(view, mon));
  if (view !== "month") await expect(grid(page, "time", mon)).toBeVisible();
  await page.getByRole("button", { name: "New event", exact: true }).press("Enter");
  const draft = newEditor(page);
  await expect(draft, "the New event button opens the editor").toBeVisible();
  await field(draft, "New event").fill(title);
  await field(draft, "Start time").fill("10:00");
  await dateField(draft, "End date", wed);
  await field(draft, "End time").fill("11:00");
  await expect(draft.getByText("2 days, 1 hour", { exact: true })).toBeVisible();
  await commit("add the trip", () => draft.getByRole("button", { name: "Add", exact: true }).press("Enter"));
  await confirm(title, mon, "10:00", wed, "11:00");

  const moved = await edit(browser, view, mon, title);
  await dateField(moved, "Event date", tue);
  await expect(moved.getByText("2 days, 1 hour", { exact: true })).toBeVisible();
  await commit("move in the editor", () => moved.getByRole("button", { name: "Save", exact: true }).click());
  await go(route(view, tue));
  await confirm(title, tue, "10:00", thu, "11:00");

  const resized = await edit(browser, view, tue, title);
  await dateField(resized, "End date", fri);
  await field(resized, "Event title").fill(changed);
  await commit("resize and rename in the editor", () =>
    resized.getByRole("button", { name: "Save", exact: true }).click(),
  );
  await confirm(changed, tue, "10:00", fri, "11:00");

  await commit("move by drag", await dragTrip(browser, view, changed, tue, "move"));
  await go(route(view, wed));
  await confirm(changed, wed, "10:00", sat, "11:00");
  await commit("resize by drag", await dragTrip(browser, view, changed, sat, "end"));
  await confirm(changed, wed, "10:00", sun, "11:00");
  await remove(changed, wed, false);

  await go(route(view, mon));
  await drawTrip(browser, view, mon, 2);
  await expect(draft, "the range drag opens the editor").toBeVisible();
  await field(draft, "New event").fill(drawn);
  const [from, to] = view === "month" ? ["09:00", "10:00"] : ["10:00", "11:00"];
  await expect(field(draft, "Start time")).toHaveValue(from);
  await expect(field(draft, "End time")).toHaveValue(to);
  await commit("add the trip", () => draft.getByRole("button", { name: "Add", exact: true }).press("Enter"));
  await confirm(drawn, mon, from, wed, to);
  await remove(drawn, mon, !browser.phone);
}

async function walkAutumnSeries(bench: Bench, browser: CalendarBrowser, folded: boolean) {
  const { page, go } = browser;
  const provider = providerFor(bench, browser);
  const first = "2026-10-24";
  const repeat = "2026-10-31";
  const title = folded ? "Repeated-hour train" : "Overnight weekend train";
  const draft = newEditor(page);
  const button = (card: Locator, name: string) => card.getByRole("button", { name, exact: true });
  const duration = (card: Locator, hours: number) =>
    expect(card.getByText(`${hours} hours`, { exact: true })).toBeVisible();
  const form = editEditor(page);
  const openOccurrence = async (day: string) => {
    await go(route("week", day));
    await grid(page, "time", day).getByText(title, { exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(form).toBeVisible();
  };
  const commit = async (editor: Locator, command: () => Promise<unknown>) => {
    await write(page, command, 15_000);
    await expect(editor).toHaveCount(0);
    await provider.flush();
    const row = (await provider.read()).find(
      (item) => item.kind === "upsert" && item.event.summary === title,
    );
    if (row?.kind !== "upsert" || !row.event.start || !row.event.end)
      throw new Error("The provider did not return the series");
    await page.reload({ waitUntil: "domcontentloaded" });
    return { start: row.event.start, end: row.event.end };
  };
  await go(route("week", first) + (folded ? "?panel=new&slot=1410-1650" : "?panel=new&slot=1350-1710"));
  await field(draft, "New event").fill(title);
  if (folded) await field(draft, "Start time").fill("22:30");
  await duration(draft, folded ? 5 : 7);
  await button(draft, "Repeat").click();
  await page.getByRole("menuitemradio", { name: /Every week on Saturday/ }).click();
  const created = await commit(draft, () => button(draft, "Add").press("Enter"));
  expect(momentOrUtc(created.end, zones)).toBe(Date.UTC(2026, 9, 25, folded ? 1 : 3, 30));

  await openOccurrence(repeat);
  await expect(button(form, "Event date")).toContainText("31 Oct");
  await expect(button(form, "End date")).toContainText("1 Nov");
  await expect(field(form, "Start time")).toHaveValue("22:30");
  await expect(field(form, "End time")).toHaveValue(folded ? "03:30" : "05:30");
  await duration(form, folded ? 5 : 7);
  await field(form, "Start time").fill("23:30");
  await expect(field(form, "End time")).toHaveValue(folded ? "04:30" : "06:30");
  await duration(form, folded ? 5 : 7);
  await button(form, "Save").click();
  const moved = await commit(form, () => page.getByRole("menuitem", { name: /All events/ }).click());
  expect(moved.start).toEqual(zoned(first, "23:30"));
  expect(momentOrUtc(moved.end, zones)).toBe(Date.UTC(2026, 9, 25, folded ? 2 : 4, 30));
  await openOccurrence(first);
  await expect(button(form, "Event date")).toContainText("24 Oct");
  await expect(button(form, "End date")).toContainText("25 Oct");
  await expect(field(form, "Start time")).toHaveValue("23:30");
  await expect(field(form, "End time")).toHaveValue(folded ? "03:30" : "05:30");
  await duration(form, folded ? 5 : 7);
}

async function shortenSpringSeries(bench: Bench, browser: CalendarBrowser) {
  const { page, go } = browser;
  const provider = providerFor(bench, browser);
  const first = "2026-03-28";
  const later = "2026-04-04";
  const title = "Weekend train series";
  const draft = newEditor(page);
  const form = editEditor(page);
  const button = (card: Locator, name: string) => card.getByRole("button", { name, exact: true });
  const openLater = async () => {
    await go(route("week", later));
    await grid(page, "time", later).getByText(title, { exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(form).toBeVisible();
  };

  await go(route("week", first) + "?panel=new&slot=1350-2910");
  await field(draft, "New event").fill(title);
  await expect(field(draft, "Start time")).toHaveValue("22:30");
  await expect(button(draft, "End date")).toContainText("30 Mar");
  await expect(field(draft, "End time")).toHaveValue("00:30");
  await button(draft, "Repeat").click();
  await page.getByRole("menuitemradio", { name: /Every week on Saturday/ }).click();
  await write(page, () => button(draft, "Add").press("Enter"), 15_000);
  await expect(draft).toHaveCount(0);
  await provider.flush();
  await page.reload({ waitUntil: "domcontentloaded" });

  await openLater();
  await expect(button(form, "Event date")).toContainText("4 Apr");
  await expect(button(form, "End date")).toContainText("5 Apr");
  await expect(field(form, "End time")).toHaveValue("23:30");
  await dateField(form, "End date", later);
  await field(form, "End time").fill("23:00");
  await expect(button(form, "End date")).toContainText("4 Apr");
  await expect(field(form, "Start time")).toHaveValue("22:30");
  await expect(field(form, "End time")).toHaveValue("23:00");
  await button(form, "Save").click();
  await write(page, () => page.getByRole("menuitem", { name: /All events/ }).click(), 15_000);
  await expect(form).toHaveCount(0);
  await provider.flush();

  const row = (await provider.read()).find((item) => item.kind === "upsert" && item.event.summary === title);
  if (row?.kind !== "upsert") throw new Error("The provider did not return the shortened series");
  expect(row.event.start).toEqual(zoned(first, "22:30"));
  expect(row.event.end).toEqual(zoned(first, "23:00"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await openLater();
  await expect(button(form, "End date")).toContainText("4 Apr");
  await expect(field(form, "End time")).toHaveValue("23:00");
}

async function moveIntoRepeatedHour(bench: Bench, browser: CalendarBrowser) {
  const { page, go } = browser;
  const day = "2026-10-25";
  const title = "Short night transfer";
  const form = newEditor(page);
  const provider = providerFor(bench, browser);
  await go(route("week", day) + "?panel=new&slot=1420-1440");
  await field(form, "New event").fill(title);
  const start = field(form, "Start time");
  const end = field(form, "End time");
  const endDate = form.getByRole("button", { name: "End date", exact: true });
  await expect(start).toHaveValue("23:40");
  await expect(end).toHaveValue("00:00");
  await expect(endDate).toContainText("26 Oct");
  await start.fill("02:50");
  await expect(end).toHaveValue("02:10");
  await expect(endDate).toContainText("25 Oct");
  await expect(form.getByText("The event ends in the second occurrence of this hour.")).toBeVisible();
  await write(page, () => form.getByRole("button", { name: "Add", exact: true }).press("Enter"), 15_000);
  await expect(form).toHaveCount(0);
  await provider.flush();
  const row = (await provider.read()).find((item) => item.kind === "upsert" && item.event.summary === title);
  if (row?.kind !== "upsert" || !row.event.start || !row.event.end)
    throw new Error("The provider did not return both ends of the short transfer");
  expect(momentOrUtc(row.event.start, zones)).toBe(Date.UTC(2026, 9, 25, 0, 50));
  expect(momentOrUtc(row.event.end, zones)).toBe(Date.UTC(2026, 9, 25, 1, 10));
}

export async function checkSuggestedEndDate(bench: Bench) {
  for (const phone of [false, true]) {
    const browser = await browserPerson(bench, phone);
    const { page, go } = browser;
    try {
      const first = "2026-11-19";
      const last = "2026-11-20";
      const title = "Night train";
      const home = route("month", first);
      const draft = newEditor(page);
      const end = field(draft, "End time");
      const date = draft.getByRole("button", { name: "End date", exact: true });
      const provider = providerFor(bench, browser);
      await go(home + "?panel=new&slot=1320-1380");
      await field(draft, "New event").fill(title);
      await expect(field(draft, "Start time")).toHaveValue("22:00");
      await end.fill("01:00");
      await expect(date).toContainText("20 Nov");
      await date.press("Enter");
      const picker = page.getByRole("dialog", { name: "End date", exact: true });
      const selected = picker.locator(`[data-day="${last}"]`);
      await expect(selected).toBeFocused();
      await selected.press("Enter");
      await expect(picker).toHaveCount(0);
      await end.fill("23:00");
      await expect(date).toContainText("20 Nov");
      await expect(draft.getByText("1 day, 1 hour", { exact: true })).toBeVisible();
      await write(page, () => draft.getByRole("button", { name: "Add", exact: true }).press("Enter"), 15_000);
      await expect(draft).toHaveCount(0);
      await expect.poll(() => new URL(page.url()).hash).toBe(home);
      await provider.flush();
      const row = (await provider.read()).find(
        (item) => item.kind === "upsert" && item.event.summary === title,
      );
      if (row?.kind !== "upsert") throw new Error("The provider did not return the trip");
      expect(row.event.start).toEqual(zoned(first, "22:00"));
      expect(row.event.end).toEqual(zoned(last, "23:00"));
      console.info(`Confirmed end date kept at ${phone ? "phone" : "desktop"} width`);
    } finally {
      await page.close();
    }
  }
}

export async function checkMidnightAllDayToggle(bench: Bench) {
  for (const phone of [false, true]) {
    const browser = await browserPerson(bench, phone);
    const { page, go } = browser;
    try {
      const day = "2026-11-19";
      const title = "Last train";
      const home = route("week", day);
      const form = newEditor(page);
      const provider = providerFor(bench, browser);
      await go(home + "?panel=new&slot=1380-1440");
      await field(form, "New event").fill(title);
      const start = field(form, "Start time");
      const end = field(form, "End time");
      const endDate = form.getByRole("button", { name: "End date", exact: true });
      const allDay = form.getByRole("switch", { name: "All day", exact: true });
      await expect(start).toHaveValue("23:00");
      await expect(end).toHaveValue("00:00");
      await allDay.press("Space");
      await expect(allDay).toBeChecked();
      await expect(endDate).toContainText("19 Nov");
      await allDay.press("Space");
      await expect(allDay).not.toBeChecked();
      await expect(start).toHaveValue("23:00");
      await expect(end).toHaveValue("00:00");
      await expect(endDate).toContainText("20 Nov");
      await write(page, () => form.getByRole("button", { name: "Add", exact: true }).press("Enter"), 15_000);
      await expect(form).toHaveCount(0);
      await expect.poll(() => new URL(page.url()).hash).toBe(home);
      await provider.flush();
      const row = (await provider.read()).find(
        (item) => item.kind === "upsert" && item.event.summary === title,
      );
      if (row?.kind !== "upsert") throw new Error("The provider did not return the midnight event");
      expect(row.event.start).toEqual(zoned(day, "23:00"));
      expect(row.event.end).toEqual(zoned("2026-11-20", "00:00"));
      console.info(`All day round trip kept midnight at ${phone ? "phone" : "desktop"} width`);
    } finally {
      await page.close();
    }
  }
}

async function walkSeriesResize(bench: Bench, browser: CalendarBrowser, season: "autumn" | "spring") {
  const { page, go } = browser;
  const provider = providerFor(bench, browser);
  const spring = season === "spring";
  const first = spring ? "2026-03-28" : "2026-10-24";
  const last = spring ? "2026-04-05" : "2026-11-01";
  const title = spring ? "Spring overnight train" : "Autumn overnight train";
  const draft = newEditor(page);
  await go(route("week", first) + (spring ? "?panel=new&slot=1350-1530" : "?panel=new&slot=1350-1590"));
  await field(draft, "New event").fill(title);
  await expect(field(draft, "Start time")).toHaveValue("22:30");
  await expect(field(draft, "End time")).toHaveValue(spring ? "01:30" : "02:30");
  await draft.getByRole("button", { name: "Repeat", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /Every week on Saturday/ }).click();
  await write(page, () => draft.getByRole("button", { name: "Add", exact: true }).press("Enter"), 15_000);
  await provider.flush();
  await page.reload({ waitUntil: "domcontentloaded" });

  await go(route("week", last));
  const day = grid(page, "time", last);
  const chip = day.locator(".oh-ev").filter({ hasText: title });
  const grip = chip.locator('[data-cal-resize="end"]');
  await grip.scrollIntoViewIfNeeded();
  await timePoint(page, last, 210);
  const from = await cellPoint(grip, 0.5);
  const hour = (await box(day)).height / 24;
  const drag = await hold(browser, from);
  await drag.move({ x: from.x, y: from.y + (spring ? 2 : 1) * hour });
  await expect(page.locator(".cal-drag-when")).toContainText("03:30");
  await drag.release();
  await write(page, () => page.getByRole("menuitem", { name: /All events/ }).click(), 15_000);
  await provider.flush();
  const written = (await provider.read()).find(
    (event) => event.kind === "upsert" && event.event.summary === title,
  );
  if (written?.kind !== "upsert" || !written.event.start || !written.event.end)
    throw new Error("The provider did not return the resized series");
  expect(written.event.start).toEqual(zoned(first, "22:30"));
  expect(momentOrUtc(written.event.end, zones) - momentOrUtc(written.event.start, zones)).toBe(5 * 3_600_000);
  await page.reload({ waitUntil: "domcontentloaded" });
  const editForm = await edit(browser, "week", last, title);
  await expect(field(editForm, "End time")).toHaveValue("03:30");
}

async function editExceptionTime(browser: CalendarBrowser) {
  const { page, go, account } = browser;
  const title = "External rail trip";
  await account.planter.plantCaldavException(title);
  const date = "2026-11-13";
  await go(route("week", date));
  await grid(page, "time", date).getByText(title, { exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = editEditor(page);
  await expect(field(form, "End time")).toHaveValue("11:00");
  await field(form, "End time").fill("12:00");
  await expect(form.getByText("1 day, 18 hours", { exact: true })).toBeVisible();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  const answer = await write(page, () => page.getByRole("menuitem", { name: /This event/ }).click(), 15_000);
  const act = answer.request().postDataJSON() as CalendarAct;
  expect(act).toMatchObject({
    kind: "calendar_event_update",
    scope: { kind: "occurrence" },
    change: {
      start: { kind: "zoned", value: "20261113T180000", zone: "Europe/Zurich" },
      end: { kind: "instant", value: "20261115T110000Z" },
    },
  });
}

async function readTripInvitation(browser: CalendarBrowser, time: string) {
  const { account, fixture, page, follow } = browser;
  const title = "Rail itinerary invitation";
  const first = addDays(fixture.date, 6);
  const last = addDays(first, 2);
  const label = (day: string) => dayShort(day, "en", fixture.date.slice(0, 4));
  const { id } = await account.planter.plantCalendarInvitation(title, () => ({
    start: momentOrUtc(zoned(first, "18:00")!, zones),
    end: momentOrUtc(zoned(last, time)!, zones),
  }));
  await follow(route("week", first) + "/e/" + id + "?panel=invitations");
  const panel = page.getByRole("complementary", { name: "Invitations", exact: true });
  const prefix = `${label(first)}, 18:00–${label(last)}, ${time}`;
  await expect(panel.getByText(prefix, { exact: false }).first()).toBeVisible();
  if (!browser.phone) {
    const long = (day: string) => dayLong(day, "en", fixture.date.slice(0, 4));
    const details = panel.getByRole("dialog", { name: title, exact: true });
    await expect(details).toBeVisible();
    // The expanded card uses the list row as its visible heading.
    await expect(
      details.getByText(`${long(first)}, 18:00–${long(last)}, ${time}`, { exact: true }),
    ).toHaveCount(1);
  }
}

export async function walkTimedTrips(bench: Bench) {
  const failures: string[] = [];
  for (const phone of [false, true])
    for (const view of ["day", "week", "month"] as const) {
      const browser = await browserPerson(bench, phone);
      try {
        await walkTrip(bench, browser, view);
        console.info(`Timed trip completed in ${view} at ${phone ? "phone" : "desktop"} width`);
      } catch (error) {
        const detail = `${phone ? "phone" : "desktop"} ${view} timed trip: ${failureMessage(error)}`;
        failures.push(detail);
        console.info(detail);
      } finally {
        await browser.page.close();
      }
    }
  const finish = async (
    label: string,
    phone: boolean,
    walk: (bench: Bench, browser: CalendarBrowser) => Promise<void>,
  ) => {
    const browser = await browserPerson(bench, phone);
    try {
      await walk(bench, browser);
      console.info(label + " passed");
    } catch (error) {
      failures.push(label + ": " + failureMessage(error));
    } finally {
      await browser.page.close();
    }
  };
  await finish("Whole-series move keeps seven elapsed hours", false, (b, browser) =>
    walkAutumnSeries(b, browser, false),
  );
  await finish("Later occurrence of a repeated-hour series stays editable", false, (b, browser) =>
    walkAutumnSeries(b, browser, true),
  );
  await finish("Shortening the spring series keeps the thirty-minute edit", false, shortenSpringSeries);
  for (const season of ["autumn", "spring"] as const) {
    await finish("Series resize keeps the " + season + " preview", false, (b, browser) =>
      walkSeriesResize(b, browser, season),
    );
  }
  await finish("CalDAV exception submits the displayed end", false, (_bench, browser) =>
    editExceptionTime(browser),
  );
  for (const phone of [false, true]) {
    await finish(
      `Short transfer stays twenty minutes in the repeated hour at ${phone ? "phone" : "desktop"} width`,
      phone,
      moveIntoRepeatedHour,
    );
    for (const time of ["11:00", "00:00"]) {
      await finish(
        `Invitation ending at ${time} names both dates at ${phone ? "phone" : "desktop"} width`,
        phone,
        (_bench, browser) => readTripInvitation(browser, time),
      );
    }
  }
  if (failures.length) throw new Error(failures.join("\n\n"));
}
