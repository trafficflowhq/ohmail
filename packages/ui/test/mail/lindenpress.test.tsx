/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Row } from "../../src/mail/index.js";

afterEach(cleanup);

const setup = (onKeyDown?: (event: { key: string }) => void) => {
  const pick = vi.fn();
  const done = vi.fn();
  const row = (
    <Row
      who="Sam"
      subject="Ticket"
      people={[{ name: "Sam", address: "" }]}
      listing={{ name: "Sam: Ticket", selected: false }}
      selection={{ label: "Select the message", active: false, onPress: pick }}
      picked={false}
      quick={{ label: "Done", icon: "check", onPress: done }}
    />
  );
  render(onKeyDown ? <div onKeyDown={onKeyDown}>{row}</div> : row);
  return { pick, done };
};

it("a held Enter on the selection circle acts once", () => {
  const { pick } = setup();
  const button = screen.getByRole("button", { name: "Select the message" });
  button.focus();
  const first = fireEvent.keyDown(button, { key: "Enter" });
  const repeat = fireEvent.keyDown(button, { key: "Enter", repeat: true });
  if (first) button.click();
  if (repeat) button.click();
  expect([first, repeat]).toEqual([true, false]);
  expect(pick).toHaveBeenCalledTimes(1);
});

it("a held Enter on the quick button acts once", () => {
  const { done } = setup();
  const button = screen.getByRole("button", { name: "Done" });
  button.focus();
  const first = fireEvent.keyDown(button, { key: "Enter" });
  const repeat = fireEvent.keyDown(button, { key: "Enter", repeat: true });
  if (first) button.click();
  if (repeat) button.click();
  expect([first, repeat]).toEqual([true, false]);
  expect(done).toHaveBeenCalledTimes(1);
});

it("a fresh Space still presses and does not bubble", () => {
  const bubble = vi.fn();
  setup(bubble);
  const button = screen.getByRole("button", { name: "Select the message" });
  button.focus();
  const fresh = fireEvent.keyDown(button, { key: " " });
  expect(fresh).toBe(true);
  expect(bubble).not.toHaveBeenCalled();
});
