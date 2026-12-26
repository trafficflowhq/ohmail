/** @vitest-environment jsdom */
/**
 * THE RAIL'S NEW-TAG FIELD SPEAKS THE CHECKED NAME: a draft with mixed gaps (a nonbreaking space, then two spaces)
 * reads and commits as the single-spaced name the model checked and the server would store, not the typed gaps.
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

describe("the rail's new tag with mixed gaps", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  afterEach(() => localStorage.clear());

  it("a taken name reads with single spaces and Enter commits nothing", async () => {
    const { mail } = listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    fireEvent.change(field, { target: { value: "Red\u00a0  Clay" } });
    expect(rail.getByRole("status").textContent).toContain("Red Clay");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(mail.mutations).toHaveLength(0));
    expect(field.isConnected).toBe(true);
  });

  it("Enter records the single-spaced name and closes the field", async () => {
    const { mail } = listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    fireEvent.change(field, { target: { value: "  Blue\u00a0  Clay  " } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(mail.mutations).toEqual([{ kind: "tag_create", tagId: expect.any(String), name: "Blue Clay" }]),
    );
    expect(rail.queryByRole("textbox", { name: "New tag" })).toBeNull();
  });
});
