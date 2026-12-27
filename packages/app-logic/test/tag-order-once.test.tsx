/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTagsList } from "../src/tags/model.js";
import { newestFirst } from "../src/place-list/place-list.js";

const harness = vi.hoisted(() => ({ query: "" }));

vi.mock("../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/place-list/place-list.js")>();
  return {
    ...actual,
    usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }),
    newestFirst: vi.fn(actual.newestFirst),
  };
});

vi.mock("../src/lists/quick-find.js", () => ({
  useFiltering: () => harness.query !== "",
  useQuickLetters: (place: string, rows: readonly EngineMessage[]) =>
    place === "tags" ? rows.filter((m) => m.subject.includes(harness.query)) : rows,
}));

function letter(id: string, subject: string, date: string): EngineMessage {
  return { id, subject, date, labels: ["p"] } as unknown as EngineMessage;
}

function input(letters: readonly EngineMessage[]) {
  return {
    tags: [{ id: "p" }],
    messages: letters,
    tagId: "p",
    settled: true,
    owed: false,
  } as unknown as Parameters<typeof useTagsList>[0];
}

describe("typing in quick find over a tagged list", () => {
  it("sorts once for the tag and never again per keystroke", () => {
    const a = letter("a", "Invoice", "2026-12-02T00:00:00.000Z");
    const b = letter("b", "Invoice", "2026-12-01T00:00:00.000Z");
    const c = letter("c", "Memo", "2026-12-03T00:00:00.000Z");
    const same = [b, a, c];
    const view = renderHook(({ letters }) => useTagsList(input(letters)), {
      initialProps: { letters: same },
    });
    expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["c", "a", "b"]);
    vi.mocked(newestFirst).mockClear();
    harness.query = "Inv";
    view.rerender({ letters: same });
    expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
    expect(vi.mocked(newestFirst)).not.toHaveBeenCalled();
    view.unmount();
  });

  it("sorts again when a letter's date changes", () => {
    const a = letter("a", "Invoice", "2026-12-02T00:00:00.000Z");
    const b = letter("b", "Invoice", "2026-12-01T00:00:00.000Z");
    const c = letter("c", "Memo", "2026-12-03T00:00:00.000Z");
    const moved = letter("b", "Invoice", "2026-12-04T00:00:00.000Z");
    const same = [b, a, c];
    const view = renderHook(({ letters }) => useTagsList(input(letters)), {
      initialProps: { letters: same },
    });
    harness.query = "Inv";
    view.rerender({ letters: same });
    expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
    vi.mocked(newestFirst).mockClear();
    view.rerender({ letters: [moved, a, c] });
    expect(view.result.current.list.rows.map((m) => m.id)).toEqual(["b", "a"]);
    expect(vi.mocked(newestFirst).mock.calls.length).toBeGreaterThan(0);
    view.unmount();
  });
});
