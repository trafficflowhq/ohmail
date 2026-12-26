/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { at, msg, ohbox } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

const order = vi.hoisted(() => ({ value: "bottom" }));

vi.mock("../../src/reader/thread-order.js", () => ({
  useThreadOrder: () => [order.value, vi.fn()],
}));

beforeEach(() => {
  order.value = "bottom";
  wideWindow();
});
afterEach(cleanup);

function threeLetters(lang: "en" | "de"): void {
  const read = msg({ id: "read", threadId: "t", date: at(8), unread: false });
  const sent = msg({ id: "sent", threadId: "t", date: at(9), folder: "Sent", unread: true });
  const unread = msg({ id: "unread", threadId: "t", date: at(10) });
  ohbox(
    {
      newForYou: [unread],
      selectedId: unread.id,
      initialSquare: sent.id,
      conversationOf: () => [read, sent, unread],
    },
    { lang },
  );
}

/** The squares' group name and the row's open-button description, from the same row. */
function saidOnRow(): { group: string; open: string } {
  const group = screen.getAllByRole("group").find((el) => el.classList.contains("oh-readsquares"))!;
  const open = group.closest(".oh-row")!.querySelector(".oh-row-open")!;
  return {
    group: group.getAttribute("aria-label") ?? "",
    open: open.getAttribute("aria-description") ?? "",
  };
}

describe("what a row says of the squares' order", () => {
  it("with the newest on top, the English row says newest first at its squares", () => {
    order.value = "top";
    threeLetters("en");
    const said = saidOnRow();
    expect(said.group).toContain("3 messages, newest first: 1 unread");
    expect(said.open).toContain("3 messages, newest first: 1 unread");
  });

  it("with the newest on top, the German row says the same in German", () => {
    order.value = "top";
    threeLetters("de");
    const said = saidOnRow();
    expect(said.group).toContain("3 Nachrichten, neueste zuerst: 1 ungelesen");
    expect(said.open).toContain("3 Nachrichten, neueste zuerst: 1 ungelesen");
  });

  it("with the newest below, the German row still says oldest first", () => {
    order.value = "bottom";
    threeLetters("de");
    const said = saidOnRow();
    expect(said.group).toContain("3 Nachrichten, älteste zuerst: 1 ungelesen");
    expect(said.open).toContain("3 Nachrichten, älteste zuerst: 1 ungelesen");
  });
});
