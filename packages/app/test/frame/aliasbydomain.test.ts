/** @vitest-environment jsdom */
/**
 * A disabled row whose domain is written in the other spelling (punycode vs Unicode) names the same contact, so a
 * connected row must still win, and its name must be found from either spelling.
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

const UNICODE = "sam@bücher.example";
const PUNYCODE = "sam@xn--bcher-kva.example";

function liveRow(displayName: string) {
  return { id: "live", address: UNICODE, status: "connected", displayName, addressIsOwn: true };
}
const disabledRow = {
  id: "old",
  address: PUNYCODE,
  status: "disabled",
  displayName: "Old",
  addressIsOwn: true,
};

afterEach(cleanup);

describe("useRoomFill nameOf across the two domain spellings", () => {
  it("says the connected name from the Unicode spelling, and nothing when it is blank", () => {
    const nameOf = fill(roomOf(), [liveRow("Current"), disabledRow]);
    expect(nameOf(UNICODE)).toBe("Current");
    const blanked = fill(roomOf(), [liveRow("  "), disabledRow]);
    expect(blanked(UNICODE)).toBe(null);
  });

  it("keeps the disabled row's name when it is the only row", () => {
    const nameOf = fill(roomOf(), [disabledRow]);
    expect(nameOf(UNICODE)).toBe("Old");
  });
});
