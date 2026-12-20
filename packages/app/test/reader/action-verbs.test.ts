/**
 * THE LETTER'S BAR WHERE ACTION OPENED IT: the read slot says Done while the letter stands under New, and To Ohbox
 * and Not action follow it. On a phone Done and Not action stand behind More, and To Ohbox stays on the bar.
 */
import { describe, expect, it, vi } from "vitest";
import type { ActionVisit } from "@ohmail/app-logic/reading";
import { withAction } from "../../src/reader/actions/action-verbs.js";
import type { Placed, usePanelHints } from "../../src/reader/actions/panel-verbs.js";

const hints = {
  actionDone: { keyHint: "⇧I" },
  toOhbox: { keyHint: "O" },
  notAction: { keyHint: "N" },
} as unknown as ReturnType<typeof usePanelHints>;

const anchor = {} as HTMLElement;

const bar = (): Placed[] => [
  { id: "reply", label: "Reply", icon: "reply", rank: 0, onPress: () => {} },
  { id: "forward", label: "Forward", icon: "forward", rank: 0, onPress: () => {} },
  { id: "read", label: "Mark unread", icon: "unread", rank: 3, behind: true, onPress: () => {} },
  { id: "later", label: "Later", icon: "later", rank: 0, onPress: () => {} },
];

const visit = (done: (() => void) | null): ActionVisit => ({
  line: { reason: "Card declined", deadline: null },
  done,
  toOhbox: vi.fn(),
  notAction: vi.fn(),
  words: { done: "Done", toOhbox: "To Ohbox", notAction: "Not action" },
});

describe("the letter's bar where Action opened it", () => {
  it("says Done in the read slot under New, and To Ohbox and Not action follow it", () => {
    const done = vi.fn();
    const out = withAction(bar(), visit(done), "desktop", hints);
    expect(out.map((v) => v.label)).toEqual([
      "Reply",
      "Forward",
      "Mark unread",
      "Done",
      "To Ohbox",
      "Not action",
      "Later",
    ]);
    expect(out.find((v) => v.id === "read")?.behind).toBe(true);
    const slot = out.find((v) => v.label === "Done")!;
    expect(slot.rank).toBe(0);
    expect(slot.keepLabel).toBe(true);
    slot.onPress?.(anchor);
    expect(done).toHaveBeenCalledOnce();
  });

  it("keeps Done behind More beside the read command on a phone", () => {
    const done = vi.fn();
    const out = withAction(bar(), visit(done), "phone", hints);
    const slot = out.find((v) => v.label === "Done")!;
    expect(slot.behind).toBe(true);
    expect(slot.keyHint).toBe(hints.actionDone.keyHint);
    expect(out.find((v) => v.id === "read")?.behind).toBe(true);
    slot.onPress?.(anchor);
    expect(done).toHaveBeenCalledOnce();
  });

  it("keeps Mark unread under Earlier, and To Ohbox stands where Not action folds on a phone", () => {
    const action = visit(null);
    const out = withAction(bar(), action, "phone", hints);
    expect(out.map((v) => v.label)).toEqual([
      "Reply",
      "Forward",
      "Mark unread",
      "To Ohbox",
      "Not action",
      "Later",
    ]);
    const toOhbox = out.find((v) => v.id === "to_ohbox")!;
    const notAction = out.find((v) => v.id === "not_action")!;
    expect([toOhbox.rank, toOhbox.behind ?? false]).toEqual([0, false]);
    expect(notAction.behind).toBe(true);
    notAction.onPress?.(anchor);
    expect(action.notAction).toHaveBeenCalledOnce();
  });
});
