/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RailEntry } from "../../src/mail/Shell/RailEntry.js";
import { rowEvents } from "../../src/mail/Lists/row-clicks.js";
import type { RowProps } from "../../src/mail/Lists/Row.js";

afterEach(cleanup);

const sender = { name: "One Sender", address: ["person", "example.invalid"].join("@") };
const rowProps: RowProps = {
  who: sender.name,
  address: sender.address,
  people: [sender],
  subject: "A question about the plan",
  preview: "It asks about the plan for Saturday.",
  when: "08:47",
};

/** One hold of the menu key: the key once, then two repeats of the held key. */
const hold = (el: HTMLElement) => {
  el.focus();
  expect(fireEvent.keyDown(el, { key: `F${10}`, shiftKey: true })).toBe(false);
  expect(fireEvent.keyDown(el, { key: `F${10}`, shiftKey: true, repeat: true })).toBe(false);
  expect(fireEvent.keyDown(el, { key: `F${10}`, shiftKey: true, repeat: true })).toBe(false);
};

describe("one hold of the menu key opens the menu once", () => {
  it("the rail entry opens once, with the entry as the opener", () => {
    const onMenu = vi.fn();
    render(
      <RailEntry kind="place" onMenu={onMenu}>
        Work
      </RailEntry>,
    );
    const entry = screen.getByRole("button", { name: "Work" });
    hold(entry);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenu.mock.calls[0][1]).toBe(entry);
  });

  it("the row opens once, with the row as the opener", () => {
    const onMenu = vi.fn();
    render(
      <div tabIndex={0} aria-label="A row" onKeyDown={rowEvents({ ...rowProps, onMenu }, undefined).key} />,
    );
    const surface = screen.getByLabelText("A row");
    hold(surface);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenu.mock.calls[0][1]).toBe(surface);
  });

  it("a fresh context menu key still opens again on the same control", () => {
    const onMenu = vi.fn();
    render(
      <RailEntry kind="place" onMenu={onMenu}>
        Work
      </RailEntry>,
    );
    const entry = screen.getByRole("button", { name: "Work" });
    hold(entry);
    expect(fireEvent.keyDown(entry, { key: "ContextMenu" })).toBe(false);
    expect(onMenu).toHaveBeenCalledTimes(2);
    expect(onMenu.mock.calls[1][1]).toBe(entry);
  });
});
