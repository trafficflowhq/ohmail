/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagPicker } from "../../src/tags/TagPicker.js";
import { TextProvider } from "../../src/text/index.js";

type Spy = ReturnType<typeof vi.fn>;

const picker = () => {
  const onToggle = vi.fn();
  const onCreate = vi.fn();
  const onClose = vi.fn();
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
        tags={[{ id: "one", accountId: "acct-1", name: "Blue", hue: "moss", createdAt: "2026-01-01" }]}
        assigned={[]}
        onToggle={onToggle}
        onCreate={onCreate}
        onClose={onClose}
      />
    </TextProvider>,
  );
  return {
    field: screen.getByRole("textbox", { name: "Tag this message…" }),
    onToggle,
    onCreate,
    onClose,
  };
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

describe("Shift with the arrows stays with the tag field", () => {
  it("holds the field for Shift+ArrowUp then Shift+ArrowDown", () => {
    const { field, onToggle, onCreate, onClose } = picker();
    field.focus();
    expect(fireEvent.keyDown(field, { key: "ArrowUp", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(field);
    field.focus();
    expect(fireEvent.keyDown(field, { key: "ArrowDown", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sends a plain ArrowUp from the field to the single option", () => {
    const { field, onClose } = picker();
    field.focus();
    expect(fireEvent.keyDown(field, { key: "ArrowUp" })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("menuitemcheckbox", { name: "Blue" }));
    expect(onClose).not.toHaveBeenCalled();
  });
});
