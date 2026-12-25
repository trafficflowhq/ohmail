/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import type { CalendarAct } from "@ohmail/wire";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import { clearNewEventDraft } from "../../src/calendar/new-event-draft.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  mountFrame,
  NONE,
  UPDATED,
  ZURICH,
} from "../calsetup/world.js";
import { gardenGuests } from "./guest-fixture.js";
import { fakeWindow } from "../support/fake-window.js";

const stamp = (day: string, time: string) => `202611${day}T${time}00`;
function meeting(over: Partial<CalendarEventRecord> = {}): CalendarEventRecord {
  return {
    id: "firing",
    calendarId: "cal-1",
    uid: "firing",
    recurrenceId: "",
    thisAndFuture: false,
    sequence: 0,
    status: "confirmed",
    title: "Kiln check",
    notes: null,
    place: "Workshop",
    callLink: null,
    start: { kind: "zoned", value: stamp("16", "0900"), zone: ZURICH },
    end: { kind: "zoned", value: stamp("16", "1000"), zone: ZURICH },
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
    ...(over.repeat && {
      deleteScopes: ["record", "occurrence", "following"] as const,
      deleteMembers: [{ at: null, range: false, organizer: null, guests: [] }],
    }),
    ...over,
  };
}
function eventWorld(record: CalendarEventRecord) {
  const world = mirror();
  world.put("calendar_connection", "conn-1", connectionRecord());
  world.put("calendar", "cal-1", calendarRecord());
  world.put("calendar_event", record.id, record);
  return world;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 10, 16, 8));
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  clearNewEventDraft("acct-1");
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(
  over: Partial<CalendarEventRecord> = {},
  provider: "google" | "microsoft" | "caldav" = "caldav",
  provisional = false,
) {
  const record = meeting(over);
  const world = eventWorld(record);
  world.put("calendar_connection", "conn-1", connectionRecord({ provider, repeatShapes: ["weekly/never"] }));
  let id = 0;
  world.port.newId = () => "copy-" + ++id;
  const press = vi.fn(async (action: CalendarAct) => {
    if (action.kind === "calendar_event_create") {
      world.put(
        "calendar_event",
        action.eventId,
        meeting({
          ...action.event,
          id: action.eventId,
          uid: provisional ? "pending:copy" : action.eventId,
          writes: provisional
            ? [
                {
                  id: "copy",
                  key: "accepted",
                  state: "pending",
                  reason: null,
                  act: action,
                  part: null,
                  at: UPDATED,
                },
              ]
            : [],
          calendarId: action.calendarId,
          invitees: [],
          repeat: action.event.repeat ? { rules: [action.event.repeat], added: [], excluded: [] } : null,
          alarms: action.event.alarms.map((minutesBefore) => ({ minutesBefore, method: "notice" })),
        }),
      );
    }
    return { key: "accepted" };
  });
  world.port.press = press;
  world.port.verdict = () => ({ kind: "taken", write: null });
  return { world, press, record };
}

const week = "#/cal/week/2026-11-16";
const card = week + "/e/firing";
const chord = (key: string, mac = false, target: Element = document.activeElement!) =>
  fireEvent.keyDown(target, { key, ctrlKey: !mac, metaKey: mac });
const hover = (day: string, minute: number) => {
  const slot = document.querySelector<HTMLElement>(`[data-cal-drop-day="${day}"][data-cal-drop-kind=time]`)!;
  vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 90, 1440));
  fireEvent(slot, new MouseEvent("pointermove", { bubbles: true, clientY: minute }));
};

it.each(["MacIntel", "Linux", "Win"] as const)(
  "copies across views repeatedly with the platform shortcut on %s",
  async (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const mac = platform === "MacIntel";
    const { world, press, record } = setup({
      notes: "Bring samples",
      alarms: [{ method: "notice", minutesBefore: 25 }],
    });
    const { address } = mountFrame(card, world, NONE);
    const dialog = screen.getByRole("dialog", { name: record.title });
    expect(chord("c", !mac, dialog)).toBe(true);
    expect(chord("c", mac, dialog)).toBe(false);
    act(() => address.visit("#/cal/day/2026-11-17"));
    hover("2026-11-17", 615);
    await act(async () => {
      chord("v", mac);
      chord("v", mac);
    });
    expect(press).toHaveBeenCalledTimes(2);
    const ids = new Set(
      press.mock.calls.map(([action]) => {
        expect(action).toMatchObject({
          kind: "calendar_event_create",
          calendarId: record.calendarId,
          event: {
            title: record.title,
            notes: record.notes,
            place: record.place,
            alarms: [25],
            invitees: [],
            start: { value: stamp("17", "1015") },
            end: { value: stamp("17", "1115") },
          },
        });
        return "eventId" in action && action.eventId;
      }),
    );
    expect(ids.size).toBe(2);
    expect(ids.has(record.id)).toBe(false);
  },
);

