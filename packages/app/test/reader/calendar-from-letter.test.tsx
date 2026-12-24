/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CalendarAct } from "@ohmail/app-logic/calendar";
import type { ReaderReply } from "../../src/reader/ports.js";
import { calendar } from "../../src/calendar/entry.js";
import { startDraft } from "../../src/calendar/event-draft.js";
import { newEventDraftKey } from "../../src/calendar/new-event-draft.js";
import { keySheetOver } from "../../src/keys/sheet/index.js";
import {
  calendarRecord,
  connectionRecord,
  mirror,
  UPDATED,
  WORDS as CALENDAR_WORDS,
} from "../calsetup/world.js";
import calmailEn from "../../messages/calmail.en.json" with { type: "json" };
import calmailDe from "../../messages/calmail.de.json" with { type: "json" };
import { fakeMail, letter, mountReader, WORDS } from "./support/mail.js";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as Animation;
});
afterEach(cleanup);

function mailbox(
  access = calendarRecord().access,
  protectedLetter = false,
  lang: "en" | "de" = "en",
  reply?: ReaderReply,
  size?: "phone",
  extraLetters: ReturnType<typeof letter>[] = [],
) {
  const world = mirror({
    enabledAt: UPDATED,
    secondZone: null,
    weekNumbers: false,
    dayFromMinute: null,
    dayToMinute: null,
    newEventsCalendarId: "cal-1",
  });
  const record = calendarRecord({ access });
  const connection = connectionRecord();
  world.put("calendar_connection", connection.id, connection);
  world.put("calendar", record.id, record);
  const press = vi.fn(async (_act: CalendarAct) => ({ key: "create" }));
  world.port.press = press;
  const message = letter("m1", {
    unread: false,
    subject: "Visit on Thursday",
    cc: [{ name: "June Potter", address: "june@example.invalid" }],
  });
  if (protectedLetter) message.sensitivity.sensitive = true;
  const letters = [message, ...extraLetters];
  const mail = fakeMail(letters);
  const mounted = mountReader({
    letters,
    open: message.id,
    lang,
    size,
    parts: reply ? { reply } : undefined,
    words: { ...CALENDAR_WORDS[lang], ...WORDS[lang], ...(lang === "de" ? calmailDe : calmailEn) },
    host: {
      engine: {
        ...mail.engine,
        store: {
          ...world.engine.store,
          get: (kind: string, id: string) =>
            kind === "calendar" && id === record.id
              ? record
              : kind === "calendar_connection" && id === connection.id
                ? connection
                : undefined,
        },
      } as typeof mail.engine,
      products: "both",
      calendar,
      overs: { keys: keySheetOver },
      wires: { calendar: world.port },
    },
  });
  return { ...mounted, message, press };
}

it("recovers each main reader letter's own draft without touching the Calendar draft", async () => {
  const scope = "acct-1";
  const ordinary = newEventDraftKey(scope);
  const legacy = (id: string) => `${ordinary}:letter:${id}`;
  const saved = (title: string) =>
    JSON.stringify({ draft: { ...startDraft("2026-11-16", 9 * 60), title }, calendar: "cal-1" });
  localStorage.setItem(ordinary, saved("Calendar plans"));
  localStorage.setItem(legacy("m1"), saved("First letter plans"));
  localStorage.setItem(legacy("m2"), saved("Second letter plans"));
  try {
    const { address } = mailbox(undefined, false, "en", undefined, undefined, [
      letter("m2", { unread: false, subject: "A second visit" }),
    ]);
    const draft = async () => within(await screen.findByRole("dialog", { name: "New event" }));
    const title = (form: Awaited<ReturnType<typeof draft>>) =>
      (form.getByRole("textbox", { name: "New event" }) as HTMLInputElement).value;

    fireEvent.keyDown(document.body, { key: "v" });
    const first = await draft();
    expect(title(first)).toBe("First letter plans");
    expect(localStorage.getItem(legacy("m1"))).toBeNull();
    expect(localStorage.getItem(newEventDraftKey(scope, "m1"))).toContain("First letter plans");
    fireEvent.click(first.getByRole("button", { name: "Cancel" }));
    expect(localStorage.getItem(newEventDraftKey(scope, "m1"))).toBeNull();
    expect(localStorage.getItem(ordinary)).toBe(saved("Calendar plans"));

    act(() => address.write("#/ohbox/m/m2", "push"));
    fireEvent.keyDown(document.body, { key: "v" });
    const second = await draft();
    expect(title(second)).toBe("Second letter plans");
    fireEvent.click(second.getByRole("button", { name: "Cancel" }));
    expect(localStorage.getItem(ordinary)).toBe(saved("Calendar plans"));
  } finally {
    for (const key of [
      ordinary,
      legacy("m1"),
      legacy("m2"),
      newEventDraftKey(scope, "m1"),
      newEventDraftKey(scope, "m2"),
    ])
      localStorage.removeItem(key);
  }
});

