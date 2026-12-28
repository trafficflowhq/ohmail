/** @vitest-environment jsdom */
/**
 * A keyboard invocation of the switch menu takes the keys. The opener is the anchor and the
 * place at once, so the menu opens on its first item even where the page says a finger is used;
 * a pointer invocation at a point leaves the keys on the opener.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailRowMenu, type MenuTarget } from "../../src/frame/ContextMenu.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

let style: HTMLStyleElement | null = null;

afterEach(() => {
  cleanup();
  style?.remove();
  style = null;
  document.body.innerHTML = "";
});

function touchStyle(): void {
  style = document.createElement("style");
  style.textContent = "* { --oh-touch: 1; }";
  document.head.append(style);
}

function openerButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = "Rail";
  document.body.append(button);
  button.focus();
  return button;
}

function items(onOpen: () => void, onCheck: () => void) {
  return [
    { label: "Open", onPress: onOpen },
    { label: "Check", onPress: onCheck },
  ];
}

it("a keyboard invocation on the opener walks the menu with the arrows", () => {
  touchStyle();
  const button = openerButton();
  const onOpen = vi.fn();
  const onCheck = vi.fn();
  const onClose = vi.fn();
  const target: MenuTarget = { at: button, anchor: button };
  const view = render(
    <MailRowMenu target={target} items={items(onOpen, onCheck)} onClose={onClose} label="Actions" />,
  );
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Open" }));
  fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Check" }));
  expect(onOpen).not.toHaveBeenCalled();
  expect(onCheck).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  view.unmount();
  expect(document.activeElement).toBe(button);
});

it("a pointer invocation at a point leaves the keys on the opener", () => {
  touchStyle();
  const button = openerButton();
  const target: MenuTarget = { at: { x: 20, y: 30 }, anchor: button };
  render(<MailRowMenu target={target} items={items(vi.fn(), vi.fn())} onClose={vi.fn()} label="Actions" />);
  expect(screen.getByRole("menuitem", { name: "Open" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Check" })).toBeTruthy();
  expect(document.activeElement).toBe(button);
});
