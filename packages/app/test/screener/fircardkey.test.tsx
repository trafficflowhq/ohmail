/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * THE ROW'S MENU AND THE S KEY: with the screening item of a waiting sender's right-click menu focused, `s` opens
 * that sender's card; a held `s` does not. The item says the key and the kind it opens.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const LENA = sender("lena", "Lena Hart");
const MARCO = sender("marco", "Marco Pine");

describe("the row's menu opens the screening card with s", () => {
  it("a held s keeps the menu, a fresh s opens Marco's card, and the item says key and dialog", () => {
    mountPlace(modelOf(asked, { waiting: [LENA, MARCO], waitingCount: 2 }));
    const list = screen.getByRole("list", { name: "Screener" });
    fireEvent.contextMenu(within(list).getByRole("button", { name: /Marco Pine:/ }), {
      clientX: 40,
      clientY: 80,
    });
    const menu = screen.getByRole("menu", { name: "Choose where this sender's mail goes" });
    const item = within(menu).getByRole("menuitem", { name: /Screening/ });
    act(() => item.focus());
    act(() => {
      fireEvent.keyDown(item, { key: "s", repeat: true });
    });
    expect(screen.getByRole("menu", { name: "Choose where this sender's mail goes" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Change this sender's screening" })).toBeNull();
    act(() => {
      fireEvent.keyDown(item, { key: "s" });
    });
    const card = screen.getByRole("dialog", { name: "Change this sender's screening" });
    expect(within(card).getByText("marco@marco.example")).toBeTruthy();
    expect(item.getAttribute("aria-keyshortcuts")).toBe("s");
    expect(item.getAttribute("aria-haspopup")).toBe("dialog");
    expect(asked.decided).toBeUndefined();
  });
});
