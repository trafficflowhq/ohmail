/** @vitest-environment jsdom */
/**
 * The room's name of a person must be the current mailbox name, even when a disabled older row for the same address
 * was listed after it. Red before the fix: the disabled row won when listed last.
 */
import { renderHook, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useRoomFill,
  factsStore,
  ownStore,
  resurfaceStore,
  wordStore,
  type Room,
} from "../../src/frame/room-store.js";

function roomOf(): Room {
  return {
    on: false,
    whose: "none",
    seam: { current: null },
    own: ownStore(),
    words: wordStore(),
    resurface: resurfaceStore(),
    facts: factsStore(),
  };
}

const SEAM = {} as never;

function fill(room: Room, rows: readonly unknown[]) {
  const fixture = { seam: SEAM, rows } as unknown as Parameters<typeof useRoomFill>[1];
  renderHook(() => useRoomFill(room, fixture));
  return room.words.get().nameOf;
}

const ADDRESS = "someone@synthetic.example.invalid";

afterEach(cleanup);

describe("useRoomFill nameOf", () => {
  it("says the current name when a disabled older row follows it, in either order", () => {
    const live = { id: "live", address: ADDRESS, status: "connected", displayName: " Now " };
    const old = { id: "old", address: ADDRESS, status: "disabled", displayName: "Before" };
    for (const rows of [
      [live, old],
      [old, live],
    ]) {
      const room = roomOf();
      const nameOf = fill(room, rows);
      expect(nameOf(ADDRESS.toUpperCase())).toBe("Now");
      expect(room.words.get().statusOf("old")).toBe("disabled");
    }
  });

  it("says nothing when the current name is blank", () => {
    const room = roomOf();
    const nameOf = fill(room, [
      { id: "live", address: ADDRESS, status: "connected", displayName: " Now " },
      { id: "old", address: ADDRESS, status: "disabled", displayName: "Before" },
    ]);
    expect(nameOf(ADDRESS)).toBe("Now");
    const blanked = fill(room, [{ id: "live", address: ADDRESS, status: "connected", displayName: "  " }]);
    expect(blanked(ADDRESS)).toBe(null);
  });

  it("keeps the historical name when only the disabled row remains", () => {
    const room = roomOf();
    const nameOf = fill(room, [{ id: "old", address: ADDRESS, status: "disabled", displayName: "Before" }]);
    expect(nameOf(ADDRESS)).toBe("Before");
    expect(room.words.get().statusOf("old")).toBe("disabled");
  });
});
