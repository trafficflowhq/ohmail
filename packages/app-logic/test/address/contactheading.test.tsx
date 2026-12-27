/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the heading memo is measured. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return { ...actual, usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }) };
});

const cedar = "cedar@cedar.example";
const birch = "birch@birch.example";

function letter(
  id: string,
  date: string,
  from: { name?: string; address: string },
  subject: string,
  to: { name?: string; address: string }[] = [],
): EngineMessage {
  return { id, date, from, subject, to, cc: [], snippet: "" } as unknown as EngineMessage;
}

function inputOf(messages: readonly EngineMessage[], rows: readonly EngineMessage[]): AddressInput {
  return {
    address: cedar,
    messages,
    settled: true,
    owed: false,
    side: "to",
    archive: {
      counts: { any: 2, from: 1, to: 1 },
      archive: { state: "unavailable" },
      indexing: false,
      rows,
    },
  } as unknown as AddressInput;
}

const older = letter(
  "cedar-to-old",
  "2026-07-01T09:30:00.000Z",
  { name: "Maple", address: birch },
  "Invoice one",
  [{ name: "Elm", address: cedar }],
);

describe("typing over a long correspondence keeps the contact heading", () => {
  it("holds the newest name and stops re-reading it once the query changes", () => {
    const readName = vi.fn(() => "Pine");
    const pine = {
      get name() {
        return readName();
      },
      address: cedar,
    };
    const newest = letter("cedar-from-new", "2026-08-02T09:30:00.000Z", pine, "Invoice two");
    const messages = [newest];
    const rows = [older];
    const { result } = renderHook(() => useAddressList(inputOf(messages, rows)));
    expect(result.current.name).toBe("Pine");
    const afterMount = readName.mock.calls.length;
    act(() => result.current.setQuery("inv"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-to-old"]);
    act(() => result.current.setQuery("invoice"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-to-old"]);
    act(() => result.current.setQuery("nohit"));
    expect(result.current.list.rows).toHaveLength(0);
    expect(result.current.counts).toEqual({ all: 2, from: 1, to: 1 });
    expect(result.current.name).toBe("Pine");
    expect(readName).toHaveBeenCalledTimes(afterMount);
  });

  it("follows a newer archive row's name even while the filter hides it", () => {
    const from = { name: "Pine", address: cedar };
    const newest = letter("cedar-from-new", "2026-08-02T09:30:00.000Z", from, "Invoice two");
    const oak = letter(
      "cedar-to-oak",
      "2026-09-01T09:30:00.000Z",
      { name: "Maple", address: birch },
      "Invoice three",
      [{ name: "Oak", address: cedar }],
    );
    const messages = [newest];
    let rows: readonly EngineMessage[] = [older];
    const { result, rerender } = renderHook(() => useAddressList(inputOf(messages, rows)));
    act(() => result.current.setQuery("nohit"));
    expect(result.current.name).toBe("Pine");
    rows = [older, oak];
    rerender();
    expect(result.current.name).toBe("Oak");
    expect(result.current.list.rows).toHaveLength(0);
    act(() => result.current.setQuery(""));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-to-old", "cedar-to-oak"]);
  });
});
