/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AnswerSwitch } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the proposal button", () => {
  it("says it opens a dialog", () => {
    render(
      <AnswerSwitch
        label="Answer"
        answers={{ options: [{ value: "yes", label: "Yes" }], value: null }}
        propose={{ label: "Propose a time", onPress: vi.fn() }}
      />,
    );
    expect(screen.getByRole("button", { name: "Propose a time" }).getAttribute("aria-haspopup")).toBe(
      "dialog",
    );
  });

  it("leaves the ordinary answers as plain presses", () => {
    render(
      <AnswerSwitch
        label="Answer"
        answers={{ options: [{ value: "yes", label: "Yes" }], value: null }}
        propose={{ label: "Propose a time", onPress: vi.fn() }}
      />,
    );
    const yes = screen.getByRole("button", { name: "Yes" });
    expect(yes.hasAttribute("aria-haspopup")).toBe(false);
    expect(yes.getAttribute("aria-pressed")).toBe("false");
  });
});
