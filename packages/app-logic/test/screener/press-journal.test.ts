/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  newId,
  openPressJournal,
  type InheritedRow,
  type PressJournal,
} from "../../src/screener/press-journal.js";
import { screenerIntentsKey, type ScreenerIntent } from "../../src/screener/screener-intents.js";
import { pressesOf, writePress } from "../../src/screener/screener-presses.js";

const NOW = Date.UTC(2026, 7, 10, 12);
const DAY = 24 * 60 * 60_000;
const SCOPE = "acct";
const intent = (id: string, at = NOW): ScreenerIntent => ({
  v: 1,
  id,
  dest: "reads",
  read: false,
  scope: "sender",
  quiet: false,
  at,
  derived: true,
  heldIds: [],
  from: { name: null, address: `${id}@news.example` },
});
const rowsOf = (...ids: string[]) => ids.map((id) => ({ key: `key-${id}`, intent: intent(id) }));

const open: PressJournal[] = [];
function journal(now = NOW) {
  const inherited: InheritedRow[] = [];
  const expired: string[] = [];
  const it = openPressJournal({
    scope: SCOPE,
    locks: null,
    now: () => now,
    onChange: () => {},
    onInherited: (rows) => inherited.push(...rows),
    onUnheld: () => {},
    onExpired: (rows) => expired.push(...rows.map((r) => r.id)),
  });
  open.push(it);
  return { it, inherited, expired };
}
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  window.localStorage.clear();
});
afterEach(() => {
  for (const j of open.splice(0)) j.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("without anything to tell tabs apart, what stands on disk is the page's own at once, under the keys it has", () => {
  writePress(
    { v: 2, press: "left", owner: "a tab that is gone", at: NOW, rows: rowsOf("one", "two") },
    SCOPE,
  );
  const { inherited, it: j } = journal();
  expect(inherited.map((r) => [r.press, r.key])).toEqual([
    ["left", "key-one"],
    ["left", "key-two"],
  ]);
  expect(j.elsewhere()).toEqual([]);
  expect(pressesOf(SCOPE)[0]!.owner, "the press still names the tab that is gone").not.toBe(
    "a tab that is gone",
  );
});

it("a press past the horizon is taken off and said, not carried out", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  writePress({ v: 2, press: "old", owner: "gone", at: NOW - DAY - 1, rows: rowsOf("one") }, SCOPE);
  const { inherited, expired } = journal();
  expect(inherited).toEqual([]);
  expect(expired).toEqual(["one"]);
  expect(pressesOf(SCOPE)).toEqual([]);
});

it("the journal of the version before becomes one press, and leaves its key only when the press stands", () => {
  const key = screenerIntentsKey(SCOPE);
  const before = JSON.stringify([intent("one", NOW - 10 * 60_000)]);
  window.localStorage.setItem(key, before);
  const set = Storage.prototype.setItem;
  const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(journal().inherited).toEqual([]);
  expect(window.localStorage.getItem(key), "a decision was lost between two records").toBe(before);
  refused.mockImplementation(set);
  expect(journal().inherited.map((r) => r.intent.id)).toEqual(["one"]);
  expect(window.localStorage.getItem(key)).toBeNull();
  expect(pressesOf(SCOPE)).toHaveLength(1);
});

it("an armed press is written once, however many senders it has", () => {
  const { it: j } = journal();
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const { press, written } = j.arm(rowsOf("one", "two", "three"));
  expect(written).toBe("stored");
  expect(writes).toHaveBeenCalledTimes(1);
  j.handOff(press, "two");
  expect(pressesOf(SCOPE)[0]!.rows.map((r) => r.intent.id)).toEqual(["one", "three"]);
  j.cancel(press);
  expect(pressesOf(SCOPE)).toEqual([]);
});

it("an old entry that will not go is not made a press of, however many tabs read it", () => {
  const key = screenerIntentsKey(SCOPE);
  window.localStorage.setItem(key, JSON.stringify([intent("one", NOW - 10 * 60_000)]));
  const stays = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
    this: Storage,
    k: string,
  ) {
    if (k === key) throw new DOMException("no", "SecurityError");
    Reflect.deleteProperty(this, k);
  });
  const first = journal();
  expect(first.inherited).toEqual([]);
  expect(pressesOf(SCOPE), "it stands in both records").toEqual([]);
  expect(
    first.it.elsewhere().map((f) => f.address),
    "its sender was offered again",
  ).toEqual(["one@news.example"]);
  stays.mockRestore();
  vi.setSystemTime(NOW);
  vi.advanceTimersByTime(3 * 60_000);
  expect(first.inherited.map((r) => r.intent.id)).toEqual(["one"]);
});

it("what an open tab of that version writes later is seen, and taken over when it is settled", () => {
  let now = NOW;
  const inherited: InheritedRow[] = [];
  open.push(
    openPressJournal({
      scope: SCOPE,
      locks: null,
      now: () => now,
      onChange: () => {},
      onInherited: (rows) => inherited.push(...rows),
      onUnheld: () => {},
      onExpired: () => {},
    }),
  );
  now = NOW + 60 * 60_000;
  const key = screenerIntentsKey(SCOPE);
  window.localStorage.setItem(key, JSON.stringify([intent("late", now)]));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(open[0]!.elsewhere().map((f) => f.address)).toEqual(["late@news.example"]);
  expect(inherited).toEqual([]);
  now += 2 * 60_000;
  vi.advanceTimersByTime(2 * 60_000);
  expect(inherited.map((r) => r.intent.id)).toEqual(["late"]);
});

it("names are made on a page without `randomUUID`, plain http among them", () => {
  const { getRandomValues } = crypto;
  vi.stubGlobal("crypto", { getRandomValues: getRandomValues.bind(crypto) });
  try {
    expect(newId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newId()).not.toBe(newId());
  } finally {
    vi.unstubAllGlobals();
  }
});

it("an Undo in an open tab of that version gives its sender back at once", () => {
  const key = screenerIntentsKey(SCOPE);
  window.localStorage.setItem(key, JSON.stringify([intent("one", NOW - 1_000)]));
  const { it: j } = journal();
  expect(j.elsewhere()).toHaveLength(1);
  window.localStorage.removeItem(key);
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(j.elsewhere()).toEqual([]);
});

it("an entry made a press of twice is one decision, under one key", () => {
  const key = screenerIntentsKey(SCOPE);
  const before = JSON.stringify([intent("one", NOW - 10 * 60_000)]);
  window.localStorage.setItem(key, before);
  const first = journal().inherited;
  window.localStorage.setItem(key, before);
  const second = journal().inherited.filter((r) => r.press !== first[0]!.press);
  expect(second.map((r) => r.key)).toEqual(first.map((r) => r.key));
});
