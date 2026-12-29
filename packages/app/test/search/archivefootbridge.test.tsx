/**
 * Continuing an unfinished search keeps the keyboard in the results pane: the continue-search press and the
 * wait it turns into share one line, so the wait hands focus to the pane instead of dropping it to the page.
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

function modelOf(verdict: unknown, nearEnd: () => void, bounded: number | null) {
  return {
    verdict,
    indexing: false,
    found: 0,
    storeIndexing: null,
    bounded,
    nearEnd,
  } as unknown as SearchListModel;
}

function pane(model: SearchListModel) {
  return (
    <div tabIndex={-1}>
      <SearchVerdictLine model={model} lines={saidOf(model, words, "en").lines} />
    </div>
  );
}

describe("continuing an unfinished search keeps the keyboard in the pane", () => {
  it("hands focus to the pane when the continue-search press turns into the wait", () => {
    const nearEnd = vi.fn();
    const paused = modelOf({ kind: "unfinished" }, nearEnd, 0);
    const waiting = modelOf({ kind: "searching" }, nearEnd, null);
    const { rerender } = render(pane(paused));
    const paneElement = document.querySelector("div[tabindex='-1']") as HTMLElement;
    const press = screen.getByRole("button", { name: "saidBoundedFurther" });
    press.focus();
    expect(document.activeElement).toBe(press);
    press.click();
    expect(nearEnd).toHaveBeenCalledTimes(1);

    rerender(pane(waiting));
    expect(screen.getByRole("status").textContent).toContain("saidSearching");
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(paneElement);
  });

  it("leaves focus in a field outside the pane", () => {
    const nearEnd = vi.fn();
    const paused = modelOf({ kind: "unfinished" }, nearEnd, 0);
    const waiting = modelOf({ kind: "searching" }, nearEnd, null);
    const { rerender } = render(
      <div>
        <input aria-label="note" />
        {pane(paused)}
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
