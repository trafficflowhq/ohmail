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

const query = "Bu\u0308ro\x20\x20West";

describe("Enter picks the tag the typed spelling points at", () => {
  it("takes the double-spaced name over the plain one typed before it", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "plain", name: "B\u00fcro West" },
      { id: "old", name: "B\u00fcro\x20\x20West" },
    ]);
    fireEvent.change(field, { target: { value: query } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["old", true]]);
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Create /)).toBeNull();
  });

  it("takes the name spelled exactly as typed, accent and spacing alike, over the one beside it", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "old", name: "B\u00fcro\x20\x20West" },
      { id: "typed", name: "Bu\u0308ro\x20\x20West" },
    ]);
    fireEvent.change(field, { target: { value: query } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["typed", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
