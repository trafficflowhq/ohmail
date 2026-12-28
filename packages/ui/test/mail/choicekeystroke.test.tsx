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

type View = { onChange: ReturnType<typeof vi.fn>; second: HTMLElement };

function radioLines(): View {
  const onChange = vi.fn();
  render(<RadioLines label="Where" options={pair} value="a" onChange={onChange} />);
  return { onChange, second: screen.getByRole("radio", { name: "B" }) };
}

function tiles(): View {
  const onChange = vi.fn();
  render(<ChoiceTiles label="Where" options={pair} value="a" onChange={onChange} />);
  return { onChange, second: screen.getByRole("button", { name: "B" }) };
}

function destinations(): View {
  const onChange = vi.fn();
  render(<ContactDestinations goes={{ label: "Where", value: "a", places: pair, onChange }} />);
  return { onChange, second: screen.getByRole("radio", { name: "B" }) };
}

const controls = [
  ["radio lines", radioLines],
  ["choice tiles", tiles],
  ["destinations", destinations],
] as const;

/** The click only follows an uncanceled keydown, as a native button activation does. */
it.each(controls)("%s: a fresh Enter takes B, a held one clicks no more", (_name, setup) => {
  const { onChange, second } = setup();
  second.focus();
  if (fireEvent.keyDown(second, { key: "Enter", cancelable: true })) second.click();
  if (fireEvent.keyDown(second, { key: "Enter", repeat: true, cancelable: true })) second.click();
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith("b");
});

it("radio lines: a fresh Enter in a form clicks the submitter once and takes no choice", () => {
  const onChange = vi.fn();
  render(
    <form onSubmit={(event) => event.preventDefault()}>
      <RadioLines label="Where" options={pair} value="a" onChange={onChange} />
      <button type="submit">Send</button>
    </form>,
  );
  const second = screen.getByRole("radio", { name: "B" });
  const submit = screen.getByRole("button", { name: "Send" });
  const pressed = vi.fn((event: Event) => event.preventDefault());
  submit.addEventListener("click", pressed);
  second.focus();
  fireEvent.keyDown(second, { key: "Enter", cancelable: true });
  expect(pressed).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});
