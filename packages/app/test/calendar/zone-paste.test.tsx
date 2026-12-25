/** @vitest-environment jsdom */
/** A pasted zone id, with its underscores, finds the zone the menu shows with spaces. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["America/New_York", "Europe/Zurich"],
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

describe("a pasted zone id in the zone menu", () => {
  it("a pasted id with underscores and around it finds the zone and picks it", () => {
    const { pick, close } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: " America/New_York " } });
    const item = screen.getByRole("menuitemradio", { name: "America/New York" });
    fireEvent.click(item);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/New_York");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a city name still finds the zone", () => {
    const { pick } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "new york" } });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/New York" }));
    expect(pick).toHaveBeenCalledWith("America/New_York");
  });

  it("a word no zone answers to still shows the note", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "missing" } });
    expect(screen.getByRole("status").textContent).toBe("No time zone matches your search.");
    expect(screen.queryByRole("menuitemradio", { name: "America/New York" })).toBeNull();
  });
});
