/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

const row = (label: string, checked: boolean, disabled: boolean) => {
  const item = document.createElement("button");
  item.setAttribute("role", "menuitemradio");
  item.setAttribute("aria-checked", String(checked));
  item.disabled = disabled;
  item.textContent = label;
  return item;
};

const openMenu = (...rows: HTMLButtonElement[]) => {
  const holder = document.createElement("div");
  holder.dataset.toolbarMenu = "";
  const menu = document.createElement("div");
  menu.className = "oh-menu";
  for (const item of rows) menu.appendChild(item);
  holder.appendChild(menu);
  document.body.appendChild(holder);
  return holder;
};

afterEach(() => cleanup());

const pressArrowUp = (rows: HTMLButtonElement[], expected: HTMLButtonElement) => {
  const trigger = document.createElement("button");
  trigger.dataset.circle = "";
  trigger.dataset.id = "later";
  const holder = openMenu(...rows);
  const anchor = { current: trigger };
  const { result, unmount } = renderHook(() =>
    usePillGroups(true, false, { stop: { current: null }, menu: "later", setMenu: vi.fn(), anchor }),
  );
  const view = render(<div {...result.current} />);
  view.container.firstElementChild?.appendChild(trigger);
  try {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    expect(document.activeElement).toBe(expected);
  } finally {
    unmount();
    view.unmount();
    holder.remove();
  }
};

it("lands on the first enabled row when the checked one is disabled", () => {
  const later = row("Later", true, true);
  const park = row("Park", false, true);
  const resurface = row("Resurface", false, false);
  pressArrowUp([later, park, resurface], resurface);
});

it("keeps the checked enabled row ahead of the first", () => {
  const later = row("Later", false, false);
  const park = row("Park", true, false);
  const resurface = row("Resurface", false, false);
  pressArrowUp([later, park, resurface], park);
});
