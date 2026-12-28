/** @vitest-environment jsdom */
/**
 * HELD ENTER ON A MENU ROW: the browser may activate a focused row again while
 * Enter stays down. Repeats must claim the key; a fresh Enter stays with the
 * browser and must never get a synthetic click.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { firstStop, menuKeys } from "../../src/base/Overlays/menu-keys.js";

afterEach(cleanup);

function row(kind: "button" | "link") {
  const inner =
    kind === "button" ? (
      <button role="menuitem">move</button>
    ) : (
      <a role="menuitem" href="#">
        join
      </a>
    );
  const view = render(
    <div role="menu" onKeyDown={(e) => menuKeys(e, false, vi.fn(), undefined)}>
      {inner}
    </div>,
  );
  const box = view.container.querySelector<HTMLElement>('[role="menu"]')!;
  const item = firstStop(box)!;
  const click = vi.fn();
  item.addEventListener("click", click);
  item.focus();
  return { item, click };
}

describe("held enter on a menu row", () => {
  it("claims a repeated enter on a button menu item and on a link menu item", () => {
    for (const kind of ["button", "link"] as const) {
      const { item } = row(kind);
      expect(fireEvent.keyDown(item, { key: "Enter", repeat: true })).toBe(false);
      cleanup();
    }
  });

  it("leaves a fresh enter to the browser and never synthesizes a click", () => {
    for (const kind of ["button", "link"] as const) {
      const { item, click } = row(kind);
      expect(fireEvent.keyDown(item, { key: "Enter" })).toBe(true);
      expect(click).not.toHaveBeenCalled();
      cleanup();
    }
  });
});
