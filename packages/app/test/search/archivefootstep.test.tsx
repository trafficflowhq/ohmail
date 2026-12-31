/**
 * The results pane keeps its footing when the continue search press leaves: the press and the walk it starts
 * share one line, so once the line unmounts the keyboard lands on the pane instead of dropping to the page.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { useSearchResultFocus } from "../../src/search/result-focus.js";
import { SearchVerdictLine } from "../../src/search/SearchVerdictLine.js";
import type { SaidLine } from "../../src/search/verdict-words.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

function Pane({ lines, onContinue }: { lines: readonly SaidLine[]; onContinue: () => void }) {
  const paneRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  const focus = useSearchResultFocus(null, false, paneRef, boxRef);
  const model = { nearEnd: onContinue, scrollerRef: paneRef } as unknown as SearchListModel;
  return (
    <div>
      <input aria-label="note" ref={boxRef} />
      <div ref={paneRef} tabIndex={-1} {...focus}>
        <SearchVerdictLine model={model} lines={lines} />
      </div>
    </div>
  );
}

function wrap(view: React.ReactNode) {
  return (
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      {view}
    </TextProvider>
  );
}

const walking: readonly SaidLine[] = [{ say: "Older mail may contain more matches.", further: true }];

afterEach(cleanup);

it("hands focus to the pane when the continue search press leaves", () => {
  const onContinue = vi.fn();
  const { rerender, container } = render(wrap(<Pane lines={walking} onContinue={onContinue} />));
  const paneElement = container.querySelector<HTMLDivElement>("div[tabindex='-1']")!;
  const press = screen.getByRole("button", { name: "Continue search" });
  press.focus();
  expect(document.activeElement).toBe(press);
  press.click();
  expect(onContinue).toHaveBeenCalledTimes(1);

  rerender(wrap(<Pane lines={[]} onContinue={onContinue} />));
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.activeElement).toBe(paneElement);
});

it("leaves focus in the note field outside the pane", () => {
  const onContinue = vi.fn();
  const { rerender } = render(wrap(<Pane lines={walking} onContinue={onContinue} />));
  const press = screen.getByRole("button", { name: "Continue search" });
  press.focus();
  const note = screen.getByRole("textbox", { name: "note" });
  note.focus();
  expect(document.activeElement).toBe(note);

  rerender(wrap(<Pane lines={[]} onContinue={onContinue} />));
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.activeElement).toBe(note);
});
