/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListLine } from "../../src/mail/Lists/ListLine.js";

afterEach(() => cleanup());

describe("a retry press that turns the line into a reading", () => {
  it("keeps the keyboard in the scroll box while the line reads", () => {
    const retry = vi.fn();
    const { rerender } = render(
      <div tabIndex={-1}>
        <ListLine act={{ label: "Retry", onPress: retry }}>Unavailable</ListLine>
      </div>,
    );
    const box = document.querySelector<HTMLElement>('div[tabindex="-1"]');
    expect(box).not.toBeNull();
    const button = screen.getByRole("button", { name: "Retry" });
    button.focus();
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender(
      <div tabIndex={-1}>
        <ListLine busy>Searching</ListLine>
      </div>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(document.activeElement).toBe(box);
  });

  it("leaves focus on a control the person moved to", () => {
    const { rerender } = render(
      <>
        <div tabIndex={-1}>
          <ListLine act={{ label: "Retry", onPress: () => {} }}>Unavailable</ListLine>
        </div>
        <button type="button">Elsewhere</button>
      </>,
    );
    screen.getByRole("button", { name: "Retry" }).focus();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    rerender(
      <>
        <div tabIndex={-1}>
          <ListLine busy>Searching</ListLine>
        </div>
        <button type="button">Elsewhere</button>
      </>,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(document.activeElement).toBe(elsewhere);
  });
});
