// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import action from "../../messages/action.en.json" with { type: "json" };
import { LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";
import { issue, mountStreamFrame, receipt } from "../streams/registered-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

const field = () => screen.getByRole("textbox", { name: /^Search / });
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const key = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
const options = () => screen.queryAllByRole("button").filter((button) => button.matches(".oh-row-open"));
const reading = () => screen.getByRole("region", { name: "Reading" }).textContent;

function visit(path: string, state?: "reply_later" | "set_aside" | "bubbled_up") {
  const letters = ["Glaze plans", "Market date", "Glaze order"].map((subject, index) => {
    const id = ["plans", "date", "order"][index]!;
    const date = new Date(Date.UTC(2026, 10, 10 - index)).toISOString();
    return letter(id, {
      subject,
      date,
      arrivedAt: date,
      unread: false,
      labels: ["art"],
      ...(path === "action"
        ? { folder: "ohmail/Receipts", needsAction: { reason: "Confirm", deadline: null } }
        : {}),
      triage: state
        ? {
            messageId: id,
            state,
            setAt: date,
            updatedAt: date,
            bubbleUpAt: state === "bubbled_up" ? new Date(Date.now() + 86400000).toISOString() : null,
          }
        : null,
    } as Partial<EngineMessage>);
  });
  const first = letters[0]!;
  const world = listFrame({
    first: `#/${path}/m/date`,
    letters,
    more: {
      "tag:art": { id: "art", accountId: first.accountId, name: "Art", hue: "moss", createdAt: first.date },
      "rule:studio": {
        id: "studio",
        kind: "sender",
        match: first.from.address,
        destination: "INBOX",
        priority: 0,
        provenance: "manual",
        enabled: true,
        stats: { hits: 0, lastHitAt: null, demotions: 0 },
        createdAt: first.date,
        updatedAt: first.date,
      },
    },
  });
  render(
    <TextProvider locale="en" timeZone="Europe/Zurich" messages={{ ...LIST_WORDS, ...action }}>
      <Frame host={world.host} />
    </TextProvider>,
  );
  return world;
}

it.each([
  ["ohbox", undefined],
  ["later", "reply_later"],
  ["parked", "set_aside"],
  ["resurface", "bubbled_up"],
  ["tag/art", undefined],
  ["tag", undefined],
  ["history", undefined],
  ["action", undefined],
] as const)(
  "filters both columns in %s without entering a letter and restores the selection",
  (path, state) => {
    const { mail, address } = visit(path, state);
    expect(options()).toHaveLength(3);
    expect(reading()).toContain("Market date");
    type("market");
    expect(options()).toHaveLength(1);
    expect(options()[0]?.getAttribute("aria-current")).toBe("true");
    expect(reading()).toContain("Market date");
    type("glaze");
    expect(options()).toHaveLength(2);
    expect(reading()).not.toContain("Market date");
    expect(reading()).not.toContain("Glaze");
    expect(options().some((row) => row.getAttribute("aria-current") === "true")).toBe(false);
    type("absent");
    expect(options()).toHaveLength(0);
    expect(reading()).not.toContain("Market date");
    type("");
    expect(options()).toHaveLength(3);
    expect(reading()).toContain("Market date");
    expect(address.read()).toBe(`#/${path}/m/date`);
    expect(mail.mutations.filter((m) => m.kind === "mark_seen")).toEqual([]);
  },
);

it.each(["Escape", "Clear", "empty"])("walks only matches and restores both scroll offsets on %s", (how) => {
  visit("ohbox");
  const list = () => document.querySelector<HTMLElement>(".ob-scroll")!;
  const reader = () => document.querySelector<HTMLElement>(".fr-reading .oh-sheet-scroll")!;
  list().scrollTop = 95;
  reader().scrollTop = 185;
  field().focus();
  type("glaze");
  list().scrollTop = 0;
  key("ArrowDown");
  expect(document.activeElement).toBe(options()[0]);
  key("j");
  expect(reading()).toContain("Glaze plans");
  key("ArrowDown");
  expect(reading()).toContain("Glaze order");
  key("k");
  expect(reading()).toContain("Glaze plans");
  field().focus();
  if (how === "Escape") key(how);
  else if (how === "Clear") fireEvent.click(screen.getByRole("button", { name: how }));
  else type("");
  expect(reading()).toContain("Market date");
  expect(list().scrollTop).toBe(95);
  expect(reader().scrollTop).toBe(185);
});

it.each([
  ["reads", issue],
  ["receipts", receipt],
] as const)("narrows both the %s list and its stream", (path, make) => {
  mountStreamFrame({
    at: `#/${path}/m/date`,
    letters: [make("date", 10, { subject: "Market date" }), make("order", 9, { subject: "Glaze order" })],
  });
  const column = within(screen.getByRole("region", { name: "Reading" }));
  expect(column.getByText("Market date")).toBeTruthy();
  type("market");
  expect(options()).toHaveLength(1);
  expect(column.getByText("Market date")).toBeTruthy();
  type("glaze");
  expect(options()).toHaveLength(1);
  expect(column.queryByText("Market date")).toBeNull();
  type("");
  expect(column.getByText("Market date")).toBeTruthy();
  expect(options()).toHaveLength(2);
});

it("starts another account with no typed or widened query", () => {
  const mount = (scope: string) => {
    const { host } = listFrame({
      scope,
      first: "#/history",
      engine: () => ({
        searchIndexRevision: () => 0,
        search: () => ({ items: [] }),
        serverSearchAvailable: () => false,
        resetStorePages: () => undefined,
      }),
      letters: [letter("second", { subject: "New plans", accountId: scope })],
    });
    return (
      <TextProvider locale="en" timeZone="Europe/Zurich" messages={LIST_WORDS}>
        <Frame host={host} />
      </TextProvider>
    );
  };
  const page = render(mount("acct-1"));
  type("absent");
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(options()).toHaveLength(0);
  page.rerender(mount("acct-2"));
  expect((field() as HTMLInputElement).value).toBe("");
  expect(options()).toHaveLength(1);
});

it("announces how many matches were found in History", async () => {
  visit("history");
  type("glaze");
  await screen.findByText("2 in History");
});

const ticked = () =>
  [...document.querySelectorAll<HTMLElement>(".fr-list .oh-row-slot")]
    .filter((slot) => slot.querySelector('.oh-selection-circle[aria-pressed="true"]'))
    .map((slot) => slot.querySelector<HTMLElement>(".oh-row")!.dataset.id);
const press = (init: KeyboardEventInit, at: Element = document.body) => fireEvent.keyDown(at, init);

it.each([
  ["ohbox", undefined],
  ["later", "reply_later"],
  ["resurface", "bubbled_up"],
  ["tag", undefined],
  ["tag/art", undefined],
  ["history", undefined],
] as const)("in %s the keys pick among the rows the filter leaves", (path, state) => {
  const { mail, address } = visit(path, state);
  type("glaze");
  press({ key: "a", ctrlKey: true }, field());
  expect(ticked()).toEqual([]);
  field().blur();
  press({ key: "a", ctrlKey: true });
  expect(ticked()).toEqual(["plans", "order"]);
  press({ key: "a", ctrlKey: true, repeat: true });
  expect(ticked()).toEqual(["plans", "order"]);
  expect(screen.getByRole("button", { name: /^2 selected/ })).toBeTruthy();

  /* What the filter hides leaves the pick for good. */
  type("order");
  type("");
  expect(ticked()).toEqual(["order"]);
  field().blur();
  press({ key: "Escape" });
  expect(ticked()).toEqual([]);

  /* From the open letter: the range takes both rows and the cursor goes along; turning back takes nothing away. */
  press({ key: "ArrowDown", shiftKey: true });
  expect(ticked()).toEqual(["date", "order"]);
  expect(document.querySelector(".fr-list .oh-row[data-open]")?.getAttribute("data-id")).toBe("order");
  press({ key: "ArrowDown", shiftKey: true });
  press({ key: "ArrowUp", shiftKey: true });
  press({ key: "ArrowUp", shiftKey: true });
  expect(ticked()).toEqual(["plans", "date", "order"]);
  press({ key: "x" });
  expect(ticked()).toEqual(["date", "order"]);
  press({ key: "x", repeat: true });
  expect(ticked()).toEqual(["date", "order"]);
  press({ key: "a", ctrlKey: true });
  expect(ticked()).toEqual(["plans", "date", "order"]);
  press({ key: "a", ctrlKey: true });
  expect(ticked()).toEqual([]);
  expect(address.read()).toContain("/m/");
  expect(mail.mutations.filter((m) => m.kind !== "mark_seen")).toEqual([]);
});

it("a press with a key held on a letter's head in the stream ticks it, and neither opens nor reads it", () => {
  const { address, mail } = mountStreamFrame({
    at: "#/reads",
    phone: true,
    letters: [issue("date", 10, { subject: "Market date" }), issue("order", 9, { subject: "Glaze order" })],
  });
  const before = address.read();
  const head = () => document.querySelector<HTMLElement>('[data-stream-item="order"] .oh-messagehead')!;
  const press = () => {
    const surface = head().querySelector(".oh-messagehead-tools")!;
    fireEvent(surface, new MouseEvent("pointerdown", { bubbles: true, button: 0, ctrlKey: true }));
    fireEvent.click(surface, { ctrlKey: true });
  };
  const circle = () => head().querySelector(".oh-selection-circle")?.getAttribute("aria-pressed");
  press();
  expect(circle()).toBe("true");
  expect(address.read()).toBe(before);
  press();
  expect(circle()).toBe("false");
  expect(mail.mutations).toEqual([]);
});

const onBar = (name: string) =>
  within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", { name });

it.each([
  ["ohbox", undefined],
  ["later", "reply_later"],
  ["history", undefined],
] as const)("in %s Resurface over two rows asks when, for those two and once", async (path, state) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 12, 12)));
  try {
    const { mail } = visit(path, state);
    const booked = () => mail.mutations.filter((m) => m.kind === "triage_set");
    const row = (id: string) => document.querySelector<HTMLElement>(`.fr-list .oh-row[data-id="${id}"]`)!;
    const pick = (id: string) => fireEvent.click(row(id), { ctrlKey: true });
    const ask = () => fireEvent.click(onBar("Resurface"));
    const chooser = () => screen.queryByRole("menu", { name: /^(Resurface · \d|Pick a date)$/ });
    const answer = (name: RegExp) => fireEvent.click(within(chooser()!).getByRole("menuitem", { name }));

    pick("plans");
    pick("order");
    ask();
    expect(chooser()?.getAttribute("aria-label")).toBe("Resurface · 2");
    fireEvent.keyDown(chooser()!, { key: "Escape" });
    expect(chooser()).toBeNull();
    expect([ticked(), booked()]).toEqual([["plans", "order"], []]);

    /* Another row let go while it is asked: the question was about others. */
    ask();
    pick("order");
    expect(chooser()).toBeNull();
    pick("order");
    expect(chooser()).toBeNull();
    expect(booked()).toEqual([]);

    ask();
    answer(/^Pick a date$/);
    fireEvent.click(within(chooser()!).getByRole("button", { name: /20 Nov/ }));
    await act(async () => undefined);
    const when = new Date(2026, 10, 20, 9).toISOString();
    expect(booked()).toEqual(
      ["plans", "order"].map((messageId) =>
        expect.objectContaining({ messageId, state: "bubbled_up", bubbleUpAt: when }),
      ),
    );
    expect(ticked()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("Now brings the ticked letters back without a date, and b books tomorrow without asking", async () => {
  const { mail } = visit("history");
  const booked = () => mail.mutations.filter((m) => m.kind === "triage_set");
  press({ key: "a", ctrlKey: true });
  fireEvent.click(onBar("Resurface"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Now" }));
  await act(async () => undefined);
  expect(booked().map(({ messageId, state, bubbleUpAt }) => [messageId, state, bubbleUpAt])).toEqual(
    ["plans", "date", "order"].map((id) => [id, "resurfaced", undefined]),
  );

  mail.mutations.length = 0;
  press({ key: "x" });
  press({ key: "b" });
  await act(async () => undefined);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(booked()).toEqual([expect.objectContaining({ messageId: "date", state: "bubbled_up" })]);
  expect(Date.parse(booked()[0]!.bubbleUpAt!)).toBeGreaterThan(Date.now());
});
