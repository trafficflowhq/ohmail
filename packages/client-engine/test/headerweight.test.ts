import { describe, expect, it } from "vitest";
import { addressBook, type EntityReader } from "../src/address-book.js";

/**
 * One letter ranks a contact once, however many headers repeat the address.
 * A sender copied on themselves must not out-count a correspondent of two
 * letters: the count is letters, not header appearances.
 */

function readerOf(messages: unknown[], drafts: unknown[] = []): EntityReader {
  return {
    get: () => undefined,
    list: <T,>(type: string): T[] =>
      (type === "message" ? messages : type === "draft" ? drafts : []) as T[],
    entries: () => [],
  } as unknown as EntityReader;
}

const msg = (over: Record<string, unknown>): Record<string, unknown> => ({
  id: "m", folder: "INBOX", to: [], cc: [], date: "2026-07-01T00:00:00.000Z", authVerdict: "pass", ...over,
});

const who = (address: string, name: string | null = null) => ({ address, name });

describe("one letter ranks an address once", () => {
  it("counts a sender copied on their own letter once, below the correspondent of two", () => {
    const book = addressBook(readerOf([
      msg({
        id: "one",
        from: who("z@example.invalid", "Zed"),
        to: [who("Z@example.invalid", "Zed Again")],
        cc: [who("z@example.invalid", "zed")],
      }),
      msg({ id: "two", from: who("a@example.invalid", "Ay") }),
      msg({ id: "three", from: who("a@example.invalid", "Ay") }),
    ]));
    expect(book.map((e) => [e.address.split("@")[0], e.count])).toEqual([
      ["a", 2],
      ["z", 1],
    ]);
    expect(book.find((e) => e.address === "z@example.invalid")!.name).toBe("Zed");
  });

  it("counts a recipient named in To and Cc of one sent draft once", () => {
    const draft = {
      id: "d", status: "sent", updatedAt: "2026-07-02T00:00:00.000Z",
      to: [who("guest@example.invalid", "Guest")], cc: [who("guest@example.invalid")],
    };
    const reader = { ...readerOf([]), list: (kind: string) => (kind === "draft" ? [draft] : []) };
    expect(addressBook(reader as unknown as Parameters<typeof addressBook>[0]).map((e) => e.count)).toEqual([1]);
  });

  it("counts a recipient of two letters twice, with no name from a received letter", () => {
    const book = addressBook(readerOf([
      msg({
        id: "one",
        from: who("other@example.invalid"),
        to: [who("copied@example.invalid", "First")],
        cc: [who("COPIED@example.invalid", "Second")],
      }),
      msg({ id: "two", from: who("other@example.invalid"), cc: [who("copied@example.invalid", "Third")] }),
    ]));
    const entry = book.find((e) => e.address === "copied@example.invalid")!;
    expect(entry.count).toBe(2);
    expect(entry.name).toBe("");
  });
});
