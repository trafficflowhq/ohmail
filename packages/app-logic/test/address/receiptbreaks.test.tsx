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
const softHyphen = String.fromCharCode(173);
const zeroWidthSpace = String.fromCharCode(8203);

function letter(subject: string, body: string, id: string, day: number): EngineMessage {
  const date = new Date(Date.UTC(2026, 11, day, 12)).toISOString();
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
    body,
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

const brokenSubject = `Rech${softHyphen}nung Kurs`;
const brokenBody = `Zü${zeroWidthSpace}rich`;

function withBothRows() {
  return [letter(brokenSubject, brokenBody, "1", 2), letter("Rechnung", "", "2", 1)];
}

describe("a contact's search answers a word with invisible breaks", () => {
  it("finds both rows for the plain spelling and for the pasted one", () => {
    const { result } = renderHook(() => useAddressList(inputOf(withBothRows())));
    act(() => result.current.setQuery("Rechnung"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["1", "2"]);
    act(() => result.current.setQuery(`Rech${softHyphen}nung`));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["1", "2"]);
  });

  it("finds the row through the broken body and keeps accent sensitivity", () => {
    const { result } = renderHook(() => useAddressList(inputOf(withBothRows())));
    act(() => result.current.setQuery("Kurs Zürich"));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["1"]);
    act(() => result.current.setQuery("Kurs Zurich"));
    expect(result.current.list.rows).toHaveLength(0);
  });
});