it.each(["google", "microsoft", "caldav"] as const)(
  "duplicates into the next slot and undoes only that %s create",
  async (provider) => {
    const { world, press, record } = setup({}, provider);
    mountFrame(card, world, NONE);
    const dialog = screen.getByRole("dialog", { name: record.title });
    await act(async () => {
      chord("d", false, dialog);
    });
    expect(press).toHaveBeenCalledTimes(1);
    const action = press.mock.calls[0]![0];
    if (action.kind !== "calendar_event_create") throw new Error("Expected a new event");
    expect(action.eventId).not.toBe(record.id);
    expect(action.event).not.toHaveProperty("uid");
    expect(action.event).toMatchObject({
      start: { value: stamp("16", "1000") },
      end: { value: stamp("16", "1100") },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(press).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "calendar_event_delete",
        eventId: action.eventId,
        scope: { kind: "record" },
      }),
    );
  },
);

it("cuts only on paste and moves once", async () => {
  const { world, press, record } = setup();
  const { address } = mountFrame(card, world, NONE);
  chord("x", false, screen.getByRole("dialog", { name: record.title }));
  expect(press).not.toHaveBeenCalled();
  act(() => address.visit(week));
  hover("2026-11-17", 600);
  await act(async () => {
    chord("v");
    chord("v");
  });
  expect(press.mock.calls).toEqual([
    [
      expect.objectContaining({
        kind: "calendar_event_update",
        eventId: record.id,
        change: {
          start: { ...record.start, value: stamp("17", "1000") },
          end: { ...record.end, value: stamp("17", "1100") },
        },
      }),
    ],
  ]);
});

it("pastes all-day spans into the selected month day on the writable calendar", async () => {
  const { world, press, record } = setup({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261118" },
  });
  world.put("calendar", record.calendarId, calendarRecord({ access: "reader" }));
  world.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal" }));
  const { address } = mountFrame(card, world, NONE);
  chord("c", false, screen.getByRole("dialog", { name: record.title }));
  act(() => address.visit("#/cal/month/2026-11-22"));
  await act(async () => {
    chord("v");
  });
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      calendarId: "personal",
      event: expect.objectContaining({
        start: { kind: "date", value: "20261122" },
        end: { kind: "date", value: "20261124" },
      }),
    }),
  );
  expect(screen.getByRole("button", { name: "Undo" }).closest('[role="status"]')?.textContent).toContain(
    "The copy is in Personal",
  );
});

it("keeps guests in a draft until explicitly invited", async () => {
  const { world, press, record } = setup({ invitees: gardenGuests.slice(0, 1) });
  mountFrame(card, world, NONE);
  chord("d", false, screen.getByRole("dialog", { name: record.title }));
  const draft = within(screen.getByRole("dialog", { name: "New event" }));
  expect(draft.getByDisplayValue("10:00")).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(draft.getByRole("button", { name: /Add and invite/i }));
  });
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({
        invitees: [expect.objectContaining({ name: gardenGuests[0]!.name })],
      }),
    }),
  );
});

it.each([
  ["en", "Duplicate", "Copy series"],
  ["de", "Duplizieren", "Serie kopieren"],
] as const)(
  "offers duplicate and copies the rule only with the series in %s",
  async (locale, duplicate, series) => {
    const rule = "FREQ=WEEKLY";
    const { world, press } = setup({
      repeat: { rules: [rule], added: [], excluded: [] },
      personalSeries: true,
    });
    const { address } = mountFrame(week, world, NONE, {
      locale,
      words: locale === "de" ? calendarDe : undefined,
    });
    const chip = screen.getByRole("button", { name: /^Kiln check/ });
    fireEvent.contextMenu(chip);
    expect(screen.getByRole("menuitem", { name: duplicate })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: series }));
    act(() => address.visit("#/cal/day/2026-11-17"));
    await act(async () => {
      chord("v");
    });
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({ repeatSelected: true, event: expect.objectContaining({ repeat: rule }) }),
    );
    act(() => address.visit(week));
    fireEvent.click(screen.getAllByRole("button", { name: /Kiln check/ })[0]!);
    chord("c", false, screen.getByRole("dialog", { name: "Kiln check" }));
    act(() => address.visit("#/cal/day/2026-11-18"));
    await act(async () => {
      chord("v");
    });
    expect(press).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: expect.objectContaining({ repeat: null }) }),
    );
  },
);

