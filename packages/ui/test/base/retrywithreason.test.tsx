/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefusalLine } from "../../src/base/Feedback/RefusalLine.js";
import { WarnRow } from "../../src/mail/Reading/WarnRow.js";

afterEach(cleanup);

describe("a try-again button says what it retries", () => {
  it("each refusal describes its own button with its own sentence", () => {
    const letter = vi.fn();
    render(
      <>
        <RefusalLine way={{ label: "Try again", onPress: () => {} }}>Calendar unavailable</RefusalLine>
        <RefusalLine way={{ label: "Try again", onPress: () => {} }}>Older mail unavailable</RefusalLine>
        <WarnRow way={{ label: "Try again", onPress: letter }}>Letter could not load</WarnRow>
      </>,
    );
    expect(
      screen.getByRole("button", { name: "Try again", description: "Calendar unavailable" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Try again", description: "Older mail unavailable" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Try again", description: "Letter could not load" }),
    ).toBeTruthy();
  });

  it("pressing one line presses only its own way, and words that match the label leave no description", () => {
    const calendar = vi.fn();
    const older = vi.fn();
    const letter = vi.fn();
    const view = render(
      <>
        <RefusalLine way={{ label: "Try again", onPress: calendar }}>Calendar unavailable</RefusalLine>
        <RefusalLine way={{ label: "Try again", onPress: older }}>Older mail unavailable</RefusalLine>
        <WarnRow way={{ label: "Try again", onPress: letter }}>Letter could not load</WarnRow>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again", description: "Older mail unavailable" }));
    expect(older).toHaveBeenCalledTimes(1);
    expect(calendar).not.toHaveBeenCalled();
    expect(letter).not.toHaveBeenCalled();
    view.rerender(<WarnRow way={{ label: "Try again", onPress: letter }}>Try again</WarnRow>);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.hasAttribute("aria-describedby")).toBe(false);
  });
});
