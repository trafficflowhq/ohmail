/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAddressList, type AddressInput } from "../../src/address/model.js";

/* The place list only hands back its rows here; only the memo's matching is measured. */
vi.mock("../../src/place-list/place-list.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/place-list.js")>();
  return {
    ...actual,
    usePlaceList: (input: { rows: readonly EngineMessage[] }) => ({ rows: input.rows }),
  };
});

const cedar = "cedar@cedar.example";
const other = { name: "Another Sender", address: "another@another.example" };
const cedarPerson = { name: "Cedar", address: cedar };

/* An older row may lack a recipient list entirely; the fixture drops it the way an old row did. */
function letter(id: string, over: Partial<EngineMessage>): EngineMessage {
  const date = new Date(Date.UTC(2026, 7, 1, 9, 30)).toISOString();
  return {
    id,
    accountId: "a",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "letter",
    from: cedarPerson,
    to: [],
    cc: [],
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
    ...over,
  } as unknown as EngineMessage;
}

function inputOf(messages: readonly EngineMessage[], side?: AddressInput["side"]): AddressInput {
  return {
    address: cedar,
    messages,
    settled: true,
    owed: false,
    side,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

describe("a contact's letters work when an older row lacks a recipient list", () => {
  it("reads a sender-only letter whose cc was never written", () => {
    const bare = letter("cedar-one", {});
    Reflect.deleteProperty(bare, "cc");
    const { result } = renderHook(() => useAddressList(inputOf([bare])));
    expect(result.current.name).toBe("Cedar");
    expect(result.current.counts).toEqual({ all: 1, from: 1, to: 0 });
    act(() => result.current.setQuery("Cedar"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-one"]);
  });

  it("reads a letter whose to is missing and holds the contact only in cc", () => {
    const bare = letter("cedar-two", { from: other, cc: [cedarPerson] });
    Reflect.deleteProperty(bare, "to");
    const { result } = renderHook(() => useAddressList(inputOf([bare])));
    expect(result.current.name).toBe("Cedar");
    expect(result.current.counts).toEqual({ all: 1, from: 0, to: 1 });
  });

  it("counts a letter with the contact in both recipient arrays once", () => {
    const full = letter("cedar-three", { from: other, to: [cedarPerson], cc: [cedarPerson] });
    const { result } = renderHook(() => useAddressList(inputOf([full], "to")));
    expect(result.current.counts).toEqual({ all: 1, from: 0, to: 1 });
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-three"]);
  });
});
