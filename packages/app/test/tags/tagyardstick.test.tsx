/** @vitest-environment jsdom */
/**
 * An overlong rename says why Save stands down: the field carries a description and one live status
 * reads the localized sentence while the draft is over the ceiling; back within the ceiling both go
 * quiet again and Save lifts.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { judgeTagName, type TagsModel } from "@ohmail/app-logic/tags";
import { TagRename } from "../../src/tags/TagAsks.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import tagsDe from "../../messages/tags.de.json" with { type: "json" };

const TAG = {
  id: "t1",
  accountId: "acct-1",
  name: "Alt",
  hue: "moss",
  createdAt: "2026-01-01",
};

const OVER = "x".repeat(41);
/* Nineteen x, three spaces and twenty y: the judged name collapses the run to one space, forty long. */
const SPACED = "x".repeat(19) + "   " + "y".repeat(20);
const JUDGED = "x".repeat(19) + " " + "y".repeat(20);

function world(locale: "en" | "de") {
  const rename = vi.fn();
  const close = vi.fn();
  const model: Pick<TagsModel, "judge" | "rename"> = {
    judge: (id, draft) => judgeTagName([TAG], id, draft),
    rename,
  };
  render(
    <TextProvider
      locale={locale}
      messages={(locale === "en" ? tagsEn : tagsDe) as Messages}
      timeZone="Europe/Zurich"
    >
      <TagRename tag={TAG} model={model} close={close} />
    </TextProvider>,
  );
  return {
    field: screen.getByRole("textbox", { name: "Name" }),
    save: screen.getByRole("button", { name: locale === "en" ? "Save" : "Speichern" }),
    rename,
  };
}

afterEach(cleanup);

describe("a rename over the ceiling hears why save is unavailable", () => {
  it.each([
    ["en", "Use 40 characters or fewer."],
    ["de", "Verwende höchstens 40 Zeichen."],
  ] as const)("the %s sentence describes the field and the one status reads it", (locale, sentence) => {
    const { field, save } = world(locale);
    fireEvent.change(field, { target: { value: OVER } });
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(sentence);
    expect(field.getAttribute("aria-describedby")).toBe(screen.getByRole("status").id);
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it("back within the ceiling the description and status go quiet and save lifts", () => {
    const { field, save, rename } = world("en");
    fireEvent.change(field, { target: { value: OVER } });
    fireEvent.change(field, { target: { value: SPACED } });
    expect(screen.getByRole("status").textContent).toBe("");
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(rename).toHaveBeenCalledWith("t1", JUDGED);
  });
});
