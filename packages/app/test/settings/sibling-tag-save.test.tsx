/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TagsPane, tagsState, type TagsModel } from "../../src/settings/tags/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import tagsEn from "../../messages/settings-tags.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Messages = { settings: settingsEn.settings, ...tagsEn } as Messages;
const S = settingsEn.settings;

function mount(model: TagsModel) {
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <TagsPane model={model} />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("rename against a name a sibling tag holds", () => {
  it("refuses the name before the write, and the draft stays open on Enter", () => {
    const rename = vi.fn();
    mount({ ...tagsState(), verbs: { create: vi.fn(), rename, recolour: vi.fn(), remove: vi.fn() } });
    fireEvent.click(screen.getAllByRole("button", { name: S.tagRename })[0]!);
    const field = screen.getByRole("textbox", { name: S.tagRename });
    fireEvent.change(field, { target: { value: "  paperwork " } });
    expect(screen.getByText("You already have a tag called “paperwork”.")).toBeTruthy();
    expect(screen.getByRole("button", { name: S.tagSave }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(rename).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: S.tagRename })).toBeTruthy();
  });

  it("saves a case-only change of the tag's own name", () => {
    const rename = vi.fn();
    mount({ ...tagsState(), verbs: { create: vi.fn(), rename, recolour: vi.fn(), remove: vi.fn() } });
    fireEvent.click(screen.getAllByRole("button", { name: S.tagRename })[0]!);
    const field = screen.getByRole("textbox", { name: S.tagRename });
    fireEvent.change(field, { target: { value: "POTTERY PROJECT" } });
    const save = screen.getByRole("button", { name: S.tagSave }) as HTMLButtonElement;
    expect(save.hasAttribute("disabled")).toBe(false);
    fireEvent.click(save);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(rename).toHaveBeenCalledWith("t1", "POTTERY PROJECT");
  });
});
