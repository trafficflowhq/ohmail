/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagPicker } from "../../src/tags/TagPicker.js";
import { TextProvider } from "../../src/text/index.js";

const TAG = (id: string, name: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt: "2026-01-01",
});

const picker = (
  onToggle: (id: string, assigned: boolean) => void,
  onCreate: (name: string) => void,
  tags: { id: string; name: string }[],
  assigned: string[] = [],
) => {
  render(
    <TextProvider
      locale="en"
      messages={{
        tag: {
          pickerAria: "Tag",
          pickerTitle: "Tag",
          pickerPlaceholder: "Tag this message…",
          pickerCreate: "Create {name}",
          pickerNone: "No tags",
          notOnServer: "Tags are stored here",
        },
      }}
      timeZone="Europe/Zurich"
    >
      <TagPicker
        anchor={null}
        tags={tags.map((tag) => TAG(tag.id, tag.name))}
        assigned={assigned}
        onToggle={onToggle}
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
afterEach(() => cleanup());

describe("Enter in the tag field picks the tag whose name was typed", () => {
  it("takes an exact name over the first shown match, whatever its case or padding", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(
      onToggle,
      onCreate,
      [
        { id: "first", name: "March Invoices" },
        { id: "exact", name: "Invoices" },
      ],
      ["exact"],
    );
    fireEvent.change(field, { target: { value: "  INVOICES " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["exact", false]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("still toggles the first shown tag when nothing matches exactly", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "first", name: "March Invoices" },
      { id: "second", name: "Invoices" },
    ]);
    fireEvent.change(field, { target: { value: "inv" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["first", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("still creates when no tag matches the typed name", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [{ id: "one", name: "March Invoices" }]);
    fireEvent.change(field, { target: { value: "Travel" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onCreate.mock.calls).toEqual([["Travel"]]);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
