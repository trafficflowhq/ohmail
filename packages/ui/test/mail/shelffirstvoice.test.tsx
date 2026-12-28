/** @vitest-environment jsdom */
/**
 * THE FIND FIELD NAMES WHAT ENTER OPENS. A focused find line says the best folder and the mailbox it lies in, once
 * each, so a reader hears where the press goes; when nothing matches, there is nothing to promise and no word.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolderFold, type FoldFolder } from "../../src/mail/Lists/FolderFold.js";

afterEach(cleanup);

const HOME = { id: "h", name: "Tax", hint: "2026" };
const OFFICE = { id: "o", name: "Tax" };

function fold(
  groups: readonly { mailbox?: string; folders: readonly FoldFolder[] }[],
  onOpen: (id: string) => void,
) {
  return (
    <FolderFold label="Folders" find={{ label: "Find", value: "Tax" }} groups={groups} onOpen={onOpen} />
  );
}

function describedText(line: HTMLElement): string | null {
  const id = line.getAttribute("aria-describedby");
  if (!id) return null;
  return document.getElementById(id)?.textContent ?? null;
}

function countOf(text: string, word: string): number {
  return text.split(word).length - 1;
}

describe("the folder fold's find line says what Enter opens", () => {
  it("names the best folder and its mailbox once each, and Enter opens it", () => {
    const onOpen = vi.fn();
    render(
      fold(
        [{ folders: [] }, { mailbox: "Home", folders: [HOME] }, { mailbox: "Office", folders: [OFFICE] }],
        onOpen,
      ),
    );
    const line = screen.getByRole("textbox", { name: "Find" });
    const words = describedText(line);
    expect(words).toBeTruthy();
    expect(countOf(words as string, "Tax")).toBe(1);
    expect(countOf(words as string, "2026")).toBe(1);
    expect(countOf(words as string, "Home")).toBe(1);
    expect(words).not.toContain("Office");
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("h");
  });

  it("follows a rerender to another mailbox, and stays quiet with nothing left", () => {
    const onOpen = vi.fn();
    const { rerender } = render(fold([{ mailbox: "Office", folders: [OFFICE] }], onOpen));
    const line = screen.getByRole("textbox", { name: "Find" });
    expect(describedText(line)).toBe("Tax, Office");
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith("o");
    rerender(fold([], onOpen));
    expect(screen.getByRole("textbox", { name: "Find" }).getAttribute("aria-describedby")).toBeNull();
    fireEvent.keyDown(line, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
