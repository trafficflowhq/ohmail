/** @vitest-environment jsdom */
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailRow } from "../../src/place-list/MailRowMenu.js";

/**
 * Two letters from one sender in a folder: each circle names its own letter, so a reader tabbing the circles
 * hears which letter the button picks, and a Shift-click extends the pick to that letter alone.
 */

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("../../src/frame/windows.js", () => ({
  useMessageWindow: () => undefined,
}));

afterEach(cleanup);

function drawRow(subject: string, onPress: () => void) {
  return (
    <MailRow
      who="Sam"
      people={[{ name: "Sam", address: "" }]}
      subject={subject}
      listing={{ name: `Sam: ${subject}`, selected: false }}
      selection={{
        label: "Select the message",
        active: false,
        onPress: onPress as (extend: boolean) => void,
      }}
    />
  );
}

it("each circle describes the letter it picks", () => {
  render(
    <>
      {drawRow("Train", vi.fn())}
      {drawRow("Hotel", vi.fn())}
    </>,
  );
  const circles = screen.getAllByRole("button", { name: "Select the message" });
  expect(circles).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Select the message", description: "Sam: Train" })).toBeDefined();
  expect(screen.getByRole("button", { name: "Select the message", description: "Sam: Hotel" })).toBeDefined();
});

it("a Shift-click on the Hotel circle picks only the Hotel letter", () => {
  const trainPress = vi.fn();
  const hotelPress = vi.fn();
  render(
    <>
      {drawRow("Train", trainPress)}
      {drawRow("Hotel", hotelPress)}
    </>,
  );
  const hotel = screen.getByRole("button", { name: "Select the message", description: "Sam: Hotel" });
  hotel.removeAttribute("aria-description");
  const again = screen.getByRole("button", { name: "Select the message", description: "Sam: Hotel" });
  fireEvent.click(again, { shiftKey: true });
  expect(hotelPress).toHaveBeenCalledTimes(1);
  expect(hotelPress).toHaveBeenCalledWith(true);
  expect(trainPress).not.toHaveBeenCalled();
});