it("leaves selected text alone and handles native desktop clipboard commands on an event", async () => {
  const { world, press, record } = setup();
  const { address } = mountFrame(card, world, NONE);
  const dialog = screen.getByRole("dialog", { name: record.title });
  const selection = window.getSelection()!;
  selection.selectAllChildren(dialog);
  try {
    expect(chord("c", false, dialog)).toBe(true);
    expect(fireEvent.copy(dialog)).toBe(true);
  } finally {
    selection.removeAllRanges();
  }
  expect(fireEvent.copy(dialog)).toBe(false);
  act(() => address.visit("#/cal/day/2026-11-17"));
  await act(async () => {
    fireEvent.paste(document.body);
  });
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "calendar_event_create",
      event: expect.objectContaining({ start: { kind: "zoned", zone: ZURICH, value: stamp("17", "0900") } }),
    }),
  );
});

it("keeps an all-day duplicate on the same date and guards Undo against a later edit", async () => {
  const { world, press, record } = setup({
    start: { kind: "date", value: "20261116" },
    end: { kind: "date", value: "20261118" },
  });
  mountFrame(card, world, NONE);
  const dialog = screen.getByRole("dialog", { name: record.title });
  await act(async () => {
    chord("d", false, dialog);
  });
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({ event: expect.objectContaining({ start: record.start, end: record.end }) }),
  );
  const action = press.mock.calls[0]![0];
  if (action.kind !== "calendar_event_create") throw new Error("Expected a new event");
  act(() =>
    world.put("calendar_event", action.eventId, {
      ...record,
      id: action.eventId,
      uid: action.eventId,
      title: "Changed elsewhere",
    }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });
  expect(press).toHaveBeenCalledTimes(1);
});

it("can undo a duplicate saved from the event menu", async () => {
  const { world, press } = setup();
  mountFrame(week, world, NONE);
  fireEvent.contextMenu(screen.getByRole("button", { name: /^Kiln check/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
  });
  const action = press.mock.calls[0]![0];
  if (action.kind !== "calendar_event_create") throw new Error("Expected a new event");
  expect
    .soft(screen.getByRole("button", { name: "Undo" }).closest('[role="status"]')?.textContent)
    .toContain("The copy was saved");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  });
  expect(press).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "calendar_event_delete", eventId: action.eventId }),
  );
});

it.each([
  ["en", "More", "Duplicate"],
  ["de", "Mehr", "Duplizieren"],
] as const)("opens an unsent copy from the phone event menu in %s", async (locale, more, duplicate) => {
  const { world, press, record } = setup({ invitees: gardenGuests.slice(0, 1) });
  mountFrame(card, world, NONE, {
    window: fakeWindow("phone"),
    locale,
    words: locale === "de" ? calendarDe : undefined,
  });
  const dialog = within(screen.getByRole("dialog", { name: record.title }));
  fireEvent.click(dialog.getByRole("button", { name: more }));
  fireEvent.click(screen.getByRole("menuitem", { name: duplicate }));
  expect(screen.getByDisplayValue(record.title)).toBeTruthy();
  expect(screen.getByText(gardenGuests[0]!.name!)).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("uses the focused chip and the hour picked with the arrow keys", async () => {
  const { world, press } = setup();
  mountFrame(week, world, NONE);
  const chip = screen.getByRole("button", { name: /^Kiln check/ });
  chord("c", false, chip);
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  await act(async () => {
    chord("v");
  });
  expect(press).toHaveBeenCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({ start: { kind: "zoned", zone: ZURICH, value: stamp("16", "1000") } }),
    }),
  );
});

it.each([
  ["en", "Copy event", "Cut event", "Paste event"],
  ["de", "Termin kopieren", "Termin ausschneiden", "Termin einfügen"],
] as const)(
  "shows clipboard shortcuts in the event and slot menus in %s",
  async (locale, copy, cut, paste) => {
    const { world, press } = setup();
    mountFrame(week, world, NONE, { locale, words: locale === "de" ? calendarDe : undefined });
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Kiln check/ }));
    expect(screen.getByRole("menuitem", { name: cut }).getAttribute("aria-keyshortcuts")).toBe("Control+X");
    const item = screen.getByRole("menuitem", { name: copy });
    expect(item.getAttribute("aria-keyshortcuts")).toBe("Control+C");
    fireEvent.click(item);
    const slot = document.querySelector<HTMLElement>(
      '[data-cal-drop-day="2026-11-17"][data-cal-drop-kind=time]',
    )!;
    vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 90, 1440));
    fireEvent.contextMenu(slot, { clientY: 640 });
    const pasteItem = screen.getByRole("menuitem", { name: paste });
    expect(pasteItem.getAttribute("aria-keyshortcuts")).toBe("Control+V");
    await act(async () => {
      fireEvent.click(pasteItem);
    });
    expect(press).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "calendar_event_create",
        event: expect.objectContaining({
          start: { kind: "zoned", zone: ZURICH, value: stamp("17", "1030") },
        }),
      }),
    );
  },
);

