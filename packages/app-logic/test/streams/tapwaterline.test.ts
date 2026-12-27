/** @vitest-environment jsdom */
/** A tap that drifts a few px stays a tap: the divider does not move on leaving. */
import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamItemBox, type StreamLook } from "../../src/streams/read-rule.js";
import { listenToTouch } from "../../src/streams/stream-input.js";
import { streamLeaveCommit } from "../../src/streams/leave.js";

/** One unread card of 300 px in a 600 px view. */
const ITEMS: StreamItemBox[] = [{ id: "a", top: 0, height: 300, unread: true, ready: true }];
const look: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 600,
  items: ITEMS,
  at: 1000,
};

interface Point {
  clientX: number;
  clientY: number;
}

const point = (y: number): Point => ({ clientX: 100, clientY: y });

function send(el: HTMLElement, type: string, touches: Point[]): void {
  const e = new Event(type);
  Object.assign(e, { touches });
  el.dispatchEvent(e);
}

function world() {
  const el = document.createElement("div");
  const rule = createStreamReadRule();
  rule.settled(look);
  const stop = listenToTouch(
    el,
    rule,
    () => 1000,
    (by) => rule.still(look, by),
    () => {},
  );
  return { el, rule, stop };
}

/** What the scroller reports on leaving: the same fields as the shell's leave state. */
function leaveOf(rule: ReturnType<typeof createStreamReadRule>) {
  const order = [{ id: "a", unread: true }];
  return streamLeaveCommit(
    {
      drove: rule.handDrove,
      newestSeenId: rule.shown("a") ? "a" : null,
      bottomVisibleId: "a",
      read: (id: string) => rule.read(id),
    },
    order,
  );
}

describe("a tap with a small finger drift on a stream that fits whole", () => {
  it("leaves the divider where it stands: two px is still a tap", () => {
    const { el, rule, stop } = world();
    send(el, "touchstart", [point(200)]);
    send(el, "touchmove", [point(198)]);
    send(el, "touchend", []);
    stop();
    expect(rule.handDrove).toBe(false);
    expect(leaveOf(rule)).toBeNull();
  });

  it("moves the divider once the finger carries the card for real", () => {
    const { el, rule, stop } = world();
    send(el, "touchstart", [point(200)]);
    send(el, "touchmove", [point(165)]);
    send(el, "touchend", []);
    stop();
    expect(leaveOf(rule)).toEqual({ upToId: "a", messageIds: ["a"] });
  });
});
