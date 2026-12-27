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

describe("Enter in the tag field picks the whole folded word match", () => {
  it("takes the whole folded match over the longer first shown match", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "older", name: "Alte Straße" },
      { id: "street", name: "Straße" },
    ]);
    fireEvent.change(field, { target: { value: "STRASSE" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["street", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps the exact spelling ahead of other whole folded matches", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "sharp", name: "Straße" },
      { id: "plain", name: "Strasse" },
    ]);
    fireEvent.change(field, { target: { value: "STRASSE" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["plain", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
