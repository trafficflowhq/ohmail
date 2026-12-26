/**
 * The verdict line keeps keyboard focus when the reason behind it changes: a change of text alone must not
 * unplug the focused press, while a change of press must replace the control.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchVerdictLine } from "../../src/search/SearchVerdictLine.js";
import type { SaidLine } from "../../src/search/verdict-words.js";

vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

describe("the verdict line keeps its place under a keyboard", () => {
  it("keeps the focused ask-again press when the reason changes", () => {
    const firstRetry = vi.fn();
    const { rerender } = render(
      <SearchVerdictLine
        model={{ retry: firstRetry } as unknown as SearchListModel}
        lines={[{ say: "scopeUnanswered", warn: true, again: true } as SaidLine]}
      />,
    );
    const focused = screen.getByRole("button", { name: "saidAgain" });
    focused.focus();
    expect(document.activeElement).toBe(focused);

    const secondRetry = vi.fn();
    rerender(
      <SearchVerdictLine
        model={{ retry: secondRetry } as unknown as SearchListModel}
        lines={[{ say: "scopeFailed", warn: true, again: true } as SaidLine]}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "saidAgain" }));
    expect(screen.getByRole("status").textContent).toContain("scopeFailed");
    screen.getByRole("button", { name: "saidAgain" }).click();
    expect(secondRetry).toHaveBeenCalledTimes(1);
    expect(firstRetry).not.toHaveBeenCalled();
  });

  it("keeps the focused continue press while the reading line joins ahead of it", () => {
    const nearEnd = vi.fn();
    const { rerender } = render(
      <SearchVerdictLine
        model={{ nearEnd } as unknown as SearchListModel}
        lines={[{ say: "saidBoundedEmpty", further: true } as SaidLine]}
      />,
    );
    const focused = screen.getByRole("button", { name: "saidBoundedFurther" });
    focused.focus();
    expect(document.activeElement).toBe(focused);

    rerender(
      <SearchVerdictLine
        model={{ nearEnd } as unknown as SearchListModel}
        lines={[
          { say: "Indexing", busy: true } as SaidLine,
          { say: "saidCutShort", further: true } as SaidLine,
        ]}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "saidBoundedFurther" }));
    expect(screen.getByText("Indexing")).toBeTruthy();
    screen.getByRole("button", { name: "saidBoundedFurther" }).click();
    expect(nearEnd).toHaveBeenCalledTimes(1);
  });

  it("replaces the control when the press changes from continue to ask-again", () => {
    const model = { nearEnd: vi.fn(), retry: vi.fn() } as unknown as SearchListModel;
    const { rerender } = render(
      <SearchVerdictLine model={model} lines={[{ say: "saidBoundedEmpty", further: true } as SaidLine]} />,
    );
    rerender(
      <SearchVerdictLine
        model={model}
        lines={[{ say: "scopeUnanswered", warn: true, again: true } as SaidLine]}
      />,
    );
    expect(screen.queryByRole("button", { name: "saidBoundedFurther" })).toBeNull();
    expect(screen.getByRole("button", { name: "saidAgain" })).toBeTruthy();
  });
});
