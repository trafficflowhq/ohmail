/** @vitest-environment jsdom */
/**
 * A tablet keyboard opening one of these menus takes the keys into it; a pointer entry leaves them
 * on the opener. Same shape as the rail's switch menu.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import type { RailModel } from "../../src/frame/contract.js";
import { createFeed } from "../../src/frame/feeds.js";
import { ListMenu } from "../../src/place-list/index.js";
import { SearchSort } from "../../src/search/SearchSort.js";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { draw } from "./lists-world.js";

/** A frame with no pull at all: the menu holds only what the place brings. */
const inner = {
  rail: createFeed<RailModel | null>({ groups: [], write: null, account: null, pull: null }),
} as unknown as FrameInner;

let style: HTMLStyleElement | null = null;

function touchStyle(): void {
  style = document.createElement("style");
  style.textContent = "* { --oh-touch: 1; }";
  document.head.append(style);
}

afterEach(() => {
  cleanup();
  style?.remove();
  style = null;
  document.body.innerHTML = "";
});

it("the list menu takes the keys on a keyboard entry and leaves them outside on a pointer entry", () => {
  touchStyle();
  const refresh = vi.fn();
  draw(
    <FrameContext.Provider value={inner}>
      <ListMenu label="List" items={[{ label: "Refresh", onPress: refresh }]} />
    </FrameContext.Provider>,
  );
  const opener = screen.getByRole("button", { name: "List" });
  opener.focus();
  fireEvent.click(opener, { detail: 0 });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Refresh" }));
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("menuitem", { name: "Refresh" })).toBeNull();
  fireEvent.click(opener, { detail: 1 });
  expect(screen.getByRole("menuitem", { name: "Refresh" })).toBeTruthy();
  expect(document.activeElement).toBe(opener);
});

it("the sort menu takes the keys on a keyboard entry and changes no order", () => {
  touchStyle();
  const setSort = vi.fn();
  const model = {
    text: "rent",
    narrowed: false,
    sort: "relevance",
    setSort,
  } as unknown as SearchListModel;
  draw(<SearchSort model={model} />);
  const opener = screen.getByRole("button");
  opener.focus();
  fireEvent.click(opener, { detail: 0 });
  expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Best match" }));
  expect(setSort).not.toHaveBeenCalled();
});
