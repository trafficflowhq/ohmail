/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Page({ choose }: { choose: (to: string) => void }) {
  const placeOf = usePlaceKey();
  const keys = (event: KeyboardEvent): void => {
    const place = placeOf(event);
    if (place !== undefined && place !== "first") choose(place.to);
  };
  return <div role="group" aria-label="held" tabIndex={0} onKeyDown={keys} />;
}

it("a pointer press on the group ends the armed prefix: a lone x stays a key of its own", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
  render(<Page choose={(to) => chosen.push(to)} />);
  const group = screen.getByRole("group");
  group.focus();
  expect(fireEvent.keyDown(group, { key: "s" })).toBe(false);
  fireEvent.pointerDown(group);
  const afterClick = fireEvent.keyDown(group, { key: "x" });
  expect(afterClick).toBe(true);
  expect(chosen).toEqual([]);
});

it("a blur of the window and back ends the armed prefix: the next key starts over", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
  render(<Page choose={(to) => chosen.push(to)} />);
  const group = screen.getByRole("group");
  group.focus();
  expect(fireEvent.keyDown(group, { key: "s" })).toBe(false);
  window.dispatchEvent(new window.Event("blur"));
  window.dispatchEvent(new window.Event("focus"));
  const afterReturn = fireEvent.keyDown(group, { key: "x" });
  expect(afterReturn).toBe(true);
  expect(chosen).toEqual([]);
});

it("keys in time still decide while the group keeps focus", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
  render(<Page choose={(to) => chosen.push(to)} />);
  const group = screen.getByRole("group");
  group.focus();
  fireEvent.keyDown(group, { key: "s" });
  expect(fireEvent.keyDown(group, { key: "x" })).toBe(false);
  expect(chosen).toEqual(["spam"]);
});
