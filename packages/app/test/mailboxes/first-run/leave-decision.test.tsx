/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { KeyboardEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("leaving the decision and back cancels the armed prefix: a lone x stays a key of its own", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
  function Page() {
    const placeOf = usePlaceKey();
    const keys = (event: KeyboardEvent): void => {
      const place = placeOf(event);
      if (place !== undefined && place !== "first") chosen.push(place.to);
    };
    return (
      <>
        <button onKeyDown={keys} />
        <button onKeyDown={keys} />
      </>
    );
  }
  render(<Page />);
  const [first, sibling] = screen.getAllByRole("button");
  first.focus();
  expect(fireEvent.keyDown(first, { key: "s" })).toBe(false);
  sibling.focus();
  first.focus();
  const afterReturn = fireEvent.keyDown(first, { key: "x" });
  expect(afterReturn).toBe(true);
  expect(chosen).toEqual([]);
});

it("keys in time still decide while the button keeps its focus", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
  function Page() {
    const placeOf = usePlaceKey();
    const keys = (event: KeyboardEvent): void => {
      const place = placeOf(event);
      if (place !== undefined && place !== "first") chosen.push(place.to);
    };
    return <button onKeyDown={keys} />;
  }
  render(<Page />);
  const button = screen.getByRole("button");
  button.focus();
  fireEvent.keyDown(button, { key: "s" });
  fireEvent.keyDown(button, { key: "r" });
  expect(chosen).toEqual(["reads"]);
});
