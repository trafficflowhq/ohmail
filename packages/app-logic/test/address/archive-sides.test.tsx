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

describe("counting the archived letters beside the device", () => {
  it("splits a ready any answer into from and to, whatever the case and padding", () => {
    const fromThem = letter("archived-one", cedar);
    const toThem = letter("archived-two", "other@other.example", [], [" CEDAR@Cedar.Example "]);
    const { result } = renderHook(() =>
      useAddressList(inputOf([], archiveOf([fromThem, toThem], "any", { any: 0, from: 0, to: 0 }))),
    );
    expect(result.current.counts).toEqual({ all: 2, from: 1, to: 1 });
  });

  it("counts a self-copy on both sides once, skips device rows, and keeps the direction rule", () => {
    const device = letter("device-one", cedar);
    const selfCopy = letter("archived-self", cedar, [cedar], [" Cedar@Cedar.example "]);
    const { result } = renderHook(() =>
      useAddressList(inputOf([device], archiveOf([device, selfCopy], "any", { any: 1, from: 1, to: 0 }))),
    );
    expect(result.current.counts).toEqual({ all: 2, from: 2, to: 1 });

    const sent = letter("archived-sent", cedar);
    const { result: narrowed } = renderHook(() =>
      useAddressList(inputOf([device], archiveOf([sent], "from", { any: 1, from: 1, to: 0 }))),
    );
    expect(narrowed.current.counts).toEqual({ all: 2, from: 2, to: 0 });
  });
});
