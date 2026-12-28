/** @vitest-environment jsdom */
/** A pasted zone id may hide narrow spaces; the menu still finds the zone. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["America/New_York", "America/Sao_Paulo"],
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

describe("zone names with odd whitespace in the zone menu", () => {
  it("a nonbreaking space inside the city still offers the zone", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: `New${String.fromCharCode(160)}York` } });
    expect(screen.getByRole("menuitemradio", { name: "America/New York" })).toBeDefined();
  });

  it("repeated ordinary spaces still offer the zone", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "New   Yor" } });
    expect(screen.getByRole("menuitemradio", { name: "America/New York" })).toBeDefined();
  });

  it("a narrow space before the city finds and picks the zone", () => {
    const { pick, close } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, {
      target: { value: `S${String.fromCharCode(225)}o${String.fromCharCode(8239)}Paulo` },
    });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/Sao Paulo" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/Sao_Paulo");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("an ordinary search still shows the checked zone", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "UTC" } });
    expect(screen.getByRole("menuitemradio", { name: "UTC", checked: true })).toBeDefined();
  });
});
