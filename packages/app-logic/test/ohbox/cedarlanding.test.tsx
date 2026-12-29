/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { OhboxRow } from "@ohmail/client-engine";
import { useOhboxWindow } from "../../src/ohbox/window.js";
import { followRows } from "../../src/lists/list-window.js";

const holder = vi.hoisted(() => ({ slotOf: undefined as ((id: string) => number) | undefined }));

vi.mock("../../src/lists/quick-find.js", () => ({ useQuickState: () => ({ words: "" }) }));

vi.mock("../../src/lists/list-window.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/lists/list-window.js")>();
  return {
    ...real,
    useListWindow: (opts: { slotOf?: (id: string) => number }) => {
      holder.slotOf = opts.slotOf;
      return { start: 0, end: 32 };
    },
  };
});

afterEach(cleanup);

const msgOf = (id: string): EngineMessage => ({ id }) as unknown as EngineMessage;
const rowFor = (members: EngineMessage[], target: EngineMessage): OhboxRow =>
  ({ members, openTarget: target }) as unknown as OhboxRow;

describe("the Ohbox window over a long mailbox", () => {
  it("walks its rows once, not once per lookup, when a batch of mail arrives", () => {
    let reads = 0;
    const countingRow = (msg: EngineMessage): OhboxRow =>
      ({
        members: [msg],
        get openTarget() {
          reads += 1;
          return msg;
        },
      }) as unknown as OhboxRow;
    const letters = Array.from({ length: 5000 }, (_, k) => msgOf(`m${k}`));
    const groupedNew = letters.slice(0, 50).map(countingRow);
    const groupedPrev = letters.slice(50).map(countingRow);
    renderHook(() => useOhboxWindow(groupedNew, groupedPrev));
    const slotOf = holder.slotOf!;
    expect(reads, "the rows were walked before anything was asked").toBe(0);

    const drawn = (idAt: (j: number) => string) =>
      Array.from({ length: 32 }, (_, j) => ({
        ids: [idAt(j)],
        index: 4400 + j,
        top: (4400 + j) * 60,
        height: 60,
      }));
    const was = drawn((j) => `m${4448 + j}`);
    const now = drawn((j) => `m${4398 + j}`);
    const edge = 4408 * 60;
    expect(followRows(was, now, edge, slotOf)).toEqual({ seek: 4458 });
    const arith = (id: string): number => Number(id.slice(1)) + 2;
    expect(followRows(was, now, edge, arith)).toEqual({ seek: 4458 });
    expect(slotOf("m-lost")).toBe(-1);
    expect(reads, "the rows were walked once per lookup").toBeLessThanOrEqual(5000);
  });

  it("gives a rerender fresh rows, with every member of a row findable", () => {
    let groupedNew: OhboxRow[] = [rowFor([msgOf("m4499")], msgOf("m4499"))];
    let groupedPrev: OhboxRow[] = [];
    const { rerender } = renderHook(() => useOhboxWindow(groupedNew, groupedPrev));
    const a = msgOf("a");
    const b = msgOf("b");
    const c = msgOf("c");
    groupedNew = [];
    groupedPrev = [rowFor([b, c], a)];
    rerender();
    const slotOf = holder.slotOf!;
    expect(["a", "b", "c", "m-lost"].map(slotOf)).toEqual([1, 1, 1, -1]);
    expect(slotOf("m4499"), "the previous render's rows are still held").toBe(-1);
  });
});
