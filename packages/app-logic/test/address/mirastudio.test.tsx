/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the filter's header words are under test. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return { ...actual, usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }) };
});

const open = "lee@example.org";

type Person = { name: string; address: string };

function row(id: string, subject: string, authors?: Person[]): EngineMessage {
  const from: Person = { name: "Lee", address: open };
  return {
    id,
    subject,
    from,
    to: [],
    cc: [],
    snippet: "",
    date: "2026-08-20T09:00:00Z",
    ...(authors === undefined ? {} : { authors }),
  } as unknown as EngineMessage;
}

function inputOf(messages: readonly EngineMessage[]): AddressInput {
  return {
    address: open,
    messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

const joint = row("joint", "Studio", [
  { name: "Lee", address: open },
  { name: "Mira", address: "mira@example.org" },
]);
const solo = row("solo", "Report");
const input = inputOf([joint, solo]);

describe("a contact's mail finds a joint letter by its second author", () => {
  it("answers the coauthor's name and address with the joint letter", () => {
    const { result } = renderHook(() => useAddressList(input));
    act(() => result.current.setQuery("Mira"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["joint"]);
    act(() => result.current.setQuery("mira@example.org"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["joint"]);
  });

  it("keeps answering the sender and subject with the joint letter and still filters", () => {
    const { result } = renderHook(() => useAddressList(input));
    act(() => result.current.setQuery("Lee Studio"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["joint"]);
  });
});
