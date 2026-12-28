/** @vitest-environment jsdom */
/**
 * WHEN THE ANSWER REPLACES OR EMPTIES THE LIST UNDER A PICKER'S FIELD, THE KEYS GO TO THE FIELD, NOT THE PAGE.
 * A list that keeps its row keeps focus on that row.
 */
import { cleanup, render } from "@testing-library/react";
import { createRef, type ReactElement, type RefObject } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "../../src/base/index.js";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function draw(
  people: readonly string[],
  field: RefObject<HTMLInputElement | null>,
  onClose: () => void,
): ReactElement {
  return (
    <Menu open inline kind="picker" label="From" initialFocus={field} onClose={onClose}>
      <input aria-label="Person" ref={field} />
      {people.length ? (
        <div role="menu">
          {people.map((person) => (
            <MenuItem key={person}>{person}</MenuItem>
          ))}
        </div>
      ) : null}
    </Menu>
  );
}

function focusRow(text: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (el) => el.textContent === text,
  )!;
  row.focus();
  return row;
}

it("moves the keys to the field when the focused person is replaced", () => {
  const field = createRef<HTMLInputElement>();
  const onClose = vi.fn();
  const view = render(draw(["apricot"], field, onClose));
  focusRow("apricot");
  view.rerender(draw(["beech"], field, onClose));
  expect(document.activeElement).toBe(field.current);
  expect(onClose).not.toHaveBeenCalled();
});

it("moves the keys to the field when the answer empties the list", () => {
  const field = createRef<HTMLInputElement>();
  const onClose = vi.fn();
  const view = render(draw(["apricot"], field, onClose));
  focusRow("apricot");
  view.rerender(draw([], field, onClose));
  expect(document.activeElement).toBe(field.current);
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps focus on its row when the list is unchanged", () => {
  const field = createRef<HTMLInputElement>();
  const onClose = vi.fn();
  const view = render(draw(["apricot"], field, onClose));
  const row = focusRow("apricot");
  view.rerender(draw(["apricot"], field, onClose));
  expect(document.activeElement).toBe(row);
  expect(onClose).not.toHaveBeenCalled();
});
