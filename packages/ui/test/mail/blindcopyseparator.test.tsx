/** @vitest-environment jsdom */
/**
 * The field label printed before a button already describing that field is said twice.
 * The reader skips the printed label; the eye keeps every character.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageHead } from "../../src/mail/Reading/MessageHead.js";

afterEach(cleanup);

const head = (people: { name: string; fieldLabel?: string; title?: string; textOnly?: boolean }[]) => (
  <MessageHead
    sender={{ name: "Anna", address: "anna@example.org" }}
    stamp={{ when: "12:00", title: "12:00", full: false }}
    to={[{ word: "To", people }]}
  />
);

describe("the field label before a blind copy", () => {
  it("hides the repeated label from the reader and keeps it for the eye", () => {
    const { rerender } = render(
      head([{ name: "Max" }, { name: "Eva", fieldLabel: "Bcc", title: "eva@example.org", onPress: vi.fn() }]),
    );
    const eva = screen.getByRole("button", { name: "Eva", description: "Bcc eva@example.org" });
    const sep = eva.previousElementSibling as HTMLElement;
    expect(sep.textContent).toBe(", Bcc ");
    expect(sep.getAttribute("aria-hidden")).toBe("true");

    rerender(
      head([{ name: "Max" }, { name: "Eva", fieldLabel: "Bcc", title: "eva@example.org", textOnly: true }]),
    );
    const plain = screen.getByText("Eva");
    expect(plain.tagName).toBe("SPAN");
    expect((plain.previousElementSibling as HTMLElement).hasAttribute("aria-hidden")).toBe(false);

    rerender(head([{ name: "Max" }, { name: "Eva" }]));
    const second = screen.getByRole("button", { name: "Eva" });
    const comma = second.previousElementSibling as HTMLElement;
    expect(comma.textContent).toBe(", ");
    expect(comma.hasAttribute("aria-hidden")).toBe(false);
  });
});
