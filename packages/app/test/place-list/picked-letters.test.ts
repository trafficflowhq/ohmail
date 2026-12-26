/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRowSelection } from "../../src/place-list/use-row-selection.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/app-logic/keys", () => ({
  useOptionalKeyBindings: () => {},
}));

afterEach(cleanup);

// One letter shown twice: it lands in two tag groups.
const rows = [
  { id: "a", slot: 1 },
  { id: "b", slot: 2 },
  { id: "a", slot: 3 },
];

const press = (result: { current: ReturnType<typeof useRowSelection> }, id: string) =>
  act(() => result.current.rowProps(id).selection!.onPress(false));

const slots = (result: { current: ReturnType<typeof useRowSelection> }) =>
  result.current.pickedRows.map(({ slot }) => slot);

describe("one letter shown in several tag groups", () => {
  it("picks the letter once and counts it once", () => {
    const { result } = renderHook(() => useRowSelection(rows, "tags"));
    expect(result.current.pickedRows).toEqual([]);
    expect(result.current.ids).toEqual([]);

    press(result, "a");
    expect(slots(result)).toEqual([1]);
    expect(result.current.ids).toEqual(["a"]);
    expect(result.current.rowProps("a").picked).toBe(true);

    press(result, "b");
    expect(slots(result)).toEqual([1, 2]);
    expect(result.current.ids).toEqual(["a", "b"]);

    press(result, "a");
    expect(slots(result)).toEqual([2]);
    expect(result.current.ids).toEqual(["b"]);
    expect(result.current.rowProps("a").picked).toBe(false);
  });
});
