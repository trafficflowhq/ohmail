/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTagsList, distinctLabelIds } from "../src/tags/model.js";

const harness = vi.hoisted(() => ({ query: "" }));

vi.mock("../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/place-list/place-list.js")>();
  return {
    ...actual,
    usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }),
    newestFirst: actual.newestFirst,
  };
});

vi.mock("../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.query !== "",
  useQuickLetters: (place: string, rows: readonly EngineMessage[]) =>
    place === "tags" ? rows.filter((m) => m.subject.includes(harness.query)) : rows,
}));

function letter(id: string, labels: string[]): EngineMessage {
  return { id, subject: "letter", date: "2026-12-02T00:00:00.000Z", labels } as unknown as EngineMessage;
}

function input(letters: readonly EngineMessage[]) {
  return {
    tags: [
      { id: "p", name: "p" },
      { id: "q", name: "q" },
    ],
    messages: letters,
    tagId: null,
    settled: true,
    owed: false,
  } as unknown as Parameters<typeof useTagsList>[0];
}

describe("a tag a letter carries more than once", () => {
  it("counts that letter once in its group and in the count", () => {
    const a = letter("a", ["p", "q", "p"]);
    const view = renderHook(() => useTagsList(input([a])));
    const model = view.result.current;
    expect(model.groups.find((g) => g.tag.id === "p")?.rows.map((m) => m.id)).toEqual(["a"]);
    expect(model.countOf("p")).toBe(1);
    expect(model.tagsOf(a).map((t) => t.id)).toEqual(["p", "q"]);
    expect(distinctLabelIds(a)).toEqual(["p", "q"]);
    view.unmount();
  });

  it("keeps two letters carrying different tags counted per tag", () => {
    const a = letter("a", ["q", "p"]);
    const b = letter("b", ["p"]);
    const view = renderHook(() => useTagsList(input([a, b])));
    const model = view.result.current;
    expect(model.countOf("p")).toBe(2);
    expect(model.countOf("q")).toBe(1);
    expect(model.tagsOf(a).map((t) => t.id)).toEqual(["q", "p"]);
    view.unmount();
  });
});
