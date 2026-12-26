/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useListSelection } from "../../src/lists/selection.js";

/*
 * After the last pick is unticked the range starts fresh: the anchor the earlier pick left behind must not
 * rejoin the next Shift-click's range. With nothing picked, the cursor's row leads when it is there; otherwise
 * only the clicked row is picked. While picks remain, the range anchor stays.
 */

const rows = ["A", "B", "C", "D"].map((id) => ({ members: [{ id }] }));

function mount(cursor: { current: string | null }) {
  return renderHook(() => useListSelection(rows, { cursorOf: () => cursor.current }));
}

const pickedIds = (hook: { result: { current: { picked: ReadonlySet<string> } } }) =>
  [...hook.result.current.picked].sort();

describe("a fresh selection after unticking the last hit", () => {
  it("with no cursor, extends from the clicked row alone", () => {
    const cursor = { current: null };
    const hook = mount(cursor);
    act(() => hook.result.current.togglePick("A"));
    act(() => hook.result.current.togglePick("A"));
    expect(hook.result.current.picked.size).toBe(0);
    act(() => hook.result.current.extendPickTo("D"));
    expect(pickedIds(hook)).toEqual(["D"]);
  });

  it("with a cursor the list does not hold, extends from the clicked row alone", () => {
    const cursor = { current: "X" };
    const hook = mount(cursor);
    act(() => hook.result.current.togglePick("A"));
    act(() => hook.result.current.togglePick("A"));
    expect(hook.result.current.picked.size).toBe(0);
    act(() => hook.result.current.extendPickTo("D"));
    expect(pickedIds(hook)).toEqual(["D"]);
  });

  it("with the cursor's row in the list and nothing picked, extends from there", () => {
    const cursor = { current: "B" };
    const hook = mount(cursor);
    act(() => hook.result.current.extendPickTo("D"));
    expect(pickedIds(hook)).toEqual(["B", "C", "D"]);
  });

  it("with picks and a cursor, keeps the range from the last row picked", () => {
    const cursor = { current: "B" };
    const hook = mount(cursor);
    act(() => hook.result.current.togglePick("A"));
    act(() => hook.result.current.extendPickTo("C"));
    expect(pickedIds(hook)).toEqual(["A", "B", "C"]);
  });
});
