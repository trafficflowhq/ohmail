/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagPicker } from "../../src/tags/TagPicker.js";
import { TextProvider } from "../../src/text/index.js";

type Spy = ReturnType<typeof vi.fn>;

const picker = (onToggle: Spy, onCreate: Spy, onClose: Spy) => {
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
  const field = screen.getByRole("textbox", { name: "Tag this message…" });
  field.focus();
  return field;
};

const composing = (key: string) => ({ key, isComposing: false, keyCode: 229 });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

describe("Keys that only report the conversion code leave the tag field alone", () => {
  it("holds the field for an ArrowUp that reports keyCode 229", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const onClose = vi.fn();
    const field = picker(onToggle, onCreate, onClose);
    expect(fireEvent.keyDown(field, composing("ArrowUp"))).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(onToggle).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the picker open for an Escape that reports keyCode 229", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const onClose = vi.fn();
    const field = picker(onToggle, onCreate, onClose);
    expect(fireEvent.keyDown(field, composing("Escape"))).toBe(true);
    expect(document.activeElement).toBe(field);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Tag this message…" })).toBeTruthy();
  });

  it("still sends an ordinary ArrowUp from the field to the only option", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const onClose = vi.fn();
    const field = picker(onToggle, onCreate, onClose);
    expect(fireEvent.keyDown(field, { key: "ArrowUp" })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("menuitemcheckbox", { name: "Blue" }));
    expect(onToggle).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
