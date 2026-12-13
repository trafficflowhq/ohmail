/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAddressView } from "../../src/address/archive.js";
import { MemoryMirrorStore, OhmailEngine } from "@ohmail/client-engine";

it("shows device rows when a cold address index finishes without a mirror change", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const address = "sender@example.invalid";
  const updatedAt = new Date(0).toISOString();
  await store.applyChanges(
    Array.from({ length: 700 }, (_, i) => {
      const id = String(i);
      const from = { name: null, address: i % 8 === 0 ? address : "other@example.invalid" };
      const entity = {
        id,
        accountId: "account",
        mailboxId: "mailbox",
        folder: "INBOX",
        from,
        to: [],
        cc: [],
        subject: "Schedule",
        snippet: "",
        date: updatedAt,
        updatedAt,
      };
      return { type: "message" as const, op: "create" as const, id, seq: i + 1, updatedAt, entity };
    }),
  );
  const engine = new OhmailEngine({
    store,
    adapter: { sync: vi.fn(), mutate: vi.fn(), fetchBody: vi.fn(), withdrawSend: vi.fn() },
  });
  const { result, unmount } = renderHook(() => useAddressView({ engine, address, version: 1 }));
  expect(result.current.indexing).toBe(true);
  expect(result.current.items).toHaveLength(0);

  await act(async () => {
    await engine.warmSearchIndex();
  });
  expect(engine.messagesWith(address).items).toHaveLength(88);
  expect(result.current.indexing).toBe(false);
  expect(result.current.items).toHaveLength(88);
  expect(result.current.counts.any).toBe(88);
  unmount();
});
