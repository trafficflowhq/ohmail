/** @vitest-environment jsdom */
/**
 * A blind copy and a stamp carry their description even where the aria-description
 * attribute is removed to model an older reader: the words stay reachable through
 * the hidden node the description points at.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageHeadPerson } from "../../src/mail/Reading/MessageHeadPerson.js";
import { HeadStamp } from "../../src/mail/Reading/MessageHeadStamp.js";

afterEach(cleanup);

describe("the head description a blind reader hears without aria-description", () => {
  it("keeps the field label, address and full date behind the attribute", () => {
    render(
      <>
        <MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "sage@example.test" }} />
        <HeadStamp
          stamp={{ when: "10:30", full: false, title: "Monday 28 December 10:30" }}
          staticMetadata={false}
        />
      </>,
    );
    const personButton = screen.getByRole("button", { name: "Sage" });
    const stampButton = screen.getByRole("button", { name: "10:30" });
    personButton.removeAttribute("aria-description");
    stampButton.removeAttribute("aria-description");
    expect(screen.getByRole("button", { name: "Sage", description: "Bcc sage@example.test" })).toBe(
      personButton,
    );
    expect(screen.getByRole("button", { name: "10:30", description: "Monday 28 December 10:30" })).toBe(
      stampButton,
    );
  });

  it("carries no description at all where the words are empty", () => {
    const { rerender } = render(
      <MessageHeadPerson person={{ name: "Sage", fieldLabel: "Bcc", title: "Sage" }} />,
    );
    const button = screen.getByRole("button", { name: "Sage" });
    rerender(<MessageHeadPerson person={{ name: "Sage", title: "Sage" }} />);
    expect(screen.getByRole("button", { name: "Sage" })).toBe(button);
    expect(button.hasAttribute("aria-description")).toBe(false);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });
});
