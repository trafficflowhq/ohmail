/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockedImages } from "../../src/mail/Reading/BlockedImages.js";

afterEach(cleanup);

describe("The open images dialog carries its note as its description", () => {
  const words = {
    caption: "Images blocked",
    sentence: "Two images blocked.",
    describe: true,
    pictures: { label: "Show images", onPress: vi.fn() },
  };

  it("says the note to the open dialog and leaves the trigger withdrawn", () => {
    render(<BlockedImages {...words} open onOpen={() => {}} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", {
      name: "Images blocked",
      description: "Two images blocked.",
    });
    const noteId = dialog.getAttribute("aria-describedby");
    expect(noteId).toBeTruthy();
    const note = document.getElementById(noteId as string);
    expect(note?.getAttribute("role")).toBe("note");
    expect(note?.textContent).toBe("Two images blocked.");
    expect(note).toBe(dialog.querySelector('[role="note"]'));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show images" }));
    const trigger = screen.getByRole("button", { name: "Images blocked" });
    expect(trigger.getAttribute("aria-describedby")).toBeNull();
  });

  it("brings the chip description back when the dialog closes", () => {
    const { rerender } = render(<BlockedImages {...words} open onOpen={() => {}} onClose={() => {}} />);
    rerender(<BlockedImages {...words} open={false} onOpen={() => {}} onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Images blocked" });
    const descriptionId = trigger.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    const tip = document.getElementById(descriptionId as string);
    expect(tip?.textContent).toBe("Two images blocked.");
  });
});
