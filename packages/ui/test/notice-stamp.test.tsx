/** @vitest-environment jsdom */
/**
 * The round press of the small notice leaves its stamp where it was pressed: at once, for that notice alone, and it
 * is taken off again when its outline has breathed long enough.
 */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

afterEach(cleanup);

const later = { label: "Later", onPress: () => {}, kind: "quiet" as const };
const card = (title: string, onPress: () => void, busy = false) => (
  <Notice
    place="rail"
    title={title}
    icon="restart"
    compact="split"
    acts={[{ label: "Restart to update", onPress, busy }, later]}
  />
);
const press = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLButtonElement>("button.oh-split-press")!;

/** The end of a move, by the name its keyframes have. A window without animation events hears the prefixed name. */
function ends(el: HTMLElement, animationName: string): void {
  for (const type of ["animationend", "webkitAnimationEnd"])
    act(() => {
      el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { animationName }));
    });
}

it("is there with the press itself, and the press still counts every time", () => {
  const restart = vi.fn();
  const view = render(card("2.2.54 is ready", restart));
  expect(press(view).dataset.stamped).toBeUndefined();
  fireEvent.click(press(view));
  expect(press(view).dataset.stamped).toBe("true");
  fireEvent.click(press(view));
  expect(restart).toHaveBeenCalledTimes(2);
});

it("does not go over to another notice in the same place", () => {
  const view = render(card("2.2.54 is ready", vi.fn()));
  fireEvent.click(press(view));
  view.rerender(card("The update could not be installed", vi.fn()));
  expect(press(view).dataset.stamped).toBeUndefined();
});

it("goes when the outline has breathed long enough, and not with the move before it", () => {
  const view = render(card("2.2.54 is ready", vi.fn()));
  fireEvent.click(press(view));
  ends(press(view), "oh-split-print");
  expect(press(view).dataset.stamped).toBe("true");
  ends(press(view), "oh-split-breathe");
  expect(press(view).dataset.stamped).toBeUndefined();
});

it("leaves none while the press is busy", () => {
  const view = render(card("2.2.54 is ready", vi.fn(), true));
  fireEvent.click(press(view));
  expect(press(view).dataset.stamped).toBeUndefined();
});
