/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickLook } from "../../src/mail/index.js";

afterEach(cleanup);

describe("the preview while a retry fetches the file", () => {
  it("gives the dialog the keys when Fetching replaces the Retry button", () => {
    const nextSpy = vi.fn();
    const retrySpy = vi.fn();
    const view = (body: ReactNode) => (
      <QuickLook
        open
        label="Preview"
        close={{ label: "Close" }}
        name="Report.pdf"
        facts="PDF"
        onClose={vi.fn()}
        next={{ label: "Next file", onPress: nextSpy }}
      >
        {body}
      </QuickLook>
    );
    const { rerender } = render(
      view(
        <div>
          <button onClick={retrySpy}>Retry</button>
        </div>,
      ),
    );
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    expect(retrySpy).toHaveBeenCalledTimes(1);
    rerender(view(<p role="status">Fetching</p>));
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(nextSpy).toHaveBeenCalledTimes(1);
  });

  it("leaves Close focused when Fetching replaces the Retry button", () => {
    const nextSpy = vi.fn();
    const view = (body: ReactNode) => (
      <QuickLook
        open
        label="Preview"
        close={{ label: "Close" }}
        name="Report.pdf"
        facts="PDF"
        onClose={vi.fn()}
        next={{ label: "Next file", onPress: nextSpy }}
      >
        {body}
      </QuickLook>
    );
    const { rerender } = render(
      view(
        <div>
          <button>Retry</button>
        </div>,
      ),
    );
    screen.getByRole("button", { name: "Retry" }).focus();
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    rerender(view(<p role="status">Fetching</p>));
    expect(document.activeElement).toBe(close);
  });
});
