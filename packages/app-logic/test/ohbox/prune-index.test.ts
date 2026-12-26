/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { usePickVerbs, type PickSet } from "../../src/ohbox/picks.js";
import type { OhboxListInput } from "../../src/ohbox/types.js";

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

function mountPicks(shown: EngineMessage[], picked: string[]) {
  const held = { current: new Set(picked) };
  const applied = { current: held.current };
  const setPicked = (action: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    applied.current = typeof action === "function" ? action(held.current) : action;
    held.current = applied.current;
  };
  const pickSet = {
    picked: new Set(picked),
    setPicked,
    setPickPanel: () => {},
    clearPicked: () => {},
  } as unknown as PickSet;
  const hook = renderHook(
    ({ shown: list }: { shown: EngineMessage[] }) =>
      usePickVerbs({} as OhboxListInput, pickSet, list, [], () => {}, { current: null }),
    { initialProps: { shown } },
  );
  return { hook, applied };
}

describe("narrowing a large selection", () => {
  it("prunes with at most one read of each previous row", () => {
    const band = countingRows(32);
    const { hook, applied } = mountPicks(
      band.rows,
      band.rows.map((m) => m.id),
    );
    band.reset();
    act(() => hook.rerender({ shown: [row("row-3")] }));
    expect([...applied.current]).toEqual(["row-3"]);
    expect(band.reads()).toBeLessThanOrEqual(64);
    hook.unmount();
  });

  it("keeps the surviving picks in the order they were picked", () => {
    for (const length of [0, 1, 4, 32]) {
      const rows = Array.from({ length: 32 }, (_, at) => row(`row-${at}`));
      const picked = rows.slice(0, length).map(({ id }) => id);
      const narrowed = [row("row-3"), row("row-0")];
      const { hook, applied } = mountPicks(rows, picked);
      act(() => hook.rerender({ shown: narrowed }));
      const surviving = new Set(narrowed.map(({ id }) => id));
      expect([...applied.current]).toEqual(picked.filter((id) => surviving.has(id)));
      hook.unmount();
    }
  });
});
