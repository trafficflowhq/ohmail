/** @vitest-environment jsdom */
/**
 * The tag picker meets the name ceiling: a name over it offers no Create line and Enter makes nothing,
 * and the sentence the rename field uses for a too-long name stands in its place; a name at the limit,
 * or one whose extra spaces collapse back to the limit, keeps its Create line.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TagPicker } from "../../src/tags/TagPicker.js";
import { TextProvider } from "../../src/text/index.js";

const TAG = (id: string, name: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt: "2026-01-01",
});

const WORDS = {
  tag: {
    pickerAria: "Tag",
    pickerTitle: "Tag",
    pickerPlaceholder: "Tag this message…",
    pickerCreate: "Create {name}",
    pickerNone: "No tags",
  },
  tags: {
    rename: {
      tooLong: "Use 40 characters or fewer.",
    },
  },
};

const mount = (onCreate: (name: string) => void) => {
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <TagPicker
        anchor={null}
        tags={[TAG("t1", "Invoices")]}
        assigned={[]}
        onToggle={() => {}}
        onCreate={onCreate}
        onClose={() => {}}
      />
    </TextProvider>,
  );
  return screen.getByRole("textbox", { name: "Tag this message…" });
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

it("a name a character over the limit: no Create line, the sentence stands, Enter sends nothing", () => {
  const onCreate = vi.fn();
  const field = mount(onCreate);
  fireEvent.change(field, { target: { value: "x".repeat(41) } });
  expect(screen.queryByRole("menuitem", { name: /Create/ })).toBeNull();
  expect(screen.getByText("Use 40 characters or fewer.")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onCreate).not.toHaveBeenCalled();
});

it("a name at the limit: the Create line stands and Enter makes it", () => {
  const onCreate = vi.fn();
  const field = mount(onCreate);
  const atLimit = "v".repeat(40);
  fireEvent.change(field, { target: { value: atLimit } });
  expect(screen.getByRole("menuitem", { name: `Create ${atLimit}` })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onCreate.mock.calls).toEqual([[atLimit]]);
});

it("spaces that collapse the name back to the limit still keep the Create line", () => {
  const onCreate = vi.fn();
  const field = mount(onCreate);
  // The typed value runs past the limit; with the space run collapsed the name sits at it.
  const typed = `${"w".repeat(20)}      ${"w".repeat(19)}`;
  expect(typed.length).toBe(45);
  const collapsed = `${"w".repeat(20)} ${"w".repeat(19)}`;
  expect(collapsed.length).toBe(40);
  fireEvent.change(field, { target: { value: typed } });
  expect(screen.getByRole("menuitem", { name: `Create ${collapsed}` })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onCreate.mock.calls).toEqual([[collapsed]]);
});

it("a short name is created as today", () => {
  const onCreate = vi.fn();
  const field = mount(onCreate);
  fireEvent.change(field, { target: { value: "  Notes  " } });
  expect(screen.getByRole("menuitem", { name: "Create Notes" })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(onCreate.mock.calls).toEqual([["Notes"]]);
});
