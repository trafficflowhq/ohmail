/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the filter's body reads are measured. */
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

function letter(readBody: () => string): EngineMessage {
  return {
    id: "letter-one",
    subject: "Invoice",
    from: { name: "Nora", address: open },
    to: [],
    date: "2026-07-01T09:30:00.000Z",
    snippet: "",
    get body() {
      return readBody();
    },
  } as unknown as EngineMessage;
}

/* The body holds the umlaut word decomposed: a letter and a combining mark, so the plain spelling never matches it. */
const bodyText = "Cafe\u0301 paid";

describe("a contact search skips the body when the header words already match", () => {
  it("reads no body while every word sits in the subject or the sender", () => {
    const readBody = vi.fn(() => bodyText);
    const { result } = renderHook(() => useAddressList(inputOf([letter(readBody)])));
    act(() => result.current.setQuery("nora invoice"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["letter-one"]);
    expect(readBody).toHaveBeenCalledTimes(0);
  });

  it("reads the body once when a later word lives only there", () => {
    const readBody = vi.fn(() => bodyText);
    const { result } = renderHook(() => useAddressList(inputOf([letter(readBody)])));
    act(() => result.current.setQuery("nora invoice"));
    act(() => result.current.setQuery("invoice café paid"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["letter-one"]);
    expect(readBody).toHaveBeenCalledTimes(1);
  });
});
