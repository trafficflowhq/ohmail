/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/index.js";

afterEach(cleanup);

const look = {
  open: true,
  label: "Attachment preview",
  name: "Harbour view",
  facts: "PDF · 84 KB",
  download: { label: "Download" },
  close: { label: "Close" },
};

type Way = { label: string; onPress: () => void };

const view = (sides: { prev?: Way; next?: Way }, page: string) => (
  <QuickLook {...look} onClose={() => {}} prev={sides.prev} next={sides.next}>
    <p>{page}</p>
  </QuickLook>
);

const both = (prev: Way, next: Way) => ({ prev, next });

describe("the preview when an arrow goes away", () => {
  it("keeps the keys inside when the arrow in use disappears, and the arrows still step back", () => {
    const prev = vi.fn();
    const next = vi.fn();
    const { rerender } = render(
      view(
        both({ label: "Previous file", onPress: prev }, { label: "Next file", onPress: next }),
        "the first file",
      ),
    );
    const nextButton = screen.getByRole("button", { name: "Next file" });
    nextButton.focus();
    fireEvent.click(nextButton);
    expect(next).toHaveBeenCalledTimes(1);
    rerender(view({ prev: { label: "Previous file", onPress: prev } }, "the last file"));
    const dialog = screen.getByRole("dialog", { name: "Attachment preview" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "ArrowLeft" });
    expect(prev).toHaveBeenCalledTimes(1);
  });

  it("keeps the keys on the dialog when a lone file takes both arrows away", () => {
    const prev = vi.fn();
    const next = vi.fn();
    const { rerender } = render(
      view(
        both({ label: "Previous file", onPress: prev }, { label: "Next file", onPress: next }),
        "the first file",
      ),
    );
    const nextButton = screen.getByRole("button", { name: "Next file" });
    nextButton.focus();
    fireEvent.click(nextButton);
    expect(next).toHaveBeenCalledTimes(1);
    rerender(view({}, "the last file"));
    const dialog = screen.getByRole("dialog", { name: "Attachment preview" });
    expect(document.activeElement).toBe(dialog);
  });

  it("leaves Close alone when the files change under it", () => {
    const prev = vi.fn();
    const next = vi.fn();
    const { rerender } = render(
      view(
        both({ label: "Previous file", onPress: prev }, { label: "Next file", onPress: next }),
        "the first file",
      ),
    );
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    rerender(view({ prev: { label: "Previous file", onPress: prev } }, "the second file"));
    expect(document.activeElement).toBe(close);
  });

  it("gives the keys back to the button that opened the preview when it closes", () => {
    let opener: HTMLElement | null = null;
    const tree = (open: boolean) => (
      <>
        <button
          type="button"
          ref={(el) => {
            opener = el;
          }}
        >
          Open the preview
        </button>
        <QuickLook {...look} open={open} onClose={() => {}} returnFocus={() => opener}>
          <p>the page</p>
        </QuickLook>
      </>
    );
    const { rerender } = render(tree(true));
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    rerender(tree(false));
    expect(document.activeElement).toBe(opener);
  });
});
