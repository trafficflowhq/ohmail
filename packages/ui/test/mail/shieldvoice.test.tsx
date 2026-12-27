/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BlockedImages } from "../../src/mail/Reading/BlockedImages.js";

afterEach(cleanup);

describe("The blocked-image sentence is said once while the dialog is open", () => {
  const words = { caption: "Images blocked", sentence: "Two images blocked.", describe: true };

  it("withdraws the chip description while the dialog is open", () => {
    const view = (open: boolean) => (
      <BlockedImages {...words} open={open} onOpen={() => {}} onClose={() => {}} />
    );
    const { rerender } = render(view(false));
    const closed = screen.getByRole("button", { name: "Images blocked" });
    const descriptionId = closed.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId as string).textContent).toBe("Two images blocked.");

    rerender(view(true));
    const open = screen.getByRole("button", { name: "Images blocked" });
    expect(open.getAttribute("aria-describedby")).toBeNull();
    expect(open.getAttribute("aria-description")).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Images blocked" });
    const notes = dialog.querySelectorAll('[role="note"]');
    expect(notes.length).toBe(1);
    expect(notes[0].textContent).toBe("Two images blocked.");
  });

  it("brings the description back when the dialog closes", () => {
    const view = (open: boolean) => (
      <BlockedImages {...words} open={open} onOpen={() => {}} onClose={() => {}} />
    );
    const { rerender } = render(view(true));
    rerender(view(false));
    const button = screen.getByRole("button", { name: "Images blocked" });
    const descriptionId = button.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId as string).textContent).toBe("Two images blocked.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
