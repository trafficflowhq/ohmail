/** @vitest-environment jsdom */
/** The zone picker focuses the search field on open (not the UTC option), and typing Tokyo finds it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["Europe/Copenhagen", "Asia/Tokyo", "America/New_York"],
}));

afterEach(cleanup);

describe("ZoneMenu focus on open", () => {
  it("the search field has focus when the menu opens", () => {
    const pick = vi.fn();
    const close = vi.fn();
    render(
      <Words>
        <ZoneMenu anchor={document.body} zone="UTC" close={close} pick={pick} />
      </Words>,
    );
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Find a time zone" }));
  });

  it("leaves the search field alone under a finger, so no keyboard covers the list", () => {
    const finger = document.createElement("style");
    finger.textContent = "* { --oh-touch: 1 }";
    document.head.append(finger);
    try {
      render(
        <Words>
          <ZoneMenu anchor={document.body} zone="UTC" close={vi.fn()} pick={vi.fn()} />
        </Words>,
      );
      expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Find a time zone" }));
    } finally {
      finger.remove();
    }
  });

  it("typing Tokyo finds Asia/Tokyo and picks it", () => {
    const pick = vi.fn();
    const close = vi.fn();
    render(
      <Words>
        <ZoneMenu anchor={document.body} zone="UTC" close={close} pick={pick} />
      </Words>,
    );
    const input = screen.getByRole("textbox", { name: "Find a time zone" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Tokyo" } });
    expect(screen.queryByRole("menuitemradio", { name: "Europe/Copenhagen" }), "the others leave").toBeNull();
    expect(screen.getByRole("menuitemradio", { name: "Asia/Tokyo" })).toBeTruthy();
    expect(pick).toHaveBeenCalledTimes(0);
    expect(close).toHaveBeenCalledTimes(0);
  });

  it("clicking the choice picks it and closes once", () => {
    const pick = vi.fn();
    const close = vi.fn();
    render(
      <Words>
        <ZoneMenu anchor={document.body} zone="UTC" close={close} pick={pick} />
      </Words>,
    );
    const input = screen.getByRole("textbox", { name: "Find a time zone" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Tokyo" } });
    expect(screen.queryByRole("menuitemradio", { name: "Europe/Copenhagen" }), "the others leave").toBeNull();
    screen.getByRole("menuitemradio", { name: "Asia/Tokyo" }).click();
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("Asia/Tokyo");
    expect(close).toHaveBeenCalledTimes(1);
  });
});
