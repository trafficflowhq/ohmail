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

/* The same word in its composed (one code point per letter) and decomposed (u plus a combining mark) spellings. */
const composed = "Grüße";
const decomposed = "Grüße";
const cedar = "cedar@cedar.example";

function letter(subject: string, id: string): EngineMessage {
  const date = new Date(Date.UTC(2026, 7, 1, 9, 30)).toISOString();
  return {
    id,
    accountId: "a",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject,
    from: { name: "cedar", address: cedar },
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
  } as unknown as EngineMessage;
}

function inputOf(messages: readonly EngineMessage[]): AddressInput {
  return {
    address: cedar,
    messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

describe("a contact's search finds an umlaut in either encoding", () => {
  it("finds the letter when the subject and the query spell the word differently", () => {
    const { result } = renderHook(() => useAddressList(inputOf([letter(composed, "cedar-one")])));
    act(() => result.current.setQuery(decomposed));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-one"]);
  });

  it("finds it the other way round too", () => {
    const { result } = renderHook(() => useAddressList(inputOf([letter(decomposed, "cedar-two")])));
    act(() => result.current.setQuery(composed));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-two"]);
  });

  it("still gives no rows when the query lacks the umlaut", () => {
    const { result } = renderHook(() => useAddressList(inputOf([letter(composed, "cedar-three")])));
    act(() => result.current.setQuery("Gruße"));
    expect(result.current.list.rows).toHaveLength(0);
  });

  it("still finds the plain letters of a word whose mark stands apart", () => {
    const { result } = renderHook(() => useAddressList(inputOf([letter("Cafe\u0301", "cedar-four")])));
    act(() => result.current.setQuery("cafe"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["cedar-four"]);
  });
});
