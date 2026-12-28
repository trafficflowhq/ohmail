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

const SHARP = "Stra\u00dfe";
const PLAIN = "Strasse";
const HIDDEN_BREAK = `Stra\u200b${PLAIN.slice(4)}`;

describe("Pasted text with hidden breaks matches the visible name", () => {
  it("counts the visible spelling as taken instead of offering a third tag", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "sharp", name: SHARP },
      { id: "plain", name: PLAIN },
    ]);
    fireEvent.change(field, { target: { value: HIDDEN_BREAK } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByText(/^Create /)).toBeNull();
    expect(onToggle.mock.calls).toEqual([["plain", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps Create for a mere ss/ß fold and Enter still picks the folded tag", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [{ id: "sharp", name: SHARP }]);
    fireEvent.change(field, { target: { value: PLAIN } });
    expect(screen.queryByText(/^Create /)).not.toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["sharp", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("picks the tag with the same spaces when two names look alike", () => {
    const onToggle = vi.fn();
    const field = picker(onToggle, vi.fn(), [
      { id: "two", name: "New\u200b  York" },
      { id: "one", name: "New\u200b York" },
    ]);
    fireEvent.change(field, { target: { value: "New York" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["one", true]]);
  });
});
