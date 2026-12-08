/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  UPDATED,
  ZURICH,
} from "../calsetup/world.js";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const route = "#/cal/week/2026-11-16/e/firing";
const original = "Panel installation";
const unfinished = "Panel installation moved indoors";
const atHour = (hour: number) => new Date(Date.UTC(2026, 10, 16, hour)).toISOString();
const calendarTime = (hour: number) => atHour(hour).slice(0, 19).replace(/[-:]/g, "");
const fixture: CalendarEventRecord = {
  id: "firing",
  calendarId: "cal-1",
  uid: "firing",
  recurrenceId: "",
  thisAndFuture: false,
  sequence: 0,
  status: "confirmed",
  title: original,
  notes: null,
  place: null,
  callLink: null,
  start: { kind: "zoned", value: calendarTime(9), zone: ZURICH },
  end: { kind: "zoned", value: calendarTime(10), zone: ZURICH },
  duration: null,
  startsAt: UPDATED,
  endsAt: UPDATED,
  occurrenceAt: null,
  repeat: null,
  busy: true,
  private: false,
  organizer: null,
  myAnswer: null,
  heldBack: false,
  invitees: [],
  alarms: [],
  cut: false,
  writes: [],
  portableCopy: true,
  updatedAt: UPDATED,
};

function mount(record: CalendarEventRecord, options: { zone?: string; pending?: boolean } = {}) {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  const second = { ...record, id: "other", uid: "other", title: "Different event" };
  world.put("calendar_event", second.id, second);
  const press = vi.fn(async (_act: Parameters<typeof world.port.press>[0]) => ({ key: "edit" }));
  world.port.press = press;
  if (options.pending) world.port.flush = () => new Promise(() => undefined);
  const to = (id: string) => route.replace(/firing$/, id);
  return { ...mountFrame(to(record.id), world, NONE, { timeZone: options.zone }), press, world };
}

async function edit() {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  return form();
}
const form = () => within(screen.getByRole("dialog", { name: "Edit event" }));
const title = () => form().getByRole<HTMLInputElement>("textbox", { name: "Event title" });
const type = (value = unfinished) => fireEvent.change(title(), { target: { value } });
const save = () => fireEvent.click(form().getByRole("button", { name: "Save" }));
const close = () => fireEvent.click(form().getByRole("button", { name: "Close" }));
const saved = { ...fixture, title: unfinished, updatedAt: atHour(12) };

it("a confirmed save clears its recovery even when the tab reloads before the receipt", async () => {
  const first = mount(fixture, { pending: true });
  await edit();
  type();
  save();
  expect(first.press).toHaveBeenCalledTimes(1);
  expect(first.press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: fixture.id,
      change: { title: unfinished },
    }),
  );
  first.unmount();
  // On the next load the shared mirror has the committed edit, but the old editor never received its receipt.
  const next = mount(saved);
  expect(await screen.findByRole("dialog", { name: unfinished })).toBeTruthy();
  await edit();
  expect(title().value).toBe(unfinished);
  expect(form().getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  expect(next.press).not.toHaveBeenCalled();
  next.unmount();

  mount({ ...fixture, title: "New title after the confirmed save", updatedAt: atHour(13) });
  await edit();
  expect(title().value).toBe("New title after the confirmed save");
});

it("a save acknowledged in the open editor clears recovery and sends a single update", async () => {
  const first = mount(fixture);
  await edit();
  type();
  save();
  await screen.findByRole("dialog", { name: original });
  expect(first.press).toHaveBeenCalledTimes(1);
  first.unmount();
  mount(saved);
  await edit();
  expect(title().value).toBe(unfinished);
  expect(form().getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

it("an unfinished event edit cannot open onto a different event", async () => {
  const first = mount(fixture);
  await edit();
  type();
  first.unmount();
  const second = mount({ ...fixture, id: "other", uid: "other", title: "Different event" });
  await edit();
  expect(title().value).toBe("Different event");
  expect(second.press).not.toHaveBeenCalled();
});

it("Undo after a reload in a different zone still saves a floating event title alone", async () => {
  const floating = {
    ...fixture,
    start: { kind: "floating" as const, value: calendarTime(9) },
    end: { kind: "floating" as const, value: calendarTime(10) },
  };
  const first = mount(floating);
  await edit();
  type();
  first.unmount();
  const second = mount(floating, { zone: "America/New_York" });
  await edit();
  expect(title().value).toBe(unfinished);
  close();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "Event title" })).value).toBe(
    unfinished,
  );
  save();
  expect(second.press).toHaveBeenCalledTimes(1);
  expect(second.press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: fixture.id,
      change: { title: unfinished },
    }),
  );
});

it("a recovered all-events edit retains the version that the title was actually edited against", async () => {
  const at = String(Date.UTC(2026, 10, 17));
  const record: CalendarEventRecord = {
    ...fixture,
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: atHour(0),
    personalSeries: true,
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  };
  const nextVersion = atHour(12);
  function series(row: CalendarEventRecord) {
    const world = mirror();
    world.put("calendar_connection", "conn-1", connectionRecord({ provider: "caldav" }));
    world.put("calendar", "cal-1", calendarRecord());
    world.put("calendar_event", row.id, row);
    const press = vi.fn(async (_act: Parameters<typeof world.port.press>[0]) => ({ key: "edit" }));
    world.port.press = press;
    world.port.verdict = () => {
      const action = press.mock.lastCall?.[0];
      return action?.kind === "calendar_event_update" && action.base !== row.updatedAt
        ? { kind: "refused", word: "version_stale", details: null }
        : null;
    };
    return { ...mountFrame(`#/cal/week/2026-11-17/e/firing@${at}`, world, NONE), press };
  }
  const first = series(record);
  await edit();
  type();
  first.unmount();
  const second = series({ ...record, title: "A newer edit from another device", updatedAt: nextVersion });
  await edit();
  expect(title().value).toBe(unfinished);
  save();
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  expect(second.press).toHaveBeenCalledTimes(1);
  expect(second.press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: fixture.id,
      base: record.updatedAt,
      change: { title: unfinished },
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /All events/ }));
  expect(second.press).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      kind: "calendar_event_update",
      eventId: fixture.id,
      base: nextVersion,
      change: { title: unfinished },
    }),
  );
});

it("Undo does not offer an identical edit which the confirmed mirror already holds", async () => {
  const first = mount(fixture);
  await edit();
  type();
  close();
  const undo = await screen.findByRole("button", { name: "Undo" });
  act(() => first.world.put("calendar_event", fixture.id, saved));
  expect(first.world.engine.store.get<CalendarEventRecord>("calendar_event", fixture.id)?.title).toBe(
    unfinished,
  );
  await act(async () => {
    fireEvent.click(undo);
  });
  await screen.findByRole("dialog", { name: "Edit event" });
  expect(title().value).toBe(unfinished);
  expect(form().getByRole<HTMLButtonElement>("button", { name: "Save", exact: true }).disabled).toBe(true);
  expect(first.press).not.toHaveBeenCalled();
});
