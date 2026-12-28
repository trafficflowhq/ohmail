/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "../../src/base/Primitives/Button.js";
import { GroupHeading } from "../../src/mail/Lists/GroupHeading.js";
import { HeadStamp } from "../../src/mail/Reading/MessageHeadStamp.js";

afterEach(cleanup);

/** jsdom does not click on Enter by itself: a press counts only while the keydown stands uncancelled. */
function holdEnter(button: HTMLElement): boolean {
  const first = fireEvent.keyDown(button, { key: "Enter", repeat: false });
  if (first) fireEvent.click(button);
  const second = fireEvent.keyDown(button, { key: "Enter", repeat: true });
  if (second) fireEvent.click(button);
  return second;
}

it("the letter stamp turns its face once while Enter is held", () => {
  const onPress = vi.fn();
  const { container } = render(
    <HeadStamp stamp={{ when: "Today", title: "Monday", full: false, onPress }} />,
  );
  const button = container.querySelector("button.oh-messagehead-stamp")!;
  expect(holdEnter(button)).toBe(false);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("the group heading folds once while Enter is held", () => {
  const onPress = vi.fn();
  const { container } = render(
    <GroupHeading expanded={false} onPress={onPress}>
      Work
    </GroupHeading>,
  );
  const button = container.querySelector("button.oh-groupheading-fold")!;
  expect(holdEnter(button)).toBe(false);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("a button that shows and hides in place opens once while Enter is held", () => {
  const onPress = vi.fn();
  const { container } = render(
    <Button expanded onPress={onPress}>
      All
    </Button>,
  );
  const button = container.querySelector("button")!;
  expect(holdEnter(button)).toBe(false);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("a key that finishes a composition still reaches an expanded button", () => {
  const { container } = render(<Button expanded>All</Button>);
  const button = container.querySelector("button")!;
  expect(fireEvent.keyDown(button, { key: "Enter", repeat: true, keyCode: 229 })).toBe(true);
});

it("a plain button keeps every repeated Enter", () => {
  const { container } = render(<Button>Next</Button>);
  const button = container.querySelector("button")!;
  expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(true);
});
