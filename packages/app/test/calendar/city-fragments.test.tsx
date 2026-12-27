/** @vitest-environment jsdom */
/** German city fragments find the zone the menu shows under its English name. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["Europe/Copenhagen", "Europe/Warsaw", "America/New_York"],
}));

afterEach(cleanup);

function menu() {
  const pick = vi.fn();
  const close = vi.fn();
  render(
    <Words>
      <ZoneMenu anchor={document.body} zone="UTC" close={close} pick={pick} />
    </Words>,
  );
  return { pick, close };
}

function type(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Find a time zone" }), {
    target: { value },
  });
}

describe("German city fragments in the zone menu", () => {
  it("a German fragment of a city finds the zone and picks it", () => {
    const { pick, close } = menu();
    type("Kopenh");
    expect(screen.getByRole("menuitemradio", { name: "Europe/Copenhagen" })).toBeTruthy();
    type("Europe/Warsch");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Europe/Warsaw" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("Europe/Warsaw");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the start of a name with a space in it finds the zone", () => {
    menu();
    type("New Yo");
    expect(screen.getByRole("menuitemradio", { name: "America/New York" })).toBeTruthy();
  });

  it("an id typed with underscores still finds its zone", () => {
    menu();
    type("America/New_York");
    expect(screen.getByRole("menuitemradio", { name: "America/New York" })).toBeTruthy();
  });
});
