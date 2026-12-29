/** @vitest-environment jsdom */
/**
 * THE QUICK VERBS OF A ROW SAY WHICH LETTER THEY ACT ON: two rows with the same verbs (Done, Not action) each name
 * their letter ("Mia: Rent", "Mia: Invoice") as the buttons' description, and a press stays the letter's own.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Row, type RowProps } from "../../src/mail/index.js";

afterEach(cleanup);

const done = vi.fn();
const notAction = vi.fn();
const base: Pick<RowProps, "who" | "address" | "people" | "quickAtHead" | "quicks"> = {
  who: "Mia",
  address: "mia@example.com",
  people: [],
  quickAtHead: true,
  quicks: [
    { label: "Done", icon: "check", onPress: done },
    { label: "Not action", icon: "x", onPress: notAction },
  ],
};

const row = (subject: string) => (
  <Row {...base} subject={subject} listing={{ name: `Mia: ${subject}`, selected: false }} />
);

/** The hidden words the button points at by aria-describedby, and that they are the description itself. */
function describedText(button: HTMLElement) {
  const id = button.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  const said = document.getElementById(id!);
  expect(said).not.toBeNull();
  expect(said!.hidden).toBe(true);
  return said!.textContent;
}

describe("the quick verbs of a letter say which letter", () => {
  it("describes every quick verb of each row with that row's name", () => {
    render(
      <>
        {row("Rent")}
        {row("Invoice")}
      </>,
    );
    for (const subject of ["Rent", "Invoice"]) {
      const said = `Mia: ${subject}`;
      for (const label of ["Done", "Not action"]) {
        const button = screen.getByRole("button", { name: label, description: said });
        expect(describedText(button)).toBe(said);
      }
    }
  });

  it("presses only the letter whose verb was clicked, and keeps the visible names", () => {
    render(
      <>
        {row("Rent")}
        {row("Invoice")}
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Done", description: "Mia: Invoice" }));
    expect(done.mock.calls.length).toBe(1);
    expect(notAction.mock.calls.length).toBe(0);
    expect(screen.getByRole("button", { name: "Done", description: "Mia: Invoice" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Not action", description: "Mia: Rent" })).not.toBeNull();
  });
});
