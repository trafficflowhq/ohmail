/** @vitest-environment jsdom */
/**
 * CLOSING A MENU RETURNS THE KEYBOARD TO THE OPENER BUTTON, NOT THE WRAPPER IT LIVES IN: the filter
 * button sits in a plain div anchor with no tabindex, so the keys would land on the wrapper; they go back to the
 * button that opened the menu. An explicit return control still wins.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, it } from "vitest";
import { Menu, MenuItem } from "../../src/base/index.js";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function wrapperWithFilter(): HTMLDivElement {
  const wrapper = document.createElement("div");
  const filter = document.createElement("button");
  filter.type = "button";
  filter.setAttribute("aria-haspopup", "menu");
  filter.textContent = "Filter";
  wrapper.append(filter);
  document.body.append(wrapper);
  filter.focus();
  return wrapper;
}

it("returns the keys to the filter button when closing from a div anchor", () => {
  const wrapper = wrapperWithFilter();
  const filter = wrapper.querySelector("button")!;
  const draw = (open: boolean): ReactElement => (
    <Menu open={open} label="Filter" anchor={{ current: wrapper }} onClose={() => {}}>
      <MenuItem>All</MenuItem>
    </Menu>
  );
  const view = render(draw(true));
  const all = document.querySelector('[role="menuitem"]');
  expect(all).not.toBeNull();
  expect(document.activeElement).toBe(all);
  view.rerender(draw(false));
  expect(document.activeElement).toBe(filter);
});

it("keeps an explicit return control when the anchor wrapper also holds a menu opener", () => {
  const wrapper = wrapperWithFilter();
  const elsewhere = document.createElement("button");
  elsewhere.type = "button";
  elsewhere.textContent = "Elsewhere";
  document.body.append(elsewhere);
  const view = render(
    <Menu open label="Filter" anchor={{ current: wrapper }} returnFocus={elsewhere} onClose={() => {}}>
      <MenuItem>All</MenuItem>
    </Menu>,
  );
  expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
  view.rerender(
    <Menu
      open={false}
      label="Filter"
      anchor={{ current: wrapper }}
      returnFocus={elsewhere}
      onClose={() => {}}
    >
      <MenuItem>All</MenuItem>
    </Menu>,
  );
  expect(document.activeElement).toBe(elsewhere);
});
