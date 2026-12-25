/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useWalkedSquares, type WalkedSquares } from "../../src/ohbox/walked-row.js";
import { createThreadWalkChannel } from "../../src/reading/thread-walk-channel.js";
import { act, msg } from "./harness.js";

/*
 * THE WALKED ROW'S SQUARES AGAINST UNRELATED CONVERSATIONS: a row of its own members asks the walk's ids against
 * a set held for that members array, never by rescanning the row's members for every message of the walk.
 */

type Row = { members: readonly EngineMessage[]; openTarget: EngineMessage };

let root: Root | null = null;
afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
});

const letters = Array.from({ length: 64 }, (_, i) => msg({ id: `n${i}` }));

function countingMembers() {
  let reads = 0;
  const members: EngineMessage[] = Array.from({ length: 64 }, (_, i) => {
    const m = msg({ id: `m${i}` });
    Object.defineProperty(m, "id", {
      configurable: true,
      get: () => {
        reads += 1;
        return `m${i}`;
      },
    });
    return m;
  });
  return { members, reads: () => reads };
}

function world() {
  const walk = createThreadWalkChannel();
  const seen: Array<WalkedSquares | null> = [];
  function Probe({ row }: { row: Row }) {
    seen.push(useWalkedSquares({ walk, stripOpen: () => undefined }, row));
    return null;
  }
  const draw = (row: Row) =>
    act(() => {
      root ??= createRoot(document.createElement("div"));
      root.render(React.createElement(Probe, { row }));
    });
  return { walk, draw, last: () => seen[seen.length - 1] ?? null };
}

describe("the walked row against unrelated conversations", () => {
  it("an unrelated group of sixty-four letters stays null and reads at most five hundred twelve member ids", async () => {
    const w = world();
    const counter = countingMembers();
    const row: Row = { members: counter.members, openTarget: counter.members[0]! };
    await w.draw(row);
    await act(() => w.walk.publish({ messages: letters, here: "n0", openedId: "n0" }));
    expect(w.last()).toBeNull();
    expect(counter.reads()).toBeLessThanOrEqual(512);
  });

  it("a row whose members end in the walked letter takes the walk, an unrelated singleton goes back to null", async () => {
    const w = world();
    await w.draw({ members: [letters[0]!], openTarget: letters[0]! });
    await act(() => w.walk.publish({ messages: letters, here: "n0", openedId: "n0" }));
    await w.draw({ members: [...letters, letters[0]!], openTarget: letters[0]! });
    const got = w.last();
    expect(got).not.toBeNull();
    expect(got?.marks).toHaveLength(64);
    expect(got?.here).toBe(0);
    /* Another pair of members, whose last one alone is walked: neither the first member nor the old set answers. */
    const other = [msg({ id: "elsewhere" }), msg({ id: "beside" })];
    await w.draw({ members: other, openTarget: other[0]! });
    expect(w.last()).toBeNull();
    await w.draw({ members: [other[0]!, letters[0]!], openTarget: other[0]! });
    expect(w.last()).not.toBeNull();
    await w.draw({ members: [msg({ id: "elsewhere" })], openTarget: letters[0]! });
    expect(w.last()).toBeNull();
  });
});
