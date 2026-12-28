/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TagsPane, tagsState, type TagsModel } from "../../src/settings/tags/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsTagsEn from "../../messages/settings-tags.en.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };

const WORDS: Messages = {
  settings: settingsEn.settings,
  ...settingsTagsEn,
  ...tagsEn,
} as Messages;
const S = settingsEn.settings;
const LONG = "International conference travel expenses 2026";
const TOO_LONG = "Use 40 characters or fewer.";

function verbs() {
  return { create: vi.fn(), rename: vi.fn(), recolour: vi.fn(), remove: vi.fn() };
}
function mount(model: TagsModel, at?: { rename?: string }) {
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <TagsPane model={model} at={at} />
    </TextProvider>,
  );
}
const newField = () => screen.getByRole("textbox", { name: S.tagNew }) as HTMLInputElement;
const addButton = () => screen.getByRole("button", { name: S.tagAdd }) as HTMLButtonElement;
const renameField = () => screen.getByRole("textbox", { name: S.tagRename }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: S.tagSave }) as HTMLButtonElement;

afterEach(cleanup);

describe("tag names over the length ceiling stay correctable", () => {
  it("holds a too-long name in both fields, refuses it, disables Add and Save and writes nothing", () => {
    const v = verbs();
    mount({ ...tagsState(), verbs: v }, { rename: "t1" });
    fireEvent.change(renameField(), { target: { value: LONG } });
    fireEvent.change(newField(), { target: { value: LONG } });
    expect(screen.getAllByText(TOO_LONG).length).toBe(2);
    expect(addButton().hasAttribute("disabled")).toBe(true);
    expect(saveButton().hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(renameField(), { key: "Enter" });
    fireEvent.keyDown(newField(), { key: "Enter" });
    expect(v.rename).not.toHaveBeenCalled();
    expect(v.create).not.toHaveBeenCalled();
    expect(renameField().value).toBe(LONG);
    expect(newField().value).toBe(LONG);
  });

  it("adds the corrected name once its spaces collapse into the ceiling", () => {
    const v = verbs();
    mount({ ...tagsState(), verbs: v });
    fireEvent.change(newField(), { target: { value: "  International   conference travel expenses  " } });
    fireEvent.click(addButton());
    expect(v.create).toHaveBeenCalledTimes(1);
    expect(v.create).toHaveBeenCalledWith("International conference travel expenses");
    expect(newField().value).toBe("");
  });
});
