/** @vitest-environment jsdom */
/** A Windows zone name pasted from an Outlook invitation must find its zone. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["America/Los_Angeles", "Europe/Berlin", "America/New_York"],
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

describe("Windows zone names pasted into the zone menu", () => {
  it("Pacific Standard Time offers Los Angeles and picking it works", () => {
    const { pick, close } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "Pacific Standard Time" } });
    const item = screen.getByRole("menuitemradio", { name: "America/Los Angeles" });
    fireEvent.click(item);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/Los_Angeles");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("W. Europe Standard Time offers Berlin", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "W. Europe Standard Time" } });
    expect(screen.getByRole("menuitemradio", { name: "Europe/Berlin" })).toBeDefined();
  });

  it("New Yor still offers New York", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "New Yor" } });
    expect(screen.getByRole("menuitemradio", { name: "America/New York" })).toBeDefined();
  });
});
