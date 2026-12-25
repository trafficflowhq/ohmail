/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import type { DecisionDestination } from "../../src/screener/decision.js";
import { junkKey, useJunkView, type JunkKeyed } from "../../src/screener/junk-view.js";
import type { ScreenerKeyWords } from "../../src/screener/keys.js";

afterEach(cleanup);

const DESTINATIONS: readonly DecisionDestination[] = ["ohbox", "reads", "receipts", "screened", "spam"];
const mapOf = (prefix: string): Record<DecisionDestination, string> =>
  Object.fromEntries(DESTINATIONS.map((dest) => [dest, `${prefix} ${dest}`])) as Record<
    DecisionDestination,
    string
  >;
const words: ScreenerKeyWords = {
  next: "next",
  prev: "previous",
  accept: "accept",
  applyAll: "apply all",
  card: "card",
  segPrev: "section before",
  segNext: "section after",
  undo: "undo",
  close: "close",
  file: mapOf("file"),
  fileRead: mapOf("file as read"),
};

/* The plan's draws: a fixed seed, one multiply-and-add per choice. */
let seed = 99;
function draw(n: number): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 4294967296) * n);
}

function drawRows(round: number): readonly JunkKeyed[] {
  const first = draw(2) === 0 ? "a" : "b";
  const second = first === "a" ? "b" : "a";
  const uid = draw(4) + 1;
  return [
    { mailboxId: first, uidValidity: String(round + 1), uid },
    { mailboxId: second, uidValidity: String(round + 1), uid },
  ];
}

const requests: string[] = [];
const record = (item: JunkKeyed): void => {
  requests.push(junkKey(item));
};

function Harness({ rows }: { rows: readonly JunkKeyed[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  return useJunkView({
    active: true,
    rows,
    selected,
    select: setSelected,
    openBody: record,
    words,
    go: () => undefined,
    undo: () => undefined,
    oneColumn: true,
  });
}

it("reads junk letters over twelve renumbered rounds", () => {
  let rows = drawRows(0);
  const hook = renderHook(({ list }) => Harness({ rows: list }), { initialProps: { list: rows } });
  /* The log in plain mailbox:epoch:uid strings, filled by hand after each operation. */
  const seen: string[] = [];
  for (let round = 0; round < 12; round++) {
    const epoch = String(round + 1);
    const firstKey = junkKey(rows[0]!);
    const secondKey = junkKey(rows[1]!);
    /* On arrival the first row stands open, the letter does not cover, nothing is asked. */
    expect(hook.result.current.openKey).toBe(firstKey);
    expect(hook.result.current.full).toBe(false);
    expect(requests).toEqual(seen);
    /* Picking the open row puts the letter over the list and asks its text once. */
    act(() => hook.result.current.select(firstKey));
    expect(hook.result.current.full).toBe(true);
    seen.push(`${rows[0]!.mailboxId}:${epoch}:${rows[0]!.uid}`);
    expect(requests).toEqual(seen);
    /* The same list again asks nothing more. */
    hook.rerender({ list: rows });
    expect(requests).toEqual(seen);
    /* Walking down opens the second row, asks its own text, and there is no row below. */
    const down = hook.result.current.step.down;
    expect(down).not.toBeNull();
    act(() => down?.());
    expect(hook.result.current.openKey).toBe(secondKey);
    expect(hook.result.current.open).toEqual(rows[1]);
    expect(hook.result.current.step.down).toBeNull();
    seen.push(`${rows[1]!.mailboxId}:${epoch}:${rows[1]!.uid}`);
    expect(requests).toEqual(seen);
    /* Closing drops back to the list and asks nothing. */
    act(() => hook.result.current.close());
    expect(hook.result.current.full).toBe(false);
    expect(requests).toEqual(seen);
    /* The provider renumbers the folder only while the letter is closed. */
    if (round < 11) {
      rows = drawRows(round + 1);
      hook.rerender({ list: rows });
      expect(requests).toEqual(seen);
    }
  }
  expect(requests).toHaveLength(24);
});
