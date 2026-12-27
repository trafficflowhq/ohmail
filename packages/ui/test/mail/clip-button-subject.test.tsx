/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message } from "../../src/mail/index.js";

afterEach(cleanup);

const pair = (clip: (subject: string) => NonNullable<Parameters<typeof Message>[0]["clip"]>) => (
  <>
    <Message head={null} subject="Weather" clip={clip("Weather")}>
      Letter
    </Message>
    <Message head={null} subject="Trains" clip={clip("Trains")}>
      Letter
    </Message>
  </>
);

describe("a clip control is described by the subject of its letter", () => {
  it("each unpositioned Expand button carries its own subject as its description", () => {
    const { rerender } = render(pair(() => ({ open: false, word: "Expand", incomplete: true })));
    expect(screen.getByRole("button", { name: "Expand", description: "Weather" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand", description: "Trains" })).toBeTruthy();
    rerender(pair(() => ({ open: false, word: "Read in full", goes: true, incomplete: true })));
    expect(screen.getByRole("button", { name: "Read in full", description: "Weather" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Read in full", description: "Trains" })).toBeTruthy();
  });

  it("without a subject the Expand button keeps no description", () => {
    render(
      <Message head={null} clip={{ open: false, word: "Expand", incomplete: true }}>
        Letter
      </Message>,
    );
    const button = screen.getByRole("button", { name: "Expand" });
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });
});
