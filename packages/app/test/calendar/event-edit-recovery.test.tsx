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
  expect(form().getByRole<HTMLButtonElement>("button", { name: /^Save$/ }).disabled).toBe(true);
  expect(first.press).not.toHaveBeenCalled();
});

function offlineConflict(): CalendarEventRecord {
  return {
    ...fixture,
    title: "Studio visit",
    updatedAt: atHour(11),
    writes: [
      {
        id: "offline",
        key: "change",
        at: UPDATED,
        state: "refused",
        reason: "version_stale",
        part: null,
        act: {
          kind: "calendar_event_update",
          eventId: fixture.id,
          scope: { kind: "record" },
          base: UPDATED,
          change: { title: unfinished, place: "Gallery" },
        },
      },
    ],
  };
}

it.each(["Keep mine", "Keep theirs"])(
  "reviews a refused offline edit after reopening before %s",
  async (choice) => {
    const remote = offlineConflict();
    const { world, press } = mount(remote);
    world.port.verdict = () => ({ kind: "taken", write: null });
    const editor = await edit();
    expect(title().value).toBe(unfinished);
    expect(editor.getByText(/Studio visit/)).toBeTruthy();
    expect(editor.getByText("Changed elsewhere")).toBeTruthy();
    expect(press).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(editor.getByRole("button", { name: choice }));
    });
    expect(press).toHaveBeenNthCalledWith(1, { kind: "calendar_write_dismiss", writeId: "offline" });
    if (choice === "Keep mine") {
      expect(press).toHaveBeenCalledTimes(2);
      expect(press).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          kind: "calendar_event_update",
          base: remote.updatedAt,
          change: { title: unfinished, place: "Gallery" },
        }),
      );
    } else expect(press).toHaveBeenCalledTimes(1);
  },
);

it("does not apply an offline edit over another change during confirmation", async () => {
  const remote = offlineConflict();
  const { world, press } = mount(remote);
  world.port.verdict = () => ({ kind: "taken", write: null });
  press.mockImplementationOnce(async () => {
    world.put("calendar_event", remote.id, {
      ...remote,
      writes: [],
      title: "Another change",
      updatedAt: atHour(12),
    });
    return { key: "dismiss" };
  });
  const editor = await edit();
  await act(async () => {
    fireEvent.click(editor.getByRole("button", { name: "Keep mine" }));
  });
  expect(press).toHaveBeenCalledTimes(1);
  expect(title().value).toBe(unfinished);
  expect(form().getByText(/Another change/)).toBeTruthy();
});

it("shows both sets of notes when only the notes conflict offline", async () => {
  const remote = offlineConflict();
  const mark = remote.writes[0]!;
  if (mark.act?.kind !== "calendar_event_update") throw new Error("Missing edit");
  const { press } = mount({
    ...remote,
    notes: "Use the side entrance",
    writes: [{ ...mark, act: { ...mark.act, change: { notes: "Meet by the stairs" } } }],
  });
  const editor = await edit();
  expect(editor.getByText(/Use the side entrance/)).toBeTruthy();
  expect(editor.getByText(/Meet by the stairs/, { selector: "dd" })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it.each(["Cancel", "Escape"])("leaves both offline copies for later with %s", async (exit) => {
  const { press } = mount(offlineConflict());
  const editor = await edit();
  await act(async () => {
    if (exit === "Escape") fireEvent.keyDown(title(), { key: exit });
    else fireEvent.click(editor.getByRole("button", { name: exit }));
  });
  expect(press).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
  const reopened = await edit();
  expect(title().value).toBe(unfinished);
  expect(reopened.getByText(/Studio visit/)).toBeTruthy();
  expect(reopened.getByRole("button", { name: "Keep mine" })).toBeTruthy();
});

it.each(["Keep mine", "Keep theirs"])(
  "checks the displayed revision before %s dismisses an offline edit",
  async (choice) => {
    const remote = offlineConflict();
    const { world, press } = mount(remote);
    const editor = await edit();
    const events = world.port.events;
    // The mirror advanced before the next render reached the screen.
    world.port.events = () =>
      events().map((item) =>
        item.record.id === remote.id
          ? { ...item, record: { ...remote, title: "Another change", updatedAt: atHour(12) } }
          : item,
      );
    await act(async () => {
      fireEvent.click(editor.getByRole("button", { name: choice }));
    });
    expect(press).not.toHaveBeenCalled();
    expect(title().value).toBe(unfinished);
  },
);

const secondDay = String(Date.UTC(2026, 10, 17));
function recurringReview(kind: "record" | "occurrence" | "following", exception = false, day = secondDay) {
  const conflict = offlineConflict();
  const mark = conflict.writes[0]!;
  if (mark.act?.kind !== "calendar_event_update") throw new Error("Missing edit");
  const master: CalendarEventRecord = {
    ...conflict,
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261117" },
    startsAt: atHour(0),
    endsAt: null,
    personalSeries: true,
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
    writes: [],
  };
  const changed: CalendarEventRecord = {
    ...master,
    id: "changed",
    title: "Separate visit",
    recurrenceId: secondDay,
    occurrenceAt: new Date(Number(secondDay)).toISOString(),
    start: { kind: "date", value: "20261117" },
    end: { kind: "date", value: "20261118" },
    startsAt: new Date(Number(secondDay)).toISOString(),
    endsAt: new Date(Date.UTC(2026, 10, 18)).toISOString(),
    updatedAt: atHour(13),
    repeat: null,
  };
  const target = exception ? changed : master;
  const scope =
    kind === "record"
      ? { kind }
      : kind === "following"
        ? { kind, at: secondDay, newEventId: "continuation" }
        : { kind, at: secondDay };
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", master.id, master);
  world.put("calendar_event", target.id, {
    ...target,
    writes: [{ ...mark, act: { ...mark.act, eventId: target.id, scope } }],
  });
  const press = vi.fn(async (_act: Parameters<typeof world.port.press>[0]) => ({ key: "edit" }));
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  mountFrame(route + "%40" + day, world, NONE);
  return { press, target, world };
}

it.each([
  ["record", false, "All events"],
  ["occurrence", false, "Only this event"],
  ["following", false, "This and following"],
  ["occurrence", true, "Only this event"],
] as const)(
  "reviews the scope again for a refused %s edit (exception %s)",
  async (kind, exception, label) => {
    const { press, target } = recurringReview(kind, exception);
    const editor = await edit();
    expect(title().value).toBe(unfinished);
    expect(editor.getByText(new RegExp(target.title))).toBeTruthy();
    fireEvent.click(editor.getByRole("button", { name: "Keep mine" }));
    expect(press).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(label) }));
    await vi.waitFor(() => expect(press).toHaveBeenCalledTimes(2));
    expect(press).toHaveBeenNthCalledWith(1, { kind: "calendar_write_dismiss", writeId: "offline" });
    expect(press).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        eventId: target.id,
        base: target.updatedAt,
        scope: expect.objectContaining(kind === "record" ? { kind } : { kind, at: secondDay }),
        change: { title: unfinished, place: "Gallery" },
      }),
    );
  },
);

