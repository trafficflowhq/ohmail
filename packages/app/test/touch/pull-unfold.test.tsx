/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { useRef, useState, type ContextType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { PULL_HOLD } from "@ohmail/app-logic/touch";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { FrameContext } from "../../src/frame/commands.js";
import { ListTouch } from "../../src/touch/ListTouch.js";
import type { ListPull } from "../../src/touch/contract.js";
import { TextProvider } from "../../src/text/index.js";
import { pullDown, pulledDistance } from "./touch-world.js";

/*
 * A HELD ROOM MEETS A FOLD OR UNFOLD WHILE THE CHECK RUNS: closing the room folds its offset into the scroll, so the
 * rows stay where they stand; the same must happen when the room's element leaves instead.
 */

afterEach(cleanup);

function frameFor(device: "phone" | "fold") {
  return {
    api: { plan: { device, pointer: "coarse", columns: device === "phone" ? 1 : 2 } },
  } as unknown as NonNullable<ContextType<typeof FrameContext>>;
}

interface Hand {
  finish?: () => void;
}

function Harness({ hand }: { hand: Hand }) {
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLElement | null>(null);
  hand.finish = () => act(() => setBusy(false));
  const pull: ListPull = { busy, run: () => setBusy(true) };
  return (
    <ListTouch scroller={scroller} pull={pull} rowSwipe={false}>
      <div className="scroll" ref={scroller}>
        letter
      </div>
    </ListTouch>
  );
}

function unfoldWorld(first: "phone" | "fold") {
  const hand: Hand = {};
  const tree = (place: "phone" | "fold") => (
    <TextProvider locale="en" messages={{ sync: frameEn.sync }} timeZone="UTC">
      <FrameContext.Provider value={frameFor(place)}>
        <Harness hand={hand} />
      </FrameContext.Provider>
    </TextProvider>
  );
  const view = render(tree(first));
  return {
    widen: (place: "phone" | "fold") => view.rerender(tree(place)),
    scroller: () => view.container.ownerDocument.querySelector<HTMLElement>(".scroll")!,
    finish: () => hand.finish?.(),
  };
}

function scrolled(world: ReturnType<typeof unfoldWorld>) {
  pullDown(world.scroller(), 150);
  Object.defineProperty(world.scroller(), "scrollTop", { value: 112, writable: true, configurable: true });
}

describe("a held pull's room when the shape changes", () => {
  it("keeps the list in place when a held room meets the fold", () => {
    const world = unfoldWorld("phone");
    pullDown(world.scroller(), 150);
    expect(pulledDistance(world.scroller())).toBe(PULL_HOLD);
    Object.defineProperty(world.scroller(), "scrollTop", { value: 112, writable: true, configurable: true });
    world.widen("fold");
    expect(world.scroller().style.getPropertyValue("--pull-offset"), "the room is gone").toBe("");
    expect(world.scroller().scrollTop, "the room folded into the scroll").toBe(112 - PULL_HOLD);
    world.finish();
    expect(world.scroller().scrollTop, "ending the check moves nothing more").toBe(112 - PULL_HOLD);
  });

  it("keeps the list in place when the hold closed on the phone before the widen", () => {
    const world = unfoldWorld("phone");
    scrolled(world);
    world.finish();
    expect(world.scroller().scrollTop).toBe(112 - PULL_HOLD);
    world.widen("fold");
    expect(world.scroller().scrollTop, "the fold subtracts nothing twice").toBe(112 - PULL_HOLD);
  });
});
