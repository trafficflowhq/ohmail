/** @vitest-environment jsdom */
import type { EngineMessage, OhmailEngine } from "@ohmail/client-engine";
import { SearchIndex } from "@ohmail/client-engine";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_NARROWING } from "../../src/search/question.js";
import { useResultSlots } from "../../src/search/slots.js";

vi.mock("../../src/search/store-pass.js", () => ({
  useStorePass: () => ({
    ready: null,
    walker: { atEnd: () => true, atBound: () => false },
    askedText: { current: null },
    available: false,
    passState: "unavailable",
    cause: null,
  }),
}));

const index = new SearchIndex();
for (let i = 0; i <= 50; i++) {
  index.add({
    id: `m${i}`,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "invoice",
    from: { name: null, address: "someone@example.test" },
    to: [],
    cc: [],
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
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
    labels: i === 0 ? ["work"] : [],
    remoteContent: "none",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as EngineMessage);
}

const engine = {
  serverSearchAvailable: () => false,
  search: index.search.bind(index),
  subscribe: () => () => {},
  placementStamp: () => 0,
  searchIndexRevision: () => 0,
  read: () => ({ stampExcept: () => 1 }),
  warmSearchIndex: () => Promise.resolve(),
} as unknown as OhmailEngine;

type Pressed = Parameters<typeof useResultSlots>[3];

it("finds the tagged invoice past the device's limit and lets it go when the tag lifts", () => {
  let pressed: Pressed = [{ group: "tag", label: "Work", raw: "work" }];
  const { result, rerender } = renderHook(() =>
    useResultSlots({ engine }, "invoice", "relevance", pressed, {
      narrowing: NO_NARROWING,
      storeFilters: undefined,
      isNarrowed: false,
    } as Parameters<typeof useResultSlots>[4]),
  );
  expect(result.current.found).toBe(1);
  expect(result.current.paint.shown.map((hit) => hit.message.id)).toEqual(["m0"]);

  pressed = [];
  rerender();
  expect(result.current.found).toBe(50);
  expect(result.current.paint.shown.some((hit) => hit.message.id === "m0")).toBe(false);

  pressed = [{ group: "tag", label: "Work", raw: "work" }];
  rerender();
  expect(result.current.paint.shown.map((hit) => hit.message.id)).toEqual(["m0"]);
});
