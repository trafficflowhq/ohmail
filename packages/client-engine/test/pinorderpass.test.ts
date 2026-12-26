import type { EngineMessage, MessageStateDTO } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import { resurfacedThreads } from "../src/selectors.js";
import type { EntityReader } from "../src/store.js";

/**
 * THE SORT RANKS BY THE FOLD'S PIN MOMENT AND ITS ARRIVALS — times the fold already carries as
 * numbers. The old comparator re-read the pin text on every comparison; this counts those reads.
 * Three INBOX letters, one per thread, on the first Sunday of November 2026 UTC: two letters
 * resurface at ten, the third arrives at eleven with a nine-o'clock pin.
 */

const DAY = "2026-11-01";
const at = (hhmm: string): string => `${DAY}T${hhmm}:00.000Z`;
const pinShared = "2026-11-01T10:00:00.000Z";
const pinSingle = "2026-11-01T09:00:00.000Z";
const pinStrings = new Set([pinShared, pinSingle]);

function mkMsg(p: Partial<EngineMessage> & { id: string }): EngineMessage {
  return {
    accountId: "a", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `s-${p.id}`, from: { name: "N", address: "n@example.invalid" },
    to: [], cc: [], date: at("08:00"), arrivedAt: at("08:00"),
    folder: "INBOX", snippet: "", unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: at("08:00"),
    ...p,
  } as EngineMessage;
}

const stateOf = (messageId: string, setAt: string): MessageStateDTO => ({
  messageId,
  state: "resurfaced" as MessageStateDTO["state"],
  bubbleUpAt: null,
  setAt,
  updatedAt: setAt,
});

/** A hand-built reader over message and message_state only — no duplicate triage on the rows. */
function readerOf(byType: Record<string, unknown[]>): EntityReader {
  return {
    list: <T,>(type: string) => (byType[type] ?? []) as T[],
    get: <T,>(type: string, id: string) =>
      (byType[type] ?? []).find((e) => (e as { id?: string }).id === id) as T | undefined,
    entries: <T,>(type: string) => (byType[type] ?? []).map((entity, i) => ({
      id: (entity as { id?: string }).id ?? String(i), entity: entity as T, seq: i,
    })),
    version: () => 1,
  } as unknown as EntityReader;
}

function worldOf(): EntityReader {
  const msgs = [
    mkMsg({ id: "a", threadId: "A" }),
    mkMsg({ id: "b", threadId: "B" }),
    mkMsg({ id: "c", threadId: "C", date: at("11:00"), arrivedAt: at("11:00"), updatedAt: at("11:00") }),
  ];
  const claims = [stateOf("a", pinShared), stateOf("b", pinShared), stateOf("c", pinSingle)];
  return readerOf({ message: msgs, message_state: claims });
}

describe("the resurfaced sort reads each pin once", () => {
  it("parses each pin string once per letter, not once per comparison", () => {
    const reader = worldOf();
    const spy = vi.spyOn(Date, "parse");
    try {
      const rows = resurfacedThreads(reader);
      resurfacedThreads(reader);
      const pins = spy.mock.calls.filter(([text]) => typeof text === "string" && pinStrings.has(text));
      expect(pins).toHaveLength(3);
      expect(rows).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });

  it("arrival outranks an earlier pin, tied ranks fall to the descending key, second read is cached", () => {
    const reader = worldOf();
    const rows = resurfacedThreads(reader);
    expect(rows.map((r) => r.key)).toEqual(["C", "B", "A"]);
    expect(resurfacedThreads(reader)).toBe(rows);
  });
});