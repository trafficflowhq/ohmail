/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the participant-text memo is measured. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return { ...actual, usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }) };
});

const open = "s@b.invalid";
const other = "r@b.invalid";

function letter(id: string, to: readonly { name: string; address: string }[] | undefined): EngineMessage {
  const date = "2026-07-01T09:30:00.000Z";
  return {
    id,
    subject: "Invoice",
    from: { name: "Nora", address: open },
    ...(to === undefined ? {} : { to }),
    date,
    snippet: "",
    body: "",
  } as unknown as EngineMessage;
}

function inputOf(rows: readonly EngineMessage[]): AddressInput {
  return {
    address: open,
    messages: [],
    settled: true,
    owed: false,
    archive: {
      counts: { any: 2, from: 2, to: 0 },
      archive: { state: "searching" },
      indexing: false,
      rows,
    },
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

describe("typing over an address's letters reuses each row's participant words", () => {
  it("reads a recipient's name once across every keystroke of the query", () => {
    const readName = vi.fn(() => "Emma");
    const rows = [
      letter("a", [
        {
          get name() {
            return readName();
          },
          address: other,
        },
      ]),
      letter("b", undefined),
    ];
    const { result } = renderHook(({ rows: shown }) => useAddressList(inputOf(shown)), {
      initialProps: { rows },
    });
    expect(readName).toHaveBeenCalledTimes(0);
    act(() => result.current.setQuery("em"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a"]);
    act(() => result.current.setQuery("emma invoice"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a"]);
    expect(readName).toHaveBeenCalledTimes(1);
  });

  it("reads them again when the archive's rows change", () => {
    const emma = { name: "Emma", address: other };
    const nora = { name: "Nora", address: other };
    const before = [letter("a", [emma]), letter("b", undefined)];
    const { result, rerender } = renderHook(({ rows: shown }) => useAddressList(inputOf(shown)), {
      initialProps: { rows: before },
    });
    act(() => result.current.setQuery("emma"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a"]);
    rerender({ rows: [letter("a", [nora]), letter("b", undefined)] });
    expect(result.current.list.rows).toHaveLength(0);
    act(() => result.current.setQuery("invoice"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
  });
});
