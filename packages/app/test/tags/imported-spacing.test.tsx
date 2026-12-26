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
        assigned={[]}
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

describe("an imported tag whose name holds repeated spaces can be picked by its typed name", () => {
  it("toggles the imported tag and offers no Create when its name is typed with the same spacing", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [{ id: "old", name: "Red  Clay" }]);
    fireEvent.change(field, { target: { value: "Red  Clay" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["old", true]]);
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByText("Create Red Clay")).toBeNull();
  });

  it("takes the name typed literally, spacing and case alike, over the collapsed one", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "plain", name: "Red Clay" },
      { id: "old", name: "Red  Clay" },
    ]);
    fireEvent.change(field, { target: { value: "RED  CLAY" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["old", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("takes the plain name when it was typed with single spacing instead", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "plain", name: "Red Clay" },
      { id: "old", name: "Red  Clay" },
    ]);
    fireEvent.change(field, { target: { value: "Red Clay" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["plain", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
