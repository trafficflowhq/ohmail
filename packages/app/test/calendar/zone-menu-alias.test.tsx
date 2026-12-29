/** @vitest-environment jsdom */
/** A zone id pasted from a US invitation finds the zone it names. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["Europe/Zurich", "America/New_York", "America/Los_Angeles"],
}));

afterEach(cleanup);

function open() {
  const pick = vi.fn();
  const close = vi.fn();
  render(
    <Words>
      <ZoneMenu anchor={document.body} zone="Europe/Zurich" close={close} pick={pick} />
    </Words>,
  );
  return { pick, close };
}

function type(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Find a time zone" }), {
    target: { value },
  });
}

describe("a zone id pasted from an invitation", () => {
  it("the eastern alias picks the New York zone once and closes once", () => {
    const { pick, close } = open();
    type("US/Eastern");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/New York" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/New_York");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the pacific alias picks the Los Angeles zone once and closes once", () => {
    const { pick, close } = open();
    type("US/Pacific");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/Los Angeles" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/Los_Angeles");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the Etc spelling picks UTC once and closes once", () => {
    const { pick, close } = open();
    type("Etc/UTC");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "UTC" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("UTC");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the plain city search still selects its zone", () => {
    const { pick, close } = open();
    type("New York");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/New York" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("America/New_York");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
