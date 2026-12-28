/**
 * The results pane keeps its footing while the search asks again: the ask-again press and its wait share one
 * line, so the wait hands focus to the pane instead of dropping it to the page.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchVerdictLine } from "../../src/search/SearchVerdictLine.js";
import { saidOf } from "../../src/search/verdict-words.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

const words = ((key: string) => key) as never;

function modelOf(verdict: unknown, retry: () => void) {
  return {
    verdict,
    indexing: false,
    found: 2,
    storeIndexing: null,
    bounded: null,
    retry,
  } as unknown as SearchListModel;
}

function pane(model: SearchListModel) {
  return (
    <div tabIndex={-1}>
      <SearchVerdictLine model={model} lines={saidOf(model, words, "en").lines} />
    </div>
  );
}

describe("the results pane keeps its footing while the search asks again", () => {
  it("hands focus to the pane when the ask-again press turns into the wait", () => {
    const retry = vi.fn();
    const answered = modelOf({ kind: "unanswered", refused: false }, retry);
    const waiting = modelOf({ kind: "searching" }, retry);
    const { rerender } = render(pane(answered));
    const paneElement = document.querySelector("div[tabindex='-1']") as HTMLElement;
    const press = screen.getByRole("button", { name: "saidAgain" });
    press.focus();
    expect(document.activeElement).toBe(press);
    press.click();
    expect(retry).toHaveBeenCalledTimes(1);

    rerender(pane(waiting));
    expect(screen.getByRole("status").textContent).toContain("saidSearching");
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(paneElement);
  });

  it("leaves focus in a note field outside the pane", () => {
    const retry = vi.fn();
    const answered = modelOf({ kind: "unanswered", refused: false }, retry);
    const waiting = modelOf({ kind: "searching" }, retry);
    const { rerender } = render(
      <div>
        <input aria-label="note" />
        {pane(answered)}
      </div>,
    );
    const note = screen.getByRole("textbox", { name: "note" });
    note.focus();
    expect(document.activeElement).toBe(note);

    rerender(
      <div>
        <input aria-label="note" />
        {pane(waiting)}
      </div>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(note);
  });
});
