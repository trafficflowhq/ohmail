/** @vitest-environment jsdom */
/**
 * A RENAME OVER THE SERVICE'S CEILING STAYS OPEN FOR CORRECTION. The service refuses a name over
 * the ceiling (after collapsing spaces), so the field must not save or close such a name: Save
 * stands down and Enter does nothing until the draft fits. The typed value stays editable — never
 * truncated.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { judgeTagName, type TagsModel } from "@ohmail/app-logic/tags";
import { TagRename } from "../../src/tags/TagAsks.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import tagsEn from "../../messages/tags.en.json" with { type: "json" };

const TAG = {
  id: "t1",
  accountId: "acct-1",
  name: "Alt",
  hue: "moss",
  createdAt: "2026-01-01",
};

const LONG = "x".repeat(41);
const FITS = "x".repeat(40);

function world() {
  const rename = vi.fn();
  const close = vi.fn();
  const model: Pick<TagsModel, "judge" | "rename"> = {
    judge: (id, draft) => judgeTagName([TAG], id, draft),
    rename,
  };
  render(
    <TextProvider locale="en" messages={tagsEn as Messages} timeZone="Europe/Zurich">
      <TagRename tag={TAG} model={model} close={close} />
    </TextProvider>,
  );
  return {
    field: screen.getByRole("textbox", { name: "Name" }),
    save: screen.getByRole("button", { name: "Save" }),
    close,
    rename,
  };
}

afterEach(cleanup);

describe("a tag rename longer than the service keeps stays open", () => {
  it("a name over the ceiling keeps Save down and Enter saves and closes nothing", () => {
    const { field, save, close, rename } = world();
    fireEvent.change(field, { target: { value: LONG } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(rename).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe(LONG);
  });

  it("shortened to the ceiling, Enter saves the judged name and closes once", () => {
    const { field, save, close, rename } = world();
    fireEvent.change(field, { target: { value: LONG } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: FITS } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(rename).toHaveBeenCalledWith("t1", FITS);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
