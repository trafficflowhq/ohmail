/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useListSelection } from "../../src/lists/selection.js";
import { PICKED_SENDERS } from "../../src/screener/picked-senders.js";

/*
 * A new letter from a sender whose row was picked replaces that row. The range must keep starting at the new
 * row, so a Shift-click some rows down still covers everything from there. With no certain successor the pick
 * leaves with the row and the range starts at the clicked row.
 */

const sender = (id: string, address: string) => ({ members: [{ id, from: { address } }] });

const rowsFor = (...ids: readonly string[]) => ids.map((id) => sender(id, `${id}@sender.place`));

const mount = (rows: ReturnType<typeof rowsFor>) =>
  renderHook(
    ({ shown }: { shown: typeof rows }) => useListSelection(shown, { successor: PICKED_SENDERS.successor }),
    {
      initialProps: { shown: rows },
    },
  );

describe("a new letter from a sender whose row was picked", () => {
  it("keeps the range's start on the new row", () => {
    const rows = rowsFor("first", "second", "third");
    const hook = mount(rows);
    act(() => hook.result.current.togglePick("first"));
    hook.rerender({ shown: [sender("first-new", "first@sender.place"), ...rows.slice(1)] });
    expect(hook.result.current.pickedIds).toEqual(["first-new"]);
    act(() => hook.result.current.extendPickTo("third"));
    expect(hook.result.current.pickedIds).toEqual(["first-new", "second", "third"]);
  });

  it("with two new rows for the sender, the range starts at the clicked row", () => {
    const rows = rowsFor("first", "second", "third");
    const hook = mount(rows);
    act(() => hook.result.current.togglePick("first"));
    hook.rerender({
      shown: [
        sender("first-new-one", "first@sender.place"),
        sender("first-new-two", "first@sender.place"),
        ...rows.slice(1),
      ],
    });
    expect(hook.result.current.pickedIds).toEqual([]);
    act(() => hook.result.current.extendPickTo("third"));
    expect(hook.result.current.pickedIds).toEqual(["third"]);
  });
});
