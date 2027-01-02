/** THE ENTRY LINE'S GUEST LOOKUP HOLDS ONE BOOK: no build before the guest word stands, one build
    after, and a rebuild only when the mirror moves or the guests left out change. */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import { calendarRecord, connectionRecord, mirror, mountFrame, NONE, UPDATED } from "../calsetup/world.js";
import { letter } from "../reader/support/mail.js";

const world = vi.hoisted(() => ({
  builds: 0,
  leftOut: [] as string[][],
}));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/client-engine")>();
  return {
    ...real,
    addressBook(
      reader: Parameters<typeof real.addressBook>[0],
      opts: Parameters<typeof real.addressBook>[1],
    ) {
      world.builds += 1;
      world.leftOut.push([...(opts?.exclude ?? [])]);
      return real.addressBook(reader, opts);
    },
  };
});

const prefs: CalendarSettingsWire = {
  enabledAt: UPDATED,
  secondZone: null,
  weekNumbers: false,
  dayFromMinute: null,
  dayToMinute: null,
  newEventsCalendarId: "personal",
};

function worldOf() {
  const w = mirror(prefs);
  w.put("calendar_connection", "conn-1", connectionRecord());
  w.put("calendar", "personal", calendarRecord({ id: "personal", name: "Personal", autoSchedule: true }));
  Object.assign(w.engine.store, {
    get: (kind: string, id: string) =>
      w.engine.store.entries<{ id: string }>(kind).find(({ entity }) => entity.id === id)?.entity,
  });
  return w;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T08:00:00Z"));
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  world.builds = 0;
  world.leftOut = [];
});
afterEach(() => {
  cleanup();
  window.localStorage.removeItem("ohmail.ui.calendar.newEventDraft.acct-1");
  vi.useRealTimers();
});

function openLine() {
  const form = within(screen.getByRole("dialog", { name: "New event" }));
  return { form, line: form.getByRole("textbox", { name: "New event" }) };
}

function typeKeyByKey(box: Element, text: string) {
  for (let i = 1; i <= text.length; i++) {
    fireEvent.change(box, { target: { value: text.slice(0, i) } });
  }
}

it("builds the book once when the guest word stands, not with every key", async () => {
  const w = worldOf();
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const { form, line: box } = openLine();
  await form.findByText("Personal");
  const start = world.builds;
  typeKeyByKey(box, "Dinner with ");
  expect(world.builds).toBe(start);
  typeKeyByKey(box, "Dinner with Lena tomorrow");
  expect(world.builds).toBe(start + 1);

  vi.setSystemTime(new Date("2026-11-16T09:00:00Z"));
  fireEvent.change(box, { target: { value: "Dinner with Lena tomorrow " } });
  expect(world.builds).toBe(start + 2);
  await act(async () => {});
});

it("rebuilds the book without a guest already invited", async () => {
  const w = worldOf();
  const lena = ["lena", "example.test"].join("@");
  const omar = ["omar", "example.test"].join("@");
  w.put(
    "message",
    "from-lena",
    letter("from-lena", { from: { name: "Lena", address: lena }, authVerdict: "pass" }),
  );
  w.put(
    "message",
    "from-omar",
    letter("from-omar", { from: { name: "Omar", address: omar }, authVerdict: "pass" }),
  );
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const { form, line: box } = openLine();
  await form.findByText("Personal");
  typeKeyByKey(box, "Dinner with Lena");
  const offer = form.getByRole("button", { name: "Lena", exact: true });
  fireEvent.click(offer);
  expect(world.builds).toBeGreaterThan(0);
  expect(world.leftOut.at(-1)).toContain(lena);
  typeKeyByKey(box, "Dinner with Omar");
  expect(form.getByRole("button", { name: "Omar", exact: true })).toBeTruthy();
  typeKeyByKey(box, "Dinner with Lena");
  expect(form.queryByRole("button", { name: "Lena", exact: true })).toBeNull();
  await act(async () => {});
});

it("finds a person whose letter arrives while the line stands", async () => {
  const w = worldOf();
  const noor = ["noor", "example.test"].join("@");
  mountFrame("#/cal/week/2026-11-16?panel=new", w, NONE);
  const { form, line: box } = openLine();
  await form.findByText("Personal");
  typeKeyByKey(box, "Dinner with No");
  const before = world.builds;
  act(() => {
    w.put(
      "message",
      "from-new",
      letter("from-new", { from: { name: "Noor", address: noor }, authVerdict: "pass" }),
    );
  });
  typeKeyByKey(box, "Dinner with Noor");
  expect(form.getByRole("button", { name: "Noor", exact: true })).toBeTruthy();
  expect(world.builds).toBeGreaterThan(before);
  await act(async () => {});
});
