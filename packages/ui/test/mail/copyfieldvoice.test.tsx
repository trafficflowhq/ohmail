/** @vitest-environment jsdom */
/**
 * A compact recipient says the field the head chose for speech (spokenField) before
 * the visible label, and keeps the rest of the description as it was.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageHeadPerson } from "../../src/mail/Reading/MessageHeadPerson.js";

afterEach(cleanup);

describe("a compact recipient speaks the field the head picked", () => {
  it("prefers spokenField over fieldLabel, and keeps it without aria-description", () => {
    const { rerender } = render(
      <MessageHeadPerson person={{ name: "Sage", spokenField: "cc", title: "Sage" }} />,
    );
    const button = screen.getByRole("button", { name: "Sage", description: "cc" });
    rerender(<MessageHeadPerson person={{ name: "Sage", spokenField: "cc", title: "Team" }} />);
    button.removeAttribute("aria-description");
    expect(screen.getByRole("button", { name: "Sage", description: "cc Team" })).toBe(button);
  });

  it("falls back to fieldLabel when there is no spokenField", () => {
    const { rerender } = render(
      <MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "Sage" }} />,
    );
    rerender(<MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "Team" }} />);
    expect(screen.getByRole("button", { name: "Sage", description: "Bcc Team" }));
  });
});
