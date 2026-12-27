/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChoiceTiles, RadioLines } from "@ohmail/ui/base";
import { ContactDestinations } from "@ohmail/ui/mail";

afterEach(cleanup);

const pair = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
];

type View = { onChange: ReturnType<typeof vi.fn>; first: HTMLElement; second: HTMLElement };

function radioLines(): View {
  const onChange = vi.fn();
  render(<RadioLines label="Where" options={pair} value="a" onChange={onChange} />);
  return {
    onChange,
    first: screen.getByRole("radio", { name: "A" }),
    second: screen.getByRole("radio", { name: "B" }),
  };
}

function tiles(): View {
  const onChange = vi.fn();
  render(<ChoiceTiles label="Where" options={pair} value="a" onChange={onChange} />);
  return {
    onChange,
    first: screen.getByRole("button", { name: "A" }),
    second: screen.getByRole("button", { name: "B" }),
  };
}

function destinations(): View {
  const onChange = vi.fn();
  render(<ContactDestinations goes={{ label: "Where", value: "a", places: pair, onChange }} />);
  return {
    onChange,
    first: screen.getByRole("radio", { name: "A" }),
    second: screen.getByRole("radio", { name: "B" }),
  };
}

/** The third slot says whether the control moves the value on an arrow at all. */
const controls = [
  ["radio lines", radioLines, true],
  ["choice tiles", tiles, false],
  ["destinations", destinations, false],
] as const;

it.each(controls)(
  "%s: an arrow inside a composition moves no focus and changes no choice",
  (_name, setup) => {
    const { onChange, first } = setup();
    first.focus();
    expect(fireEvent.keyDown(first, { key: "ArrowDown", isComposing: true, cancelable: true })).toBe(true);
    expect(fireEvent.keyDown(first, { key: "ArrowRight", keyCode: 229, cancelable: true })).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(onChange).not.toHaveBeenCalled();
  },
);

it.each(controls)("%s: a plain arrow walks to the next choice", (_name, setup, moves) => {
  const { onChange, first, second } = setup();
  first.focus();
  expect(fireEvent.keyDown(first, { key: "ArrowDown", cancelable: true })).toBe(false);
  expect(document.activeElement).toBe(second);
  if (moves) {
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("b");
  } else {
    expect(onChange).not.toHaveBeenCalled();
  }
});
