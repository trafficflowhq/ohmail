/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useListSelection } from "../../src/lists/selection.js";

/*
 * Narrowing a large selection must not reread the previous rows once per dropped id: the prune
 * indexes the previous list by id and keeps the first row per id, as the old scan found it.
 */

const row = (id: string) => ({ id }) as unknown as EngineMessage;

function countingRows(count: number) {
  let reads = 0;
  const rows = Array.from({ length: count }, (_, at) => ({
    get id() {
      reads += 1;
      return `row-${at}`;
    },
  }));
  return {
    rows: rows as unknown as EngineMessage[],
    reads: () => reads,
    reset: () => {
      reads = 0;
    },
  };
}

function mountPicks(shown: EngineMessage[], picked: string[], successor: (gone: EngineMessage) => undefined) {
  const hook = renderHook(
    ({ rows }: { rows: { members: EngineMessage[] }[] }) => useListSelection(rows, { successor }),
    { initialProps: { rows: rowsOf(shown) } },
  );
  act(() => hook.result.current.restorePicked(picked));
  return hook;
}

const rowsOf = (list: EngineMessage[]) => list.map((message) => ({ members: [message] }));
const gone = () => undefined;

describe("narrowing a large selection", () => {
  it("prunes with at most one read of each previous row", () => {
    const band = countingRows(32);
    const hook = mountPicks(
      band.rows,
      band.rows.map((m) => m.id),
      gone,
    );
    expect(hook.result.current.pickedRowCount).toBe(32);
    band.reset();
    act(() => hook.rerender({ rows: rowsOf([row("row-3")]) }));
    expect([...hook.result.current.picked]).toEqual(["row-3"]);
    expect(band.reads()).toBeLessThanOrEqual(64);
    hook.unmount();
  });

  it("keeps the surviving picks in the list's order, and a row that comes back is not picked again", () => {
    for (const length of [0, 1, 4, 32]) {
      const rows = Array.from({ length: 32 }, (_, at) => row(`row-${at}`));
      const picked = rows.slice(0, length).map(({ id }) => id);
      const narrowed = [row("row-3"), row("row-0")];
      const hook = mountPicks(rows, picked, gone);
      act(() => hook.rerender({ rows: rowsOf(narrowed) }));
      const surviving = narrowed.map(({ id }) => id).filter((id) => picked.includes(id));
      expect(hook.result.current.pickedIds).toEqual(surviving);
      act(() => hook.rerender({ rows: rowsOf(rows) }));
      expect(new Set(hook.result.current.pickedIds)).toEqual(new Set(surviving));
      hook.unmount();
    }
  });
});