it("a quick second tap on the reader's More button does not open Calendar", async () => {
  const { address, press } = mailbox(undefined, false, "en", undefined, "phone");
  const more = within(screen.getByRole("toolbar", { name: "Actions" })).getByRole("button", {
    name: "More",
    exact: true,
  });
  vi.spyOn(more, "getBoundingClientRect").mockReturnValue(new DOMRect(326, 715, 48, 48));
  const tap = { detail: 1, clientX: 350, clientY: 739 };
  fireEvent.click(more, tap);
  const menu = screen.getByRole("menu", { name: "More" });
  const add = within(menu).getByRole("menuitem", { name: "Add to calendar" });
  fireEvent.click(add, tap);
  expect(address.read()).toBe("#/ohbox/m/m1");
  expect(menu.isConnected).toBe(true);

  fireEvent.click(add, { ...tap, clientX: 100 });
  expect(await screen.findByRole("dialog", { name: "New event" })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
});

it("v opens the letter's draft without writing and stays out of text fields", async () => {
  const { address, press, message } = mailbox();
  const field = document.createElement("input");
  document.body.append(field);
  fireEvent.keyDown(field, { key: "v" });
  field.remove();
  expect(address.read()).toBe("#/ohbox/m/m1");
  fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
  const shortcuts = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
  const shortcut = shortcuts.getByText("Add to calendar").closest("p")!;
  expect(shortcut.querySelector("kbd")?.textContent).toBe("v");
  fireEvent.click(shortcuts.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(document.body, { key: "v" });
  expect(address.read()).toBe("#/cal/week?panel=new&letter=m1");
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect((form.getByRole("textbox", { name: "New event" }) as HTMLInputElement).value).toBe(message.subject);
  expect(form.getByRole("button", { name: "Invite Ben Kiln" })).toBeTruthy();
  expect(form.getByRole("button", { name: "Invite June Potter" })).toBeTruthy();
  expect(press).not.toHaveBeenCalled();
  fireEvent.click(form.getByRole("button", { name: "Add" }));
  expect(press.mock.calls[0]?.[0]).toMatchObject({ event: { title: message.subject } });
  expect(press.mock.calls[0]?.[0]).toHaveProperty("event.invitees", []);
});

it("keeps Add to calendar the letter's last verb before the divider and Delete, and sends only accepted guests from the event panel", async () => {
  const { press, message } = mailbox();
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  const menu = screen.getByRole("menu", { name: "More" });
  const items = within(menu).getAllByRole("menuitem");
  const add = within(menu).getByRole("menuitem", { name: "Add to calendar" });
  const del = within(menu).getByRole("menuitem", { name: "Delete" });
  /* The letter's own verbs end with Add to calendar; the divider sets Delete apart, the key stands on it. */
  expect(items.at(-3)).toBe(add);
  expect(items.at(-2)).toBe(del);
  expect(items.at(-1)).toBe(within(menu).getByRole("menuitem", { name: "Keyboard shortcuts" }));
  expect(del.previousElementSibling?.tagName).toBe("HR");
  expect(add.querySelector("kbd")).toBeNull();
  fireEvent.click(add);
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invite June Potter" }));
  expect(press).not.toHaveBeenCalled();
  expect(form.getByText("June Potter will receive an invitation.")).toBeTruthy();
  fireEvent.keyDown(form.getByRole("textbox", { name: "New event" }), { key: "Enter" });
  expect(screen.queryByRole("dialog", { name: "Send an invitation to June Potter?" })).toBeNull();
  expect(press).toHaveBeenCalledTimes(1);
  expect(press.mock.calls[0]?.[0]).toMatchObject({
    event: { title: message.subject, invitees: [{ name: "June Potter", role: "required" }] },
  });
});

it("shows and invites accepted letter guests and manually added guests together", async () => {
  const { press } = mailbox();
  fireEvent.keyDown(document.body, { key: "v" });
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Invite Ben Kiln" }));
  fireEvent.click(form.getByRole("button", { name: "Invite June Potter" }));
  fireEvent.click(form.getByRole("button", { name: "Add invitees" }));
  const picker = within(screen.getByRole("dialog", { name: "Add invitees" }));
  fireEvent.change(picker.getByRole("textbox", { name: "Name or address" }), {
    target: { value: ["Mara <mara", "example.test>"].join("@") },
  });
  fireEvent.click(picker.getByRole("menuitem", { name: /^Mara\s/ }));
  fireEvent.click(form.getByRole("button", { name: /^Mara/ }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Optional", checked: false }));
  expect(press).not.toHaveBeenCalled();
  expect(form.getByText("Ben Kiln, June Potter and Mara will receive invitations.")).toBeTruthy();
  fireEvent.click(form.getByRole("button", { name: "Add and invite" }));
  expect(press).toHaveBeenCalledTimes(1);
  expect(press.mock.calls[0]?.[0]).toMatchObject({
    event: {
      invitees: [
        { name: "Ben Kiln", role: "required" },
        { name: "June Potter", role: "required" },
        { name: "Mara", role: "optional" },
      ],
    },
  });
});

it("uses the German label in the letter menu", () => {
  mailbox(undefined, false, "de");
  fireEvent.click(screen.getByRole("button", { name: "Mehr" }));
  expect(screen.getByRole("menuitem", { name: "Zum Kalender hinzufügen" })).toBeTruthy();
});

it.each([
  ["reader", false],
  ["owner", true],
] as const)(
  "offers neither entry point for a read-only calendar or protected letter (%s, %s)",
  (access, protectedLetter) => {
    const { address, press } = mailbox(access, protectedLetter);
    fireEvent.keyDown(document.body, { key: "v" });
    expect(address.read()).toBe("#/ohbox/m/m1");
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("menuitem", { name: /calendar|new event/i })).toBeNull();
    expect(press).not.toHaveBeenCalled();
  },
);

it("does not open the calendar over a reply", () => {
  const reply: ReaderReply = {
    Sheet: () => <section aria-label="Editing a reply" />,
    useOpen: () => () => undefined,
    useVerbs: () => [{ id: "send", label: "Send", icon: "send" }],
  };
  const { address, press } = mailbox(undefined, false, "en", reply);
  expect(screen.getByRole("region", { name: "Editing a reply" })).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "v" });
  expect(address.read()).toBe("#/ohbox/m/m1");
  expect(screen.queryByRole("menuitem", { name: "Add to calendar" })).toBeNull();
  expect(press).not.toHaveBeenCalled();
});

it("opens a letter's event draft over the last viewed month", async () => {
  const { address } = mailbox();
  act(() => address.write("#/cal/month/2026-11-16", "push"));
  act(() => address.write("#/ohbox/m/m1", "push"));
  fireEvent.keyDown(document.body, { key: "v" });
  expect(address.read()).toBe("#/cal/month/2026-11-16?panel=new&letter=m1");
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  expect(form.getByRole("button", { name: "Event date" }).textContent).toMatch(/16/);
});

it("opens a letter's draft over the last calendar search and retains its query", async () => {
  const { address } = mailbox();
  const home = "#/cal/find/2026-11-16?q=Workshop";
  act(() => address.write(home, "push"));
  act(() => address.write("#/ohbox/m/m1", "push"));
  fireEvent.keyDown(document.body, { key: "v" });
  expect(address.read()).toBe("#/cal/find/2026-11-16?panel=new&letter=m1&q=Workshop");
  const form = within(await screen.findByRole("dialog", { name: "New event" }));
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  expect(address.read()).toBe(home);
});
