import type { CalendarEventRecord } from "@ohmail/wire";
import { calCalendars, calConnections, calEvents } from "@trafficflow/db";
import { dbFor } from "@trafficflow/services";
import { CALENDAR_BUILDERS } from "@trafficflow/services/calendar";
import { JSDOM } from "jsdom";
import type { mirror } from "../packages/app/test/calsetup/world.js";
import { eq, type World } from "../packages/organizer/test/_calendar-world.js";
import invitations from "../packages/app/messages/invitations.en.json" with { type: "json" };
import calmail from "../packages/app/messages/calmail.en.json" with { type: "json" };

let dom: JSDOM | undefined;
const globals = new Map<string, PropertyDescriptor | undefined>();

// Keep the worker and Postgres on the Node resolver. Only the shared frame needs a DOM.
async function calendarDom() {
  if (!dom) {
    dom = new JSDOM("", { url: "https://calendar.example.invalid", pretendToBeVisual: true });
    for (const name of [
      "window", "document", "navigator", "localStorage", "HTMLElement", "HTMLInputElement", "Element",
      "Node", "Range", "MutationObserver", "DOMRect", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame",
      "addEventListener", "removeEventListener", "dispatchEvent",
      // A signal is taken only by the window whose own it is.
      "AbortController", "AbortSignal",
    ] as const) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      const value = dom.window[name];
      Object.defineProperty(globalThis, name, {
        configurable: true, writable: true,
        value: name === "window" ? dom.window : ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "addEventListener", "removeEventListener", "dispatchEvent"].includes(name)
          ? (value as (...args: unknown[]) => unknown).bind(dom.window) : value,
      });
    }
  }
  return import("@testing-library/react/pure");
}

export async function closePublishedCalendar() {
  if (!dom) return;
  (await calendarDom()).cleanup();
  dom.window.close();
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
  dom = undefined;
}

export async function warmPublishedCalendar() {
  await calendarDom();
  try {
    await import("../packages/app/test/calsetup/world.js");
  } finally {
    await closePublishedCalendar();
  }
}

export async function loadPublishedCalendar(w: World, accountId: string) {
  const db = dbFor(w.db, accountId);
  const [connections, calendars, events] = await Promise.all([
    w.db.select({ id: calConnections.id }).from(calConnections).where(eq(calConnections.accountId, accountId)),
    w.db.select({ id: calCalendars.id }).from(calCalendars).where(eq(calCalendars.accountId, accountId)),
    w.db.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.accountId, accountId)),
  ]);
  const objects = await Promise.all([
    CALENDAR_BUILDERS.calendar_connection(db, accountId, connections.map(({ id }) => id)),
    CALENDAR_BUILDERS.calendar(db, accountId, calendars.map(({ id }) => id)),
    CALENDAR_BUILDERS.calendar_event(db, accountId, events.map(({ id }) => id)),
  ]);
  return { connections: [...objects[0].values()], calendars: [...objects[1].values()], events: [...objects[2].values()] };
}

export async function mountPublishedCalendar(published: Awaited<ReturnType<typeof loadPublishedCalendar>>, options: {
  readonly day?: string;
  readonly timeZone?: string;
  readonly opened?: string;
  readonly own?: readonly string[];
  readonly events?: ReturnType<typeof mirror>["port"]["events"];
  readonly press?: ReturnType<typeof mirror>["port"]["press"];
} = {}) {
  const ui = await calendarDom();
  const { mirror, mountFrame, NONE } = await import("../packages/app/test/calsetup/world.js");
  const world = mirror();
  for (const record of published.connections) world.put("calendar_connection", record.id, record);
  for (const record of published.calendars) world.put("calendar", record.id, record);
  for (const record of published.events) world.put("calendar_event", record.id, record);
  if (options.events) world.port.events = options.events;
  if (options.press) world.port.press = options.press;
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  const route = `#/cal/week/${options.day ?? "2026-11-16"}${options.opened ? `/e/${options.opened}` : ""}`;
  const view = mountFrame(route, world, NONE, {
    timeZone: options.timeZone,
    calendarOnly: options.own !== undefined,
    words: { ...calmail, ...invitations },
    mailboxes: async () => (options.own ?? []).map((address) => ({ id: address, address, addressIsOwn: true, status: "connected" })),
  });
  return { ...view, world, screen: ui.within(dom!.window.document.body), within: ui.within, act: ui.act, fireEvent: ui.fireEvent, waitFor: ui.waitFor, receive: (record: CalendarEventRecord) => world.put("calendar_event", record.id, record) };
}
