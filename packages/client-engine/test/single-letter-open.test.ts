import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, ownFaceOfRow, rowOpenTarget } from "@ohmail/client-engine";
import { message } from "./placement-parity/matrix.js";

it("opens a standalone letter without listing the mailbox for a reply", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const letter = message("one", "Lunch");
  const pair = { ...message("two", "Question"), threadId: "pair" };
  await store.applyChanges(
    [letter, pair].map((entity, seq) => ({
      type: "message" as const,
      op: "create" as const,
      id: entity.id,
      entity,
      seq: seq + 1,
      updatedAt: entity.updatedAt,
    })),
  );
  const lists = vi.spyOn(store, "list");
  expect(ownFaceOfRow(store, letter)).toBeNull();
  expect(rowOpenTarget(store, letter)).toBe(letter);
  expect(lists).not.toHaveBeenCalled();
  expect(rowOpenTarget(store, pair)).toBe(pair);
  expect(lists).toHaveBeenCalledWith("message");
});
