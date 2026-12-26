/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The list's own machinery is beside the point here: only the counts are measured. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return {
    ...actual,
    usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }),
  };
});

const person = (address: string) => ({ name: null, address });

/** One letter as the engine hands it, from the few fields a case names. */
function letter(
  id: string,
  from: string,
  to: readonly string[] = [],
  cc: readonly string[] = [],
): EngineMessage {
  return {
    id,
    from: person(from),
    to: to.map(person),
    cc: cc.map(person),
  } as unknown as EngineMessage;
}

const cedar = "cedar@cedar.example";

/** A view whose archive pass is ready, over the given items and direction. */
function archiveOf(
  items: readonly EngineMessage[],
  direction: "any" | "from" | "to",
  counts: { any: number; from: number; to: number },
): AddressInput["archive"] {
  return {
    rows: [],
    items: [],
    counts,
    coverage: "complete",
    indexing: false,
    archive: { state: "ready", items, total: items.length, direction, importing: false },
  } as unknown as AddressInput["archive"];
}

function inputOf(messages: readonly EngineMessage[], archive: AddressInput["archive"]): AddressInput {
  return {
    address: cedar,
    messages,
    settled: true,
    owed: false,
    archive,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

describe("keeping both counts when the sender copied themselves", () => {
  it("counts from and to once each on a from answer", () => {
    const copy = letter("archived-copy", cedar, [cedar], [" Cedar@Cedar.example "]);
    const archive = { ...archiveOf([copy], "from", { any: 0, from: 0, to: 0 }), rows: [copy] };
    const { result } = renderHook(() => useAddressList({ ...inputOf([], archive), side: "from" }));
    expect(result.current.counts).toEqual({ all: 1, from: 1, to: 1 });
  });

  it("counts from and to once each on a to answer", () => {
    const copy = letter("archived-copy", cedar, [cedar], [" Cedar@Cedar.example "]);
    const archive = { ...archiveOf([copy], "to", { any: 0, from: 0, to: 0 }), rows: [copy] };
    const { result } = renderHook(() => useAddressList({ ...inputOf([], archive), side: "to" }));
    expect(result.current.counts).toEqual({ all: 1, from: 1, to: 1 });
  });

  it("keeps an unrelated recipient out of the to count", () => {
    const sent = letter("archived-sent", cedar, ["other@other.example"], []);
    const archive = { ...archiveOf([sent], "from", { any: 0, from: 0, to: 0 }), rows: [sent] };
    const { result } = renderHook(() => useAddressList({ ...inputOf([], archive), side: "from" }));
    expect(result.current.counts).toEqual({ all: 1, from: 1, to: 0 });
  });
});
