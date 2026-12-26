/** @vitest-environment jsdom */
/** Clearing the last picked letter still says the count it held, until something else changes. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SelectionFoot } from "../../src/place-list/SelectionFoot.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import words from "../../messages/ohbox.en.json";

afterEach(cleanup);

function seat(initial: number) {
  const seatAt = (count: number) =>
    render(
      <TextProvider locale="en" messages={words as Messages} timeZone="UTC">
        <SelectionFoot selection={{ count }}>{null}</SelectionFoot>
      </TextProvider>,
    );
  const view = seatAt(initial);
  return (count: number) =>
    view.rerender(
      <TextProvider locale="en" messages={words as Messages} timeZone="UTC">
        <SelectionFoot selection={{ count }}>{null}</SelectionFoot>
      </TextProvider>,
    );
}

const regions = () => document.querySelectorAll('span[aria-live="polite"][aria-atomic="true"]');

it("clearing the last letter keeps the count shown on the same region", () => {
  const change = seat(0);
  const region = regions()[0]!;
  expect(region.textContent).toBe("");
  change(2);
  expect(region.textContent).toBe("2 selected");
  change(0);
  expect(region.textContent).toBe("0 selected");
  expect(regions()).toHaveLength(1);
  expect(regions()[0]).toBe(region);
});

it("one letter is announced, and one polite region stands", () => {
  const change = seat(0);
  change(1);
  expect(regions()).toHaveLength(1);
  expect(regions()[0]!.textContent).toBe("1 selected");
});
