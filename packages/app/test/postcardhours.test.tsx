/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  SavedOhboxList,
  type OhboxStartup,
  type SavedOhbox,
  type SavedOhboxRow,
} from "../src/ohbox/SavedOhbox.js";

afterEach(() => {
  cleanup();
});

const readWords = { read: "Read", unread: "Unread" };

function paint(rows: SavedOhboxRow[]): OhboxStartup {
  const saved: SavedOhbox = {
    atTop: true,
    anchor: { id: rows[0]?.id ?? "", offset: 0 },
    groups: [{ label: "New", heading: false, rows }],
  };
  const startup: OhboxStartup = { launch: { saved, pressed: null }, save: vi.fn() };
  render(<SavedOhboxList {...{ saved, title: "Ohbox", startup, readWords }} />);
  return startup;
}

describe("the desktop ohbox says arrival time while a saved viewport is opening", () => {
  it("names arrival and read state for a read and an unread saved row", () => {
    paint([
      { id: "a", who: "Ada", subject: "Notes", preview: "", when: "09:00", unread: false },
      { id: "b", who: "Ada", subject: "Notes", preview: "", when: "10:00", unread: true },
    ]);
    const buttons = screen.getAllByRole("button", { name: "Ada: Notes" });
    expect(buttons).toHaveLength(2);
    expect(buttons.map((button) => button.getAttribute("aria-description"))).toEqual([
      "09:00 · Read",
      "10:00 · Unread",
    ]);
  });

  it("says only when for a row whose read state was not saved, and opens it", () => {
    const startup = paint([{ id: "a", who: "Ada", subject: "Notes", preview: "", when: "Today" }]);
    const button = screen.getByRole("button", { name: "Ada: Notes" });
    expect(button.getAttribute("aria-description")).toBe("Today");
    fireEvent.click(button);
    expect(startup.launch.pressed).toBe("a");
  });
});
