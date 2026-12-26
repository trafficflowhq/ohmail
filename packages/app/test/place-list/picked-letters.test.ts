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

describe("one letter shown in several tag groups", () => {
  it("picks the letter once and counts it once", () => {
    const { result } = renderHook(() => useRowSelection(rows, { scope: "tags" }));
    expect(result.current.count).toBe(0);
    expect(result.current.ids).toEqual([]);

    press(result, "a");
    expect(result.current.count).toBe(1);
    expect(result.current.ids).toEqual(["a"]);
    expect(result.current.rowProps("a").picked).toBe(true);

    press(result, "b");
    expect(result.current.count).toBe(2);
    expect(result.current.ids).toEqual(["a", "b"]);

    press(result, "a");
    expect(result.current.count).toBe(1);
    expect(result.current.ids).toEqual(["b"]);
    expect(result.current.rowProps("a").picked).toBe(false);
  });
});
