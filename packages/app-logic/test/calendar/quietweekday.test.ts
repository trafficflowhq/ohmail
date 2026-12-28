import { describe, expect, it } from "vitest";
import { explicitlyHidden } from "../../src/calendar/window.js";
import { OWN, invitation } from "./invitations/fixtures.js";

const master = invitation("weekly", "20261109", {
  hideAttendee: OWN,
  hiddenOccurrences: [""],
  organizer: { name: null, address: "marco@example.org" },
});

const changed = {
  ...master,
  id: "moved",
  recurrenceId: String(Date.UTC(2026, 10, 16, 8)),
  hiddenOccurrences: [],
  organizer: { name: null, address: "Marco@EXAMPLE.org" },
};

describe("a hidden series stays hidden when the organizer changes spelling", () => {
  it("a changed copy with the same organizer in different capitals stays hidden", () => {
    expect(explicitlyHidden(changed, master, changed.recurrenceId, "owner")).toBe(true);
  });

  it("a changed copy with another organizer stays visible", () => {
    const other = {
      ...changed,
      organizer: { name: null, address: "other@example.org" },
    };
    expect(explicitlyHidden(other, master, other.recurrenceId, "owner")).toBe(false);
  });
});
