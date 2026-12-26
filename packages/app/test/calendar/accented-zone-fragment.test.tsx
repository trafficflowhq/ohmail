/** @vitest-environment jsdom */
/** An accented fragment finds the zone whose id carries the plain spelling. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZoneMenu } from "../../src/calendar/ZoneMenu.js";
import { Words } from "../support/range-world.js";

vi.mock("../../src/calendar/zone-names.js", async (original) => ({
  ...(await original<typeof import("../../src/calendar/zone-names.js")>()),
  knownZones: () => ["Europe/Zurich", "America/Sao_Paulo"],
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

describe("an accented fragment in the zone menu", () => {
  it("the fragment with an accented letter finds the zone and picks it", () => {
    const { pick, close } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "Zür" } });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Europe/Zurich" }));
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("Europe/Zurich");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a pasted id with an accented city still finds the zone", () => {
    const { pick } = menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "America/São_Paulo" } });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "America/Sao Paulo" }));
    expect(pick).toHaveBeenCalledWith("America/Sao_Paulo");
  });

  it("a word no zone answers to still shows the note", () => {
    menu();
    const box = screen.getByRole("textbox", { name: "Find a time zone" });
    fireEvent.change(box, { target: { value: "missing" } });
    expect(screen.getByRole("status").textContent).toBe("No time zone matches your search.");
    expect(screen.queryByRole("menuitemradio", { name: "Europe/Zurich" })).toBeNull();
  });
});