async function createForUndo(
  series: boolean,
  provider: "caldav" | "google" | "microsoft" = "caldav",
  shared = false,
  provisional = false,
) {
  const { world, press, record } = setup(
    series ? { repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] }, personalSeries: true } : {},
    provider,
    provisional,
  );
  if (shared) world.put("calendar", record.calendarId, calendarRecord({ access: "writer" }));
  const { address } = mountFrame(series ? week : card, world, NONE);
  if (series) {
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Kiln check/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy series" }));
    act(() => address.visit("#/cal/day/2026-11-17"));
  }
  await act(async () => {
    if (series) chord("v");
    else chord("d", false, screen.getByRole("dialog", { name: record.title }));
  });
  const copy = world.port.events().find(({ record: r }) => r.id !== record.id)!.record;
  const put = (r: CalendarEventRecord) => act(() => world.put("calendar_event", r.id, r));
  const undo = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
  };
  return { press, copy, put, undo };
}

it.each(["detached", "added", "excluded", "second rule", "outside window"])(
  "protects a copied series after a change (%s)",
  async (change) => {
    const { press, copy, put, undo } = await createForUndo(true);
    const start = { ...copy.start, value: stamp("24", "1100") };
    const repeat = copy.repeat!;
    if (change === "detached")
      put({
        ...copy,
        id: "detached",
        recurrenceId: stamp("24", "0900"),
        repeat: null,
        start,
        end: { ...start, value: stamp("24", "1200") },
      });
    else if (change === "outside window")
      put({
        ...copy,
        deleteMembers: [
          ...copy.deleteMembers!,
          { at: Date.now(), range: false, organizer: null, guests: [] },
        ],
      });
    else
      put({
        ...copy,
        repeat:
          change === "second rule"
            ? { ...repeat, rules: [...repeat.rules, "FREQ=MONTHLY"] }
            : { ...repeat, [change]: [start] },
      });
    await undo();
    expect(press).toHaveBeenCalledTimes(1);
  },
);

it.each(["caldav", "google", "microsoft"] as const)(
  "uses the draft base for a provisional %s copy",
  async (provider) => {
    const { press, copy, undo } = await createForUndo(false, provider, false, true);
    await undo();
    expect(press).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "calendar_event_delete",
        eventId: copy.id,
        base: new Date(0).toISOString(),
      }),
    );
  },
);

it.each(["series", "shared cloud", "edited series"])("rechecks a pending %s on settlement", async (kind) => {
  const { press, copy, put, undo } = await createForUndo(
    kind !== "shared cloud",
    kind === "shared cloud" ? "google" : "caldav",
    kind === "shared cloud",
    true,
  );
  await undo();
  expect(press).toHaveBeenCalledTimes(1);
  put({ ...copy, uid: copy.id, writes: [], ...(kind === "edited series" && { title: "Edited" }) });
  if (kind === "edited series") expect(press).toHaveBeenCalledTimes(1);
  else
    expect(press).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "calendar_event_delete", eventId: copy.id, base: copy.updatedAt }),
    );
});

it("pastes the title and times from one revision", async () => {
  const { world, press, record } = setup();
  const { address } = mountFrame(card, world, NONE);
  chord("c", false, screen.getByRole("dialog", { name: record.title }));
  act(() =>
    world.put("calendar_event", record.id, {
      ...record,
      title: "Changed",
      end: { ...record.end!, value: stamp("16", "1200") },
    }),
  );
  act(() => address.visit("#/cal/day/2026-11-17"));
  await act(async () => {
    chord("v");
  });
  expect(press.mock.calls[0]?.[0]).toMatchObject({
    event: { title: record.title, end: { value: stamp("17", "1000") } },
  });
});

it.each([
  ["en", "The event is on the clipboard", "The copy was saved", "The copy is in Home"],
  ["de", "Der Termin ist in der Zwischenablage", "Die Kopie wurde gespeichert", "Die Kopie ist in „Home“"],
] as const)(
  "distinguishes clipboard, saved and redirected copies in %s",
  async (locale, clipboard, saved, redirected) => {
    const { world, record } = setup();
    const { address } = mountFrame(card, world, NONE, {
      locale,
      words: locale === "de" ? calendarDe : undefined,
    });
    const said = () =>
      Array.from(document.querySelectorAll('[role="status"]'), (node) => node.textContent).join(" ");
    chord("c", false, screen.getByRole("dialog", { name: record.title }));
    expect.soft(said()).toContain(clipboard);
    act(() => address.visit("#/cal/day/2026-11-17"));
    await act(async () => {
      chord("v");
    });
    expect.soft(said()).toContain(saved);
    act(() => {
      world.put("calendar", record.calendarId, calendarRecord({ access: "reader" }));
      world.put("calendar", "home", calendarRecord({ id: "home", name: "Home" }));
    });
    await act(async () => {
      chord("v");
    });
    expect(said()).toContain(redirected);
  },
);
