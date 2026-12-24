/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SEQUENCE_MS } from "@ohmail/app-logic/keys";
import { afterEach, expect, it, vi } from "vitest";
import { usePlaceKey } from "../../../src/mailboxes/first-run/place-key.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the first run takes the Screener's keys: o and n alone, News, Receipts and Spam after s, in time", () => {
  vi.useFakeTimers();
  const chosen: string[] = [];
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
  const press = (key: string, more = {}) => fireEvent.keyDown(screen.getByRole("button"), { key, ...more });
  for (const key of ["r", "c", "x"]) press(key);
  press("s");
  vi.advanceTimersByTime(SEQUENCE_MS);
  press("r");
  press("s");
  press("r", { isComposing: true });
  press("r");
  expect(chosen).toEqual([]);
  for (const keys of ["o", "sr", "sc", "n", "sx"]) for (const key of keys) press(key);
  expect(chosen).toEqual(["ohbox", "reads", "receipts", "screened", "spam"]);
});
