/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Row, type RowProps } from "../../src/mail/index.js";

/**
 * A list has one tab stop: the arrows walk its rows, and Tab goes through the buttons of the row the list
 * stands at. A row the list does not stop at keeps its buttons out of the Tab order.
 */
afterEach(cleanup);

const fest = { name: "Makers Fest", address: "hello@makersfest.example" };
const base: RowProps = {
  who: "Makers Fest",
  address: fest.address,
  people: [fest],
  subject: "Your talk is on the programme",
  preview: "It made the final programme.",
  when: "08:47",
};
const listing = (stop?: boolean) => ({
  name: "Makers Fest: Your talk is on the programme",
  selected: false,
  ...(stop === undefined ? {} : { stop }),
});
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];

const withButtons = (stop?: boolean) =>
  render(
    <Row
      {...base}
      selection={{ label: "Pick the letter", active: false, onPress: vi.fn() }}
      places={[
        { id: "receipts", label: "Receipts", icon: "check", onPress: vi.fn() },
        { id: "news", label: "News", icon: "check", onPress: vi.fn() },
      ]}
      turn={{ label: "Done", icon: "check", onPress: vi.fn() }}
      listing={listing(stop)}
    />,
  );

it("a row the list does not stop at holds its four buttons at tab index minus one", () => {
  withButtons(false);
  expect(buttons()).toHaveLength(4);
  for (const button of buttons()) expect(button.getAttribute("tabindex")).toBe("-1");
});

it("the row the list stops at keeps its buttons with no tab index", () => {
  withButtons(true);
  expect(buttons()).toHaveLength(4);
  for (const button of buttons()) expect(button.hasAttribute("tabindex")).toBe(false);
});

it("a row with no listing keeps its buttons with no tab index", () => {
  withButtons(undefined);
  expect(buttons()).toHaveLength(4);
  for (const button of buttons()) expect(button.hasAttribute("tabindex")).toBe(false);
});

it("the place face of a row the list does not stop at leaves the tab order and still takes a press", () => {
  const press = vi.fn();
  render(
    <Row
      {...base}
      place={{
        word: "News",
        accept: { label: "Take the suggestion" },
        choices: [
          { word: "Receipts", icon: "check", label: "File to Receipts", suggested: true, onPress: press },
          { word: "News", icon: "check", label: "File to News", suggested: false, onPress: vi.fn() },
        ],
      }}
      listing={listing(false)}
    />,
  );
  const found = buttons();
  expect(found).toHaveLength(3);
  for (const button of found) expect(button.getAttribute("tabindex")).toBe("-1");
  fireEvent.click(screen.getByRole("button", { name: "File to Receipts" }));
  expect(press).toHaveBeenCalledTimes(1);
});
