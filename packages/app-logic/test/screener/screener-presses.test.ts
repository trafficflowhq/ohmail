/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetDurabilityForTest } from "../../src/storage/durable.js";
import {
  cancelPress,
  handOff,
  pressesOf,
  readPress,
  replaceRow,
  screenerPressKey,
  writePress,
  type PressRow,
  type ScreenerPress,
} from "../../src/screener/screener-presses.js";
import {
  INTENT_HELD_IDS_MAX,
  screenerIntentsKey,
  type ScreenerIntent,
} from "../../src/screener/screener-intents.js";

const at = Date.UTC(2026, 11, 27, 9);

function intentOf(id: string, extra: Partial<ScreenerIntent> = {}): ScreenerIntent {
  return {
    v: 1,
    id,
    dest: "screened",
    read: false,
    scope: "sender",
    quiet: false,
    at,
    derived: true,
    heldIds: [],
    from: { name: null, address: `${id}@sender.example` },
    ...extra,
  };
}

function rowOf(id: string): PressRow {
  return { key: `row-${id}`, intent: intentOf(id) };
}

function pressOf(press: string, rows: readonly PressRow[]): ScreenerPress {
  return { v: 2, press, owner: "tab-here", at, rows };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  resetDurabilityForTest();
  vi.restoreAllMocks();
});

it("keeps a press over seven senders in one record, written once", () => {
  const scope = "seven.example";
  const ids = ["one", "two", "three", "four", "five", "six", "seven"];
  const press = pressOf("press-alpha", ids.map(rowOf));
  const writes = vi.spyOn(Storage.prototype, "setItem");
  expect(writePress(press, scope)).toBe("stored");
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes).toHaveBeenCalledWith(screenerPressKey("press-alpha", scope), JSON.stringify(press));
  expect(readPress("press-alpha", scope)).toEqual(press);
});

it("hands a row off, removes the record at the last one, and ignores a second hand-off", () => {
  const scope = "handoff.example";
  const press = pressOf("press-beta", ["first", "second", "third"].map(rowOf));
  writePress(press, scope);

  expect(handOff("press-beta", "second", scope)).toBe("stored");
  const left = readPress("press-beta", scope);
  expect(left?.rows.map((r) => r.intent.id)).toEqual(["first", "third"]);

  const keptText = localStorage.getItem(screenerPressKey("press-beta", scope));
  expect(handOff("press-beta", "second", scope)).toBe("stored");
  expect(localStorage.getItem(screenerPressKey("press-beta", scope))).toBe(keptText);

  writePress(pressOf("press-last", [rowOf("only")]), scope);
  expect(handOff("press-last", "only", scope)).toBe("stored");
  expect(localStorage.getItem(screenerPressKey("press-last", scope))).toBeNull();
  expect(readPress("press-last", scope)).toBeNull();
});

it("leaves another press's text byte for byte when one is handed off", () => {
  const scope = "twopress.example";
  writePress(pressOf("press-aa", ["a-one", "a-two"].map(rowOf)), scope);
  const other = pressOf("press-bb", ["b-one", "b-two"].map(rowOf));
  writePress(other, scope);
  const otherText = localStorage.getItem(screenerPressKey("press-bb", scope));

  handOff("press-aa", "a-one", scope);

  expect(localStorage.getItem(screenerPressKey("press-bb", scope))).toBe(otherText);
  expect(pressesOf(scope).map((p) => p.press)).toEqual(["press-aa", "press-bb"]);
});

it("never lists or touches another account's presses, even where one scope name begins with the other", () => {
  const short = "alpha.example";
  const long = "alpha.example-extra";
  writePress(pressOf("press-here", [rowOf("h-one")]), short);
  writePress(pressOf("press-there", [rowOf("t-one")]), long);

  expect(pressesOf(short).map((p) => p.press)).toEqual(["press-here"]);
  expect(pressesOf(long).map((p) => p.press)).toEqual(["press-there"]);

  expect(readPress("press-there", short)).toBeNull();
  expect(readPress("press-here", long)).toBeNull();

  cancelPress("press-here", short);
  expect(readPress("press-there", long)).toEqual(pressOf("press-there", [rowOf("t-one")]));
  expect(localStorage.getItem(screenerPressKey("press-there", long))).not.toBeNull();
});

