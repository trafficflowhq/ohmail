/** @vitest-environment jsdom */
/** The zone choices sit in a menu of their own inside the card. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["Europe/Zurich"],
}));

afterEach(cleanup);

function menu(): { pick: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
  const pick = vi.fn();
  const close = vi.fn();
  render(
    <Words>
      <ZoneMenu anchor={document.body} zone="UTC" close={close} pick={pick} />
    </Words>,
  );
  return { pick, close };
}

describe("the time zone choices have their own menu", () => {
  it("the dialog holds a textbox beside one menu with the two radio items", () => {
    menu();
    const dialog = screen.getByRole("dialog", { name: "Time zone" });
    const list = screen.getByRole("menu", { name: "Time zone" });
    expect(dialog.contains(list)).toBe(true);
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    expect(dialog.contains(box)).toBe(true);
    expect(list.contains(box)).toBe(false);
    expect(list.querySelectorAll('[role="menuitemradio"]')).toHaveLength(2);
    expect(screen.getByRole("menuitemradio", { name: "UTC" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Europe/Zurich" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("a word no zone answers to shows the note and no menu", () => {
    const { pick, close } = menu();
    fireEvent.change(screen.getByRole("textbox", { name: "Find a time zone" }), {
      target: { value: "zzzzz" },
    });
    const dialog = screen.getByRole("dialog", { name: "Time zone" });
    expect(dialog.contains(screen.getByRole("status"))).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(pick).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});
