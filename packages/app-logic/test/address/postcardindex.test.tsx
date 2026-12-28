/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the subject getter calls are measured. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return { ...actual, usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }) };
});

const open = "nora@b.invalid";

function inputOf(rows: readonly EngineMessage[]): AddressInput {
  return {
    address: open,
    messages: [],
    settled: true,
    owed: false,
    archive: {
      counts: { any: 1, from: 1, to: 0 },
      archive: { state: "searching" },
      indexing: false,
      rows,
    },
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

/* The acute stays decomposed: a letter and a combining mark, so only the composed key finds it. */
const cafeSubject = "Project Cafe\u0301";

function row(id: string, subject: string, count: () => void): EngineMessage {
  return {
    id,
    from: { name: "Nora", address: open },
    to: [],
    date: "2026-07-01T09:30:00.000Z",
    snippet: "",
    body: "paid",
    get subject() {
      count();
      return subject;
    },
  } as unknown as EngineMessage;
}

describe("a contact search reads the header words once per set of letters", () => {
  it("reads no subject again while only the query changes", () => {
    const countA = vi.fn();
    const countB = vi.fn();
    const a = row("a", cafeSubject, countA);
    const b = row("b", "Project Berlin", countB);
    const rows = [a, b];
    const { result } = renderHook(() => useAddressList(inputOf(rows)));
    act(() => result.current.setQuery("proj"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
    countA.mockClear();
    countB.mockClear();
    act(() => result.current.setQuery("project"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
    act(() => result.current.setQuery("project café"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a"]);
    expect(countA).toHaveBeenCalledTimes(0);
    expect(countB).toHaveBeenCalledTimes(0);
  });

  it("reads the subject again when the rows themselves change", () => {
    const countB = vi.fn();
    const a = row("a", cafeSubject, vi.fn());
    const b = row("b", "Project Berlin", countB);
    const receipt = row("b", "Receipt", countB);
    const { result, rerender } = renderHook(
      (rows: readonly EngineMessage[]) => useAddressList(inputOf(rows)),
      { initialProps: [a, b] },
    );
    act(() => result.current.setQuery("paid"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
    rerender([a, receipt]);
    act(() => result.current.setQuery("project"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a"]);
    act(() => result.current.setQuery(""));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["a", "b"]);
  });
});
