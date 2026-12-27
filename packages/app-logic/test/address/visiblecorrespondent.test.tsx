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

/* The wire spelling and the spelling the contact's top shows. */
const encoded = "post@xn--mller-kva.example";
const shown = "post@müller.example";
const deskEncoded = "desk@xn--bcher-kva.example";
const deskShown = "desk@bücher.example";

function letter(subject: string, id: string, cc?: { readonly name: null; readonly address: string }) {
  const date = new Date(Date.UTC(2026, 7, 1, 9, 30)).toISOString();
  return {
    id,
    accountId: "a",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject,
    from: { name: null, address: encoded },
    ...(cc ? { cc: [{ name: null, address: cc.address }] } : {}),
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
    address: encoded,
    messages,
    settled: true,
    owed: false,
    placeOf: () => "Ohbox",
    stamp: (text: string) => text,
    back: null,
  } as unknown as AddressInput;
}

describe("a contact's search finds the address as its top shows it", () => {
  it.each([
    [shown, ["post-one"]],
    ["rent müller", ["post-one"]],
    [encoded, ["post-one"]],
  ])("finds the rent letter for the query %s", (query, expected) => {
    const { result } = renderHook(() => useAddressList(inputOf([letter("Rent", "post-one")])));
    act(() => result.current.setQuery(query));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(expected);
  });

  it("finds the desk letter by the Cc's shown address", () => {
    const { result } = renderHook(() =>
      useAddressList(inputOf([letter("Map", "desk-two", { name: null, address: deskEncoded })])),
    );
    act(() => result.current.setQuery(`${deskShown} map`));
    expect(result.current.list.rows.map((m) => m.id)).toEqual(["desk-two"]);
  });

  it("gives no hit when one of the words is not there", () => {
    const { result } = renderHook(() =>
      useAddressList(inputOf([letter("Map", "desk-two", { name: null, address: deskEncoded })])),
    );
    act(() => result.current.setQuery(`${deskShown} rent`));
    expect(result.current.list.rows).toHaveLength(0);
  });
});
