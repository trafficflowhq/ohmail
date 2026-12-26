/** @vitest-environment jsdom */
/**
 * When a letter moves, the menu says the destination folder once: the button's name is the full path where the path
 * makes the leaf clear (it equals the name, or ends in it after a slash), and the visible name and way stay.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MovePickerFolders } from "../../src/mail/Lists/MovePicker.js";

afterEach(cleanup);

const nested = { id: "under-work", name: "Bills", path: "Work/Bills" };
const folders = [
  { id: "own", name: "Bills", path: "Bills" },
  nested,
  { id: "under-work-parent", name: "Bills", path: "Work" },
];

describe("the Move menu's folder paths", () => {
  it("names each folder button by its path, said once", () => {
    render(<MovePickerFolders folders={folders} />);
    expect(screen.getByRole("menuitem", { name: "Bills" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Work/Bills" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Bills Work" })).toBeTruthy();
  });

  it("keeps the way and the leaf inside the nested button", () => {
    render(<MovePickerFolders folders={[nested]} />);
    const button = screen.getByRole("menuitem");
    expect(button.querySelector("small")?.textContent).toBe("Work/Bills");
    expect(button.querySelector(".oh-movepicker-name")?.textContent).toBe("Bills");
  });
});
