/** @vitest-environment jsdom */
/**
 * The room's name of a person says nothing when the alias itself draws no visible character, so the card falls
 * back to the address instead of showing a blank heading. Red before the fix: an invisible alias arrives as a
 * non-null name.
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

describe("useRoomFill nameOf visible alias", () => {
  it("says nothing when the connected alias draws no visible character", () => {
    for (const alias of ["​", "­"]) {
      const room = roomOf();
      const nameOf = fill(room, [
        { id: "live", address: ADDRESS, status: "connected", displayName: alias },
        { id: "old", address: ADDRESS, status: "disabled", displayName: "Before" },
      ]);
      expect(nameOf(ADDRESS)).toBe(null);
    }
  });

  it("keeps the trimmed visible alias whatever the case of the address", () => {
    const room = roomOf();
    const nameOf = fill(room, [
      { id: "live", address: ADDRESS, status: "connected", displayName: " Anna " },
      { id: "old", address: ADDRESS, status: "disabled", displayName: "Before" },
    ]);
    expect(nameOf(ADDRESS.toUpperCase())).toBe("Anna");
  });
});
