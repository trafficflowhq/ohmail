/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { at, msg, ohbox } from "../ohbox/ohbox-world.js";
import { wideWindow } from "../ohbox/setup.js";

beforeEach(wideWindow);
afterEach(() => {
  cleanup();
  forgetQuick();
});

/** One letter in the list for these cases, so the first result is the one Down would reach. */
const rows = () => ({
  newForYou: [msg({ id: "b", from: "Petra Wyss", subject: "Your talk is on the programme", date: at(9) })],
  previouslySeen: [],
});
const field = () => screen.getByRole("textbox", { name: "Search the Ohbox" });
const type = (words: string) => fireEvent.change(field(), { target: { value: words } });

describe("a modified Down in the list's field", () => {
  it("Shift+ArrowDown and Meta+Shift+ArrowDown leave the caret in the textbox", () => {
    ohbox(rows());
    field().focus();
    type("petra");
    expect(fireEvent.keyDown(field(), { key: "ArrowDown", shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(field());
    expect(fireEvent.keyDown(field(), { key: "ArrowDown", shiftKey: true, metaKey: true })).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  it("plain ArrowDown still goes to the first result", () => {
    ohbox(rows());
    field().focus();
    type("petra");
    expect(fireEvent.keyDown(field(), { key: "ArrowDown" })).toBe(false);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Petra Wyss: Your talk is on the programme",
    );
  });
});
