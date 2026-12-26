/** @vitest-environment jsdom */
/**
 * A blind copy is named when tabbing to its contact button: the spoken description
 * carries the field label ahead of the title, so a Bcc recipient with the same
 * details as a direct one is no longer heard the same.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHeadPerson } from "../../src/mail/Reading/MessageHeadPerson.js";

afterEach(cleanup);

describe("a recipient field heard on focus", () => {
  it("speaks the field label before the title for a blind copy", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "sage@example.test", onPress }} />,
    );
    const button = screen.getByRole("button", { name: "Sage" });
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-description")).toBe("Bcc sage@example.test");
    rerender(<MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "Sage", onPress }} />);
    expect(button.getAttribute("aria-description")).toBe("Bcc");
  });

  it("speaks just the title where no field label is given", () => {
    render(<MessageHeadPerson person={{ name: "Sage", title: "sage@example.test" }} />);
    const button = screen.getByRole("button", { name: "Sage" });
    button.focus();
    expect(button.getAttribute("aria-description")).toBe("sage@example.test");
  });

  it("says nothing where the title equals the name and there is no field label", () => {
    render(<MessageHeadPerson person={{ name: "Sage", title: "Sage" }} />);
    const button = screen.getByRole("button", { name: "Sage" });
    button.focus();
    expect(button.hasAttribute("aria-description")).toBe(false);
  });
});
