/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagPicker } from "../../src/tags/TagPicker.js";
import { TextProvider } from "../../src/text/index.js";
import { narrow } from "../../src/palette/narrow.js";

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

describe("Greek and German tag names match the typed prefix", () => {
  it("offers the Greek and German tags for their typed prefixes in the picker and the palette", () => {
    const field = picker(vi.fn(), vi.fn(), [
      { id: "kos", name: "ΚΟΣΜΟΣ" },
      { id: "str", name: "Straße" },
    ]);
    fireEvent.change(field, { target: { value: "ΚΟΣ" } });
    expect(screen.getByText("ΚΟΣΜΟΣ")).toBeTruthy();
    expect(narrow([{ label: "ΚΟΣΜΟΣ" }], "ΚΟΣ").map((row) => row.label)).toEqual(["ΚΟΣΜΟΣ"]);
    fireEvent.change(field, { target: { value: "STRASSE" } });
    expect(screen.getByText("Straße")).toBeTruthy();
    expect(narrow([{ label: "Straße" }], "STRASSE").map((row) => row.label)).toEqual(["Straße"]);
  });

  it("takes the Strasse tag when both spellings sit beside Straße and STRASSE is typed", () => {
    const onToggle = vi.fn();
    const onCreate = vi.fn();
    const field = picker(onToggle, onCreate, [
      { id: "sharp", name: "Straße" },
      { id: "double", name: "Strasse" },
    ]);
    fireEvent.change(field, { target: { value: "STRASSE" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onToggle.mock.calls).toEqual([["double", true]]);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
