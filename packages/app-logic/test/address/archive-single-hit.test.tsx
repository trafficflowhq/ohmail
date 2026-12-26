/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useAddressView } from "../../src/address/archive.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";

const address = "older@example.invalid";

function letter(id: string, subject: string): EngineMessage {
  const stamp = new Date(0).toISOString();
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: null,
    messageIdHeader: null,
    subject,
    from: { name: null, address },
    to: [{ name: null, address: "kept@example.invalid" }],
    cc: [],
    date: stamp,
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
    updatedAt: stamp,
  };
}

const deviceMessage = letter("a", "Mirror");
const deviceResult = {
  items: [{ message: deviceMessage, score: 0, matches: [] }],
  counts: { any: 1, from: 1, to: 0 },
  indexing: false,
};

function engineHolding(items: EngineMessage[], total: number): OhmailEngine {
  return {
    subscribe: () => () => {},
    searchIndexRevision: () => 0,
    drainsCompleted: () => 0,
    serverAddressSearchAvailable: () => true,
    messagesWith: () => deviceResult,
    searchAddressServer: () =>
      Promise.resolve({ state: "ready" as const, items, total, direction: "any" as const }),
  } as unknown as OhmailEngine;
}

it("lists a letter the archive repeats only once, the first occurrence wins", async () => {
  const engine = engineHolding([deviceMessage, letter("b", "First"), letter("b", "Second")], 2);
  const { result, unmount } = renderHook(() =>
    useAddressView({ engine, address, version: 1, direction: "any" }),
  );
  await act(async () => {});
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["a", "b"]);
  expect(result.current.items.map((row) => row.archiveOnly)).toEqual([false, true]);
  expect(result.current.items[1]?.hit.message.subject).toBe("First");
  unmount();
});

it("keeps every distinct archive letter and the device's own row object", async () => {
  const engine = engineHolding([deviceMessage, letter("b", "Second"), letter("c", "Third")], 3);
  const { result, unmount } = renderHook(() =>
    useAddressView({ engine, address, version: 1, direction: "any" }),
  );
  await act(async () => {});
  expect(result.current.items.map((row) => row.hit.message.id)).toEqual(["a", "b", "c"]);
  expect(result.current.items[0]?.hit.message).toBe(deviceMessage);
  unmount();
});
