/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@ohmail/app-logic/keys", () => ({ useOptionalKeyBindings: () => {} }));
vi.mock("../../src/text/index.js", () => ({ useText: () => () => "Back to top" }));

import { StreamBackToTop } from "../../src/stream/StreamBackToTop.js";

afterEach(cleanup);

it("the press returns focus to the scroller when the hidden button held it", () => {
  const scroller = document.createElement("div");
  scroller.tabIndex = -1;
  scroller.scrollTop = 600;
  document.body.append(scroller);
  const press = vi.fn(() => {
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
  });
  render(<StreamBackToTop scroller={scroller} keysHere onPress={press} />);
  const button = screen.getByRole("button", { name: "Back to top" });
  button.focus();
  fireEvent.click(button);
  expect(document.activeElement).toBe(scroller);
  expect(button.getAttribute("aria-hidden")).toBe("true");
  expect(press).toHaveBeenCalledTimes(1);
});

it("a click that did not come from the button leaves focus where it was", () => {
  const scroller = document.createElement("div");
  scroller.tabIndex = -1;
  scroller.scrollTop = 600;
  document.body.append(scroller);
  const press = vi.fn(() => {
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
  });
  render(<StreamBackToTop scroller={scroller} keysHere onPress={press} />);
  const button = screen.getByRole("button", { name: "Back to top" });
  button.focus();
  fireEvent.click(button);
  expect(press).toHaveBeenCalledTimes(1);
  // Back down the list: the way back stands again.
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  const sibling = document.createElement("button");
  document.body.append(sibling);
  sibling.focus();
  fireEvent.click(button);
  expect(document.activeElement).toBe(sibling);
  expect(press).toHaveBeenCalledTimes(2);
  scroller.remove();
  sibling.remove();
});
