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

const SS = "Stra\u00dfe";
const PLAIN = `${SS} West`;
const OLD = `${SS}\x20\x20West`;

describe("Enter picks the tag the typed spacing points at", () => {
  it("takes the double-spaced name over the single-spaced one typed before it", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "plain", name: PLAIN },
      { id: "old", name: OLD },
    ]);
    fireEvent.change(field, { target: { value: "Strasse\x20\x20West" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["old", true]]);
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Create /)).not.toBeNull();
  });

  it("takes the single-spaced name when that is what was typed", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "old", name: OLD },
      { id: "plain", name: PLAIN },
    ]);
    fireEvent.change(field, { target: { value: "Strasse West" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["plain", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
