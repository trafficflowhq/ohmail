import { describe, expect, it, vi } from "vitest";
import { OverlayReader } from "../src/engine/overlay-reader.js";
import type { MutationEffect } from "../src/mutations.js";
import { MemoryMirrorStore } from "../src/store.js";

const type = "message";
const updatedAt = "2026-01-01T00:00:00Z";

describe("optimistic message reads", () => {
  it("shares the merge while returning independent lists in mailbox order", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges(["recent", "removed", "older"].map((id, i) => ({
      type, id, op: "create", seq: i + 1, updatedAt, entity: id,
    })));
    const entries = vi.spyOn(store, "entries");
    const overlays = new Map<string, MutationEffect[]>([["action", [
      { type, id: "recent", entity: "read" },
      { type, id: "removed", entity: null },
      { type, id: "new", entity: "new" },
    ]]]);
    let revision = 1;
    const reader = new OverlayReader(store, overlays, () => revision);

    expect(reader.list(type).reverse()).toEqual(["new", "older", "read"]);
    const first = reader.entries(type);
    expect(first).toEqual([
      { id: "recent", entity: "read", seq: 1 },
      { id: "older", entity: "older", seq: 3 },
      { id: "new", entity: "new", seq: 0 },
    ]);
    first[0]!.seq = 99;
    expect(reader.entries(type)[0]?.seq).toBe(1);
    expect(entries).toHaveBeenCalledTimes(1);

    await store.applyChanges([{ type, id: "older", op: "delete", seq: 4, updatedAt }]);
    expect(reader.list(type)).toEqual(["read", "new"]);
    overlays.set("action", [{ type, id: "recent", entity: "moved" }]);
    // Reads during a durable write can see replaced effects before the next publish.
    expect(reader.list(type)).toEqual(["moved", "removed"]);
    revision++;
    overlays.clear();
    expect(reader.list(type)).toEqual(["recent", "removed"]);
  });

  it("holds one state for a letter, whatever id its rows have, in the list and record by record", async () => {
    const said = (state: string) => ({ messageId: "letter", state, bubbleUpAt: null, setAt: null, updatedAt });
    const store = new MemoryMirrorStore();
    await store.load();
    const overlays = new Map<string, MutationEffect[]>();
    const kept = new Map<string, { effects: MutationEffect[] }>();
    let revision = 1;
    const reader = new OverlayReader(store, overlays, () => revision, kept);
    const states = () => reader.entries<{ state: string }>("message_state").map(({ id, entity }) => [id, entity.state]);
    const each = () => ["letter", "row"].flatMap((id) => {
      const one = reader.get<{ state: string }>("message_state", id);
      return one === undefined ? [] : [[id, one.state]];
    });
    const both = (rows: string[][]) => { revision++; expect([states(), each()]).toEqual([rows, rows]); };

    // Put off before the feed brought a row; then the row comes under the server's own id.
    overlays.set("later", [{ type: "message_state", id: "letter", entity: said("reply_later") }]);
    both([["letter", "reply_later"]]);
    await store.applyChanges([{
      type: "message_state", id: "row", op: "create", seq: 1, updatedAt, entity: said("resurfaced"),
    }]);
    both([["letter", "reply_later"]]);
    // A newer act speaks of the same letter under the server's id.
    overlays.set("read", [{ type: "message_state", id: "row", entity: said("none") }]);
    both([["row", "none"]]);
    // The same with the first one kept past its answer.
    kept.set("later", { effects: overlays.get("later")! });
    overlays.delete("later");
    both([["row", "none"]]);
    // Taken back under the letter's id: nothing is left of it, until the acts are over and the row speaks again.
    overlays.clear();
    overlays.set("back", [{ type: "message_state", id: "letter", entity: null }]);
    both([]);
    kept.clear();
    both([]);
    overlays.clear();
    both([["row", "resurfaced"]]);
  });
});
