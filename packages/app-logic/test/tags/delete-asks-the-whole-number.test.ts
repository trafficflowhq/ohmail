/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTagsList } from "../../src/tags/model.js";

const harness = vi.hoisted(() => ({ query: "" }));

vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return {
    ...actual,
    usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }),
    newestFirst: actual.newestFirst,
  };
});

vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.query !== "",
  useQuickLetters: (place: string, rows: readonly EngineMessage[]) =>
    place === "tags" ? rows.filter((m) => m.subject.includes(harness.query)) : rows,
}));

function letter(id: string, subject: string, labels?: readonly string[]): EngineMessage {
  const base = { id, subject, date: "2026-12-02T00:00:00.000Z" };
  return (labels === undefined ? base : { ...base, labels }) as unknown as EngineMessage;
}

function input(letters: readonly EngineMessage[]) {
  return {
    tags: [{ id: "peach", name: "peach" }],
    messages: letters,
    tagId: "peach",
    settled: true,
    owed: false,
  } as unknown as Parameters<typeof useTagsList>[0];
}

function fiveCarriedAndSomeOther(): readonly EngineMessage[] {
  return [
    letter("kept-one", "note", ["peach"]),
    letter("kept-two", "note", ["peach"]),
    letter("hidden-one", "memo", ["peach"]),
    letter("hidden-two", "memo", ["peach"]),
    letter("hidden-three", "memo", ["peach"]),
    letter("other", "note", ["plum"]),
  ];
}

describe("the number the delete question states", () => {
  it("counts every letter carrying the tag, not only the narrowed ones", () => {
    harness.query = "note";
    const view = renderHook(() => useTagsList(input(fiveCarriedAndSomeOther())));
    expect(view.result.current.countOf("peach")).toBe(5);
    // The list stays narrowed: only the letters the find field keeps are shown.
    expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["kept-one", "kept-two"]);
    view.unmount();
  });

  it("counts every letter carrying the tag without any words in the find field", () => {
    harness.query = "";
    const view = renderHook(() => useTagsList(input(fiveCarriedAndSomeOther())));
    expect(view.result.current.countOf("peach")).toBe(5);
    view.unmount();
  });

  it("counts a letter whose labels are missing in the store as carrying none", () => {
    harness.query = "";
    const view = renderHook(() =>
      useTagsList(input([...fiveCarriedAndSomeOther(), letter("labelless", "note")])),
    );
    expect(() => view.result.current.countOf("peach")).not.toThrow();
    expect(view.result.current.countOf("peach")).toBe(5);
    view.unmount();
  });
});
