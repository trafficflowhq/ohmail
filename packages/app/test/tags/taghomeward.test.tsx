/** @vitest-environment jsdom */
/**
 * AFTER NAMING A TAG THE KEYBOARD GOES BACK TO THE RAIL: Escape or Enter leaves the field, and the replacement
 * "New tag" button takes the focus back; a blur onto another control leaves the focus there.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const ONE: EngineMessage = letter("m1");
const TAGS = { "tag:red": { id: "red", name: "Red Clay", hue: "moss" } };

function openField() {
  const rail = within(screen.getByRole("navigation", { name: "Places" }));
  fireEvent.click(rail.getByRole("button", { name: "Tags", expanded: false }));
  fireEvent.click(rail.getByRole("button", { name: "New tag" }));
  return { rail, field: rail.getByRole("textbox", { name: "New tag" }) };
}

describe("the keyboard returns to the rail after naming a tag", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  afterEach(() => localStorage.clear());

  it("Escape hands focus back to the new tag entry", () => {
    listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(rail.getByRole("button", { name: "New tag" }));
  });

  it("Enter on a name hands focus back to the new tag entry", async () => {
    const { mail } = listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    fireEvent.change(field, { target: { value: "Clay" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(mail.mutations).toHaveLength(1));
    expect(document.activeElement).toBe(rail.getByRole("button", { name: "New tag" }));
  });

  it("a blur onto another control keeps the focus there", async () => {
    listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    const fold = rail.getByRole("button", { name: "Tags", expanded: true });
    fold.focus();
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "New tag" })).toBeNull());
    expect(document.activeElement).toBe(fold);
  });
});
