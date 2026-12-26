/** @vitest-environment jsdom */
/**
 * A filing button says to the eye what its press does to future mail, through the tip. To the keyboard and the
 * screen reader it said only the name: the tip is drawn for the eye and said to nobody. The tip must also stand as
 * the button's aria-description, where its words are not the name itself.
 */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";
import { RowVerbs } from "../src/mail/Lists/RowVerbs.js";
import type { RowPlaceVerb } from "../src/mail/Lists/Row.js";

afterEach(cleanup);

const LABEL = "Move sender to News · s r";
const TIP = "File this sender in News from now on";

function verbOf(over: Partial<RowPlaceVerb> = {}): RowPlaceVerb {
  return { id: "reads", icon: "news", keyHint: "s r", label: LABEL, tip: TIP, onPress: () => {}, ...over };
}

function renderWith(verb: RowPlaceVerb) {
  const view = render(<RowVerbs places={[verb]} />);
  return within(view.container).getByRole("button", { name: LABEL });
}

it("the filing button carries its tip as the description, beside the name and the hint it already has", () => {
  const onPress = vi.fn();
  const button = renderWith(verbOf({ onPress }));
  expect(button.getAttribute("aria-description")).toEqual(TIP);
  expect(button.getAttribute("data-tip")).toEqual(TIP);
  expect(button.getAttribute("data-shortcut-hint")).toEqual("s r");
  expect(onPress).not.toHaveBeenCalled();
});

it("a tip that is the name or absent adds no description, and the name stays the tip", () => {
  const same = renderWith(verbOf({ tip: LABEL }));
  expect(same.getAttribute("aria-description")).toBeNull();
  expect(same.getAttribute("data-tip")).toEqual(LABEL);
  const none = renderWith(verbOf({ tip: undefined }));
  expect(none.getAttribute("aria-description")).toBeNull();
  expect(none.getAttribute("data-tip")).toEqual(LABEL);
});
