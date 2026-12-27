/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
});

function renderPage(chosen: string[]): void {
  function Page() {
    const placeOf = usePlaceKey();
    return (
      <button
        onKeyDown={(event) => {
          const place = placeOf(event);
          if (place !== undefined && place !== "first") chosen.push(place.to);
        }}
      />
    );
  }
  render(<Page />);
}

it("a shortcut ignores the caps lock: upper-case o, then s, r choose ohbox and reads", () => {
  const chosen: string[] = [];
  renderPage(chosen);
  const press = (key: string) => fireEvent.keyDown(screen.getByRole("button"), { key });
  press("O");
  press("S");
  press("R");
  expect(chosen).toEqual(["ohbox", "reads"]);
});

it("a shortcut refuses shift: shift o chooses nothing and leaves the press uncancelled", () => {
  const chosen: string[] = [];
  renderPage(chosen);
  const uncancelled = fireEvent.keyDown(screen.getByRole("button"), { key: "o", shiftKey: true });
  expect(chosen).toEqual([]);
  expect(uncancelled).toBe(true);
});

it("plain lowercase s then r still chooses only reads", () => {
  const chosen: string[] = [];
  renderPage(chosen);
  const press = (key: string) => fireEvent.keyDown(screen.getByRole("button"), { key });
  press("s");
  press("r");
  expect(chosen).toEqual(["reads"]);
});
