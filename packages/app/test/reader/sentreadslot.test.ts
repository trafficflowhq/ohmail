/** @vitest-environment jsdom */
import type { EngineMutation } from "@ohmail/wire";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, mountReader } from "./support/mail.js";

/**
 * THE READ SLOT on a letter no list opened. A read Sent copy is the account's own outbound letter: marking it unread
 * would be a lie, so the slot stands empty (the panel draws no button and the key binds nothing). A read letter from
 * somebody else keeps the slot: `u` sends one mark, back to unread.
 */

const reads = (mutations: readonly EngineMutation[]) => mutations.filter((m) => m.kind === "mark_seen");
const panel = () => within(screen.getByRole("toolbar", { name: "Actions" }));

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the read slot without a list visit", () => {
  it("a read Sent copy offers no Mark unread, and u marks nothing", () => {
    const { mail } = mountReader({
      letters: [letter("m1", { folder: "Sent", unread: false })],
      open: "m1",
    });
    act(() => {
      fireEvent.keyDown(document.body, { key: "u" });
    });
    expect(reads(mail.mutations), "no mark goes through the press seam").toEqual([]);
    expect(
      panel().queryAllByRole("button", { name: "Mark unread" }),
      "the panel offers no Mark unread on the account's own letter",
    ).toEqual([]);
  });

  it("a read INBOX letter keeps the slot: u sends one mark back to unread", () => {
    const { mail } = mountReader({
      letters: [letter("m1", { folder: "INBOX", unread: false })],
      open: "m1",
    });
    expect(panel().queryAllByRole("button", { name: "Mark unread" }).length).toBe(1);
    act(() => {
      fireEvent.keyDown(document.body, { key: "u" });
    });
    expect(reads(mail.mutations)).toMatchObject([{ messageIds: ["m1"], unread: true }]);
  });
});
