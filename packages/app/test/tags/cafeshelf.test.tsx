/** @vitest-environment jsdom */
/**
 * THE RAIL'S NEW-TAG FIELD AND AN ACCENTED NAME: with Café stored, pasting the same name written with a combining
 * accent warns and commits nothing; the name without the accent then records as its own new tag.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const ONE: EngineMessage = letter("m1");
const TAGS = { "tag:cafe": { id: "cafe", name: "Café", hue: "moss" } };

function openField() {
  const rail = within(screen.getByRole("navigation", { name: "Places" }));
  fireEvent.click(rail.getByRole("button", { name: "Tags", expanded: false }));
  fireEvent.click(rail.getByRole("button", { name: "New tag" }));
  return { rail, field: rail.getByRole("textbox", { name: "New tag" }) };
}

describe("the rail's new tag against an accented name", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  afterEach(() => localStorage.clear());

  it("a combining accent warns and commits nothing, then the plain name records", async () => {
    const { mail } = listSeat({ letters: [ONE], more: TAGS, first: "#/ohbox" });
    const { rail, field } = openField();
    fireEvent.change(field, { target: { value: "Cafe\u0301" } });
    expect(rail.getByRole("status").textContent).toContain("Café");
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(mail.mutations).toHaveLength(0));
    expect(field.isConnected).toBe(true);
    fireEvent.change(field, { target: { value: "Cafe" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(mail.mutations).toEqual([{ kind: "tag_create", tagId: expect.any(String), name: "Cafe" }]),
    );
    expect(rail.queryByRole("textbox", { name: "New tag" })).toBeNull();
  });
});