it("does not list a wrong-v, a cut or a bad-row record, and leaves each standing", () => {
  const scope = "broken.example";
  const good = pressOf("press-good", [rowOf("g-one")]);
  writePress(good, scope);

  const cuts: Record<string, string> = {
    "press-vv": JSON.stringify({ ...pressOf("press-vv", []), v: 3, rows: [rowOf("v-one")] }),
    "press-cut": JSON.stringify(pressOf("press-cut", [rowOf("c-one")])).slice(0, 20),
    "press-bad": JSON.stringify({
      v: 2,
      press: "press-bad",
      owner: "tab-here",
      at,
      rows: [{ key: "row-b", intent: { v: 1, id: "", dest: "screened" } }],
    }),
  };
  for (const [press, text] of Object.entries(cuts)) {
    localStorage.setItem(screenerPressKey(press, scope), text);
  }

  expect(pressesOf(scope).map((p) => p.press)).toEqual(["press-good"]);
  for (const [press, text] of Object.entries(cuts)) {
    expect(localStorage.getItem(screenerPressKey(press, scope))).toBe(text);
  }
});

it("answers a late replaceRow with gone after a cancel and for a row that was not there", () => {
  const scope = "late.example";
  writePress(pressOf("press-cancelled", [rowOf("l-one")]), scope);
  cancelPress("press-cancelled", scope);

  expect(replaceRow("press-cancelled", rowOf("l-one"), scope)).toBe("gone");
  expect(localStorage.getItem(screenerPressKey("press-cancelled", scope))).toBeNull();

  writePress(pressOf("press-live", [rowOf("l-two")]), scope);
  const before = localStorage.getItem(screenerPressKey("press-live", scope));
  expect(replaceRow("press-live", { key: "another-key", intent: intentOf("l-two") }, scope)).toBe("gone");
  expect(localStorage.getItem(screenerPressKey("press-live", scope))).toBe(before);

  expect(replaceRow("press-live", rowOf("l-two"), scope)).toBe("stored");
  const moved = readPress("press-live", scope);
  expect(moved?.rows.map((r) => r.key)).toEqual(["row-l-two"]);
});

it("passes a refused storage's answer to the caller unchanged", () => {
  const scope = "refused.example";
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(writePress(pressOf("press-lost", [rowOf("r-one")]), scope)).toBe("lost");
});

it("neither reads nor changes the old journal array", () => {
  const scope = "journal.example";
  const journal = [intentOf("old-one"), intentOf("old-two")];
  localStorage.setItem(screenerIntentsKey(scope), JSON.stringify(journal));
  const journalText = localStorage.getItem(screenerIntentsKey(scope));

  writePress(pressOf("press-j", [rowOf("j-one")]), scope);
  handOff("press-j", "j-one", scope);
  replaceRow("press-j", rowOf("j-one"), scope);
  cancelPress("press-j", scope);
  expect(pressesOf(scope)).toEqual([]);
  expect(readPress("old-one", scope)).toBeNull();

  expect(localStorage.getItem(screenerIntentsKey(scope))).toBe(journalText);
});

it("cuts over-long held ids in the record without touching the caller's object", () => {
  const scope = "cap.example";
  const held = Array.from({ length: INTENT_HELD_IDS_MAX + 3 }, (_, i) => `held-${i}@sender.example`);
  const inbox = Array.from({ length: INTENT_HELD_IDS_MAX + 2 }, (_, i) => `in-${i}@sender.example`);
  const row: PressRow = { key: "row-cap", intent: intentOf("cap-one", { heldIds: held, inboxIds: inbox }) };
  const press = pressOf("press-cap", [row]);

  expect(writePress(press, scope)).toBe("stored");

  const stored = readPress("press-cap", scope);
  expect(stored?.rows[0]?.intent.heldIds).toHaveLength(INTENT_HELD_IDS_MAX);
  expect(stored?.rows[0]?.intent.inboxIds).toHaveLength(INTENT_HELD_IDS_MAX);
  expect(row.intent.heldIds).toHaveLength(INTENT_HELD_IDS_MAX + 3);
  expect(row.intent.inboxIds).toHaveLength(INTENT_HELD_IDS_MAX + 2);
  expect(press.rows).toHaveLength(1);
});
