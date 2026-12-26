/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BlockedImages } from "../../src/mail/Reading/BlockedImages.js";

afterEach(cleanup);

describe("Show images inside the blocked dialog", () => {
  const words = { caption: "Images blocked", sentence: "No pictures" };

  it("offers Show images as a button of the dialog, not a menu item", () => {
    const calls: string[] = [];
    const view = (open: boolean) => (
      <BlockedImages
        {...words}
        pictures={{ label: "Show images", onPress: () => calls.push("show") }}
        open={open}
        onOpen={() => {}}
        onClose={() => calls.push("close")}
      />
    );
    const { rerender } = render(view(false));
    rerender(view(true));
    const card = screen.getByRole("dialog", { name: "Images blocked" });
    const button = within(card).getByRole("button", { name: "Show images" });
    expect(within(card).queryByRole("menuitem")).toBeNull();
    fireEvent.click(button);
    expect(calls).toEqual(["close", "show"]);
  });

  it("keeps only the note when there is no pictures action", () => {
    const view = (open: boolean) => (
      <BlockedImages {...words} open={open} onOpen={() => {}} onClose={() => {}} />
    );
    const { rerender } = render(view(false));
    rerender(view(true));
    const card = screen.getByRole("dialog", { name: "Images blocked" });
    expect(within(card).getByRole("note").textContent).toBe("No pictures");
    expect(within(card).queryByRole("button")).toBeNull();
  });
});
