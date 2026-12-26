import { describe, expect, it, vi } from "vitest";
import { placeLabelOver } from "../../src/reader/press-words.js";

/** A folder as the person reads it must never read names the folder holds from Object's prototype. */

const VIEW_WORD = vi.fn((view: string) => {
  view.split(".");
  return view === "ohbox" ? "Ohbox" : "";
});

describe("placeLabelOver", () => {
  it("says constructor and toString as their own names, without asking the reader", () => {
    VIEW_WORD.mockClear();
    const place = placeLabelOver(VIEW_WORD);
    expect(place("constructor")).toBe("constructor");
    expect(place("toString")).toBe("toString");
    expect(VIEW_WORD).not.toHaveBeenCalled();
  });

  it("says INBOX in its place's word, once", () => {
    VIEW_WORD.mockClear();
    const place = placeLabelOver(VIEW_WORD);
    expect(place("INBOX")).toBe("Ohbox");
    expect(VIEW_WORD).toHaveBeenCalledTimes(1);
    expect(VIEW_WORD).toHaveBeenCalledWith("ohbox");
  });
});
