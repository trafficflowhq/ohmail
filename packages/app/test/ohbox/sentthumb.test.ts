/** A swipe must not offer "mark unread" on a read copy of mail the account itself sent. */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, test, vi } from "vitest";
import { ohboxRowSides } from "../../src/ohbox/row-sides.js";

/** One letter with only the fields the swipe sides read. */
function letter(id: string, folder: string, unread: boolean): EngineMessage {
  return {
    id,
    accountId: "acct",
    mailboxId: "box",
    threadId: "t",
    subject: id,
    from: { name: "Someone", address: "someone@example.test" },
    to: [],
    date: "2026-10-04T12:02:00Z",
    folder,
    unread,
    local: false,
  } as unknown as EngineMessage;
}

/** A row whose open target is the one letter. */
function rowFor(openTarget: EngineMessage): Parameters<typeof ohboxRowSides>[1] {
  return {
    key: "k",
    section: "earlier",
    members: [openTarget],
    placing: [openTarget],
    face: openTarget,
    openTarget,
    unreadCount: 0,
  } as unknown as Parameters<typeof ohboxRowSides>[1];
}

function sidesFor(unread: boolean, target: EngineMessage, markUnread: () => void) {
  const model = { current: { markRowRead: vi.fn(), markUnread } } as unknown as Parameters<
    typeof ohboxRowSides
  >[0];
  return ohboxRowSides(model, rowFor(target), (key: string) => key as never, unread);
}

describe("swipe sides on a read row", () => {
  test("a read Sent copy gets no swipe side at all", () => {
    const markUnread = vi.fn();
    const sides = sidesFor(false, letter("a", "Sent", false), markUnread);
    expect(sides.right).toBeUndefined();
    expect(sides.left).toBeUndefined();
    sides.left?.press();
    sides.right?.press();
    expect(markUnread).not.toHaveBeenCalled();
  });

  test("a read letter in the INBOX still swipes right to mark unread", () => {
    const target = letter("b", "INBOX", false);
    const markUnread = vi.fn();
    const sides = sidesFor(false, target, markUnread);
    expect(sides.right?.icon).toBe("unread");
    expect(sides.left).toBeUndefined();
    sides.right?.press();
    expect(markUnread).toHaveBeenCalledTimes(1);
    expect(markUnread).toHaveBeenCalledWith(target);
  });
});
