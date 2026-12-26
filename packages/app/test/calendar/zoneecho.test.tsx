/** @vitest-environment jsdom */
/** The empty-search note lives in one standing status region, so readers catch every change. */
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

describe("the zone menu status region", () => {
  it("keeps one status node from mount through a missing match", () => {
    menu();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "missing" } });
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("No time zone matches your search.");
  });

  it("empties the same status node again when a zone is found and picked", () => {
    const { pick } = menu();
    const status = screen.getByRole("status");
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "missing" } });
    expect(status.textContent).toBe("No time zone matches your search.");
    fireEvent.change(box, { target: { value: "zurich" } });
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Europe/Zurich" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("Europe/Zurich");
  });
});