it("never offers a refused occurrence on a different day", async () => {
  const { press, target } = recurringReview("occurrence", false, String(Date.UTC(2026, 10, 16)));
  const editor = await edit();
  expect(title().value).toBe(target.title);
  expect(editor.queryByRole("button", { name: "Keep mine" })).toBeNull();
  expect(press).not.toHaveBeenCalled();
});

it("does not announce a discarded draft when leaving an untouched offline review", async () => {
  mount(offlineConflict());
  const editor = await edit();
  fireEvent.click(editor.getByRole("button", { name: "Cancel" }));
  await screen.findByRole("dialog", { name: /Studio visit/ });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it.each(["Cancel", "Escape", "Close"])("offers Undo on %s after a change during dismissal", async (exit) => {
  const remote = offlineConflict();
  const { world, press } = mount(remote);
  world.port.verdict = () => ({ kind: "taken", write: null });
  press.mockImplementationOnce(async () => {
    world.put("calendar_event", remote.id, {
      ...remote,
      writes: [],
      title: "Another change",
      updatedAt: atHour(12),
    });
    return { key: "dismiss" };
  });
  const editor = await edit();
  await act(async () => {
    fireEvent.click(editor.getByRole("button", { name: "Keep mine" }));
  });
  expect(press).toHaveBeenCalledTimes(1);
  expect(title().value).toBe(unfinished);
  expect(form().getByText(/Another change/)).toBeTruthy();
  await act(async () => {
    if (exit === "Escape") fireEvent.keyDown(title(), { key: exit });
    else fireEvent.click(form().getByRole("button", { name: exit }));
  });
  expect(screen.queryByRole("dialog", { name: "Edit event" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(title().value).toBe(unfinished);
});

it("keeps the queued edit when the series stops repeating before dismissal", async () => {
  const { world, press } = recurringReview("record");
  await edit();
  // The revision alone cannot tell whether the edit still targets a series.
  const events = world.port.events;
  world.port.events = () => events().map((item) => ({ ...item, record: { ...item.record, repeat: null } }));
  await act(async () => {
    fireEvent.click(form().getByRole("button", { name: "Keep mine" }));
  });
  expect(press).not.toHaveBeenCalled();
  expect(title().value).toBe(unfinished);
});

it("avoids a premature discard notice when Cancel meets an unseen revision", async () => {
  const { world, press } = mount(fixture);
  world.port.verdict = () => ({ kind: "refused", word: "version_stale", details: null });
  await edit();
  type();
  await act(async () => {
    save();
  });
  const events = world.port.events;
  world.port.events = () =>
    events().map((item) =>
      item.record.id === fixture.id ? { ...item, record: { ...fixture, updatedAt: atHour(12) } } : item,
    );
  await act(async () => {
    fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  });
  expect(press).toHaveBeenCalledTimes(1);
  expect(title().value).toBe(unfinished);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});
