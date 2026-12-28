/** @vitest-environment jsdom */
/**
 * When the menu gains another action while a keyboard reader stands on one of its verbs,
 * the place stays with that verb: the letter items carry a stable id, not a position.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailRowMenu } from "../../src/frame/ContextMenu.js";
import { useMailRowItems } from "../../src/place-list/MailRowMenu.js";

vi.mock("../../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/text/index.js")>();
  return { ...actual, useText: () => (key: string) => key };
});

type RowActions = Parameters<typeof useMailRowItems>[0];

let style: HTMLStyleElement | null = null;
let opener: HTMLButtonElement | null = null;

afterEach(() => {
  cleanup();
  opener?.remove();
  opener = null;
  style?.remove();
  style = null;
  document.body.innerHTML = "";
});

function touchStyle(): void {
  style = document.createElement("style");
  style.textContent = "* { --oh-touch: 1; }";
  document.head.append(style);
}

function fixedOpener(): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = "Letter";
  document.body.append(button);
  button.focus();
  return button;
}

function Menu({ actions }: { actions: RowActions }) {
  const items = useMailRowItems(actions, []);
  return (
    <MailRowMenu
      target={{ at: opener as HTMLButtonElement, anchor: opener as HTMLButtonElement }}
      items={items}
      onClose={vi.fn()}
      label="Actions"
    />
  );
}

it("the place stays with its verb when another action joins the menu", () => {
  touchStyle();
  opener = fixedOpener();
  const actions: RowActions = {
    open: vi.fn(),
    screen: vi.fn(),
    move: vi.fn(),
    read: vi.fn(),
  };
  const view = render(<Menu actions={actions} />);
  const moveItem = screen.getByRole("menuitem", { name: "actionMove" });
  moveItem.focus();
  expect(document.activeElement).toBe(moveItem);
  view.rerender(<Menu actions={{ ...actions, tag: vi.fn() }} />);
  expect(document.activeElement?.textContent).toBe("actionMove");
  expect(screen.getByRole("menuitem", { name: "actionMove" })).toBe(document.activeElement);
  view.rerender(<Menu actions={actions} />);
  expect(screen.getByRole("menuitem", { name: "actionMove" })).toBe(document.activeElement);
});

it("the focused verb fires the handler it was given last", () => {
  touchStyle();
  opener = fixedOpener();
  const onScreen = vi.fn();
  const onOpen = vi.fn();
  const onRead = vi.fn();
  const firstMove = vi.fn();
  const secondMove = vi.fn();
  const base: RowActions = { open: onOpen, screen: onScreen, read: onRead };
  const view = render(<Menu actions={{ ...base, move: firstMove }} />);
  const moveItem = screen.getByRole("menuitem", { name: "actionMove" });
  moveItem.focus();
  view.rerender(<Menu actions={{ ...base, move: secondMove }} />);
  fireEvent.click(document.activeElement as Element);
  expect(secondMove).toHaveBeenCalledTimes(1);
  expect(firstMove).not.toHaveBeenCalled();
  expect(onScreen).not.toHaveBeenCalled();
});
