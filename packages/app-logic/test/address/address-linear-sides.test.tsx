/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput, type AddressSide } from "../../src/address/model.js";

/* The list's own machinery is beside the point here: the memo is measured, and the place only hands back its rows. */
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
  date: string,
  from: string,
  to: readonly string[] = [],
  cc: readonly string[] = [],
): EngineMessage {
  return {
    id,
    accountId: "a",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: id,
    from: person(from),
    to: to.map(person),
    cc: cc.map(person),
    date,
    folder: "INBOX",
    snippet: "",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: date,
  } as unknown as EngineMessage;
}

/** A date built, never written, so the order is fixed without a literal. */
const iso = (day: number, hour: number): string => new Date(Date.UTC(2026, 7, day, hour, 30)).toISOString();

function inputOf(messages: readonly EngineMessage[], overrides: Partial<AddressInput> = {}): AddressInput {
  return {
    address: "cedar@cedar.example",
    messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
    ...overrides,
  } as unknown as AddressInput;
}

describe("an address opens all its mail in one pass", () => {
  it("counts a thousand incoming letters without scanning side arrays per message", () => {
    const messages = Array.from({ length: 1000 }, (_, i) =>
      letter(`cedar-in-${i}`, new Date(Date.UTC(2026, 7, 1, i % 24)).toISOString(), "cedar@cedar.example"),
    );
    const fixtures = new Set(messages);
    const original = Array.prototype.includes;
    let slots = 0;
    const watched = function (this: unknown[], ...searched: unknown[]): boolean {
      const first = this[0];
      const known = (value: unknown): boolean => value !== undefined && fixtures.has(value);
      if (known(first) && known(searched[0])) slots += this.length;
      return Reflect.apply(original, this, searched);
    };
    Array.prototype.includes = watched as unknown as typeof Array.prototype.includes;
    try {
      const { result } = renderHook(() => useAddressList(inputOf(messages)));
      expect(result.current.counts).toEqual({ all: 1000, from: 1000, to: 0 });
      expect(slots).toBeLessThanOrEqual(2000);
    } finally {
      Array.prototype.includes = original;
    }
  });

  it("keeps all, from them and to them newest first from unordered letters, whatever the case and padding", () => {
    const cedar = "cedar@cedar.example";
    const incoming = letter("cedar-incoming", iso(2, 9), " Cedar@Cedar.Example ");
    const outgoing = letter(
      "cedar-outgoing",
      iso(2, 7),
      "someone@other.example",
      ["me@mine.example"],
      [" cedar@cedar.example"],
    );
    const bothSides = letter("cedar-both", iso(2, 8), cedar, [" CEDAR@cedar.example "]);
    const unrelated = letter("other-only", iso(2, 10), "  Nobody@Else.Example  ");
    const messages = [bothSides, outgoing, unrelated, incoming];
    const choose = vi.fn();
    const { result, rerender } = renderHook(
      ({ side }: { side: AddressSide }) => useAddressList(inputOf(messages, { side, choose })),
      { initialProps: { side: "all" as AddressSide } },
    );
    expect(result.current.counts).toEqual({ all: 3, from: 2, to: 2 });
    expect(result.current.list.rows.map((m) => m.id)).toEqual([
      "cedar-incoming",
      "cedar-both",
      "cedar-outgoing",
    ]);
    act(() => {
      result.current.choose("from");
      rerender({ side: "from" });
    });
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-incoming", "cedar-both"]);
    act(() => {
      result.current.choose("to");
      rerender({ side: "to" });
    });
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-both", "cedar-outgoing"]);
  });
});
