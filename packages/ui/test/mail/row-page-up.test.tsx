/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Row, type RowProps } from "../../src/mail/index.js";

afterEach(cleanup);

const person = { name: "One Sender", address: ["person", "example.invalid"].join("@") };
const base: RowProps = {
  who: person.name,
  address: person.address,
  people: [person],
  subject: "A question about the plan",
  preview: "It asks about the plan for Saturday.",
  when: "08:47",
};
const row = () => screen.getByRole("button");

describe("Shift Space on a mail row", () => {
  it("leaves Shift Space to the scroll: no open, no keyboard open", () => {
    const [onOpen, onKeyboardOpen] = [vi.fn(), vi.fn()];
    render(<Row {...base} onOpen={onOpen} onKeyboardOpen={onKeyboardOpen} />);
    row().focus();
    expect(fireEvent.keyDown(row(), { key: " ", shiftKey: true })).toBe(true);
    expect([onOpen.mock.calls.length, onKeyboardOpen.mock.calls.length]).toEqual([0, 0]);
  });

  it("still opens on plain Space, and only through onKeyboardOpen", () => {
    const [onOpen, onKeyboardOpen] = [vi.fn(), vi.fn()];
    render(<Row {...base} onOpen={onOpen} onKeyboardOpen={onKeyboardOpen} />);
    row().focus();
    expect(fireEvent.keyDown(row(), { key: " " })).toBe(false);
    expect([onOpen.mock.calls.length, onKeyboardOpen.mock.calls.length]).toEqual([0, 1]);
  });
});
