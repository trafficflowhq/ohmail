/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoticeSlot, type SlotNotice } from "../../src/base/Feedback/NoticeSlot.js";

afterEach(cleanup);

const THREE: SlotNotice[] = [
  { id: "a", rank: 0, title: "Busy", line: "Wait" },
  { id: "b", rank: 1, title: "Offline", line: "Team" },
  { id: "c", rank: 2, title: "Offline", line: "Travel" },
];

function slot(notices: SlotNotice[], onFront = vi.fn(), onOpen = vi.fn()) {
  return (
    <NoticeSlot
      place="bar"
      notices={notices}
      onFront={onFront}
      open
      onOpen={onOpen}
      more={{ label: "2 more", name: "More" }}
    />
  );
}

describe("the queued notices in the menu", () => {
  it("tells equally named ones apart by their plain detail, and shows only the title", () => {
    const onFront = vi.fn();
    const onOpen = vi.fn();
    render(slot(THREE, onFront, onOpen));
    const team = screen.getByRole("menuitem", { name: "Offline Team" });
    const travel = screen.getByRole("menuitem", { name: "Offline Travel" });
    expect(team.textContent).toBe("Offline");
    expect(travel.textContent).toBe("Offline");
    fireEvent.click(travel);
    expect(onFront).toHaveBeenCalledWith("c");
    expect(onOpen).toHaveBeenCalledWith(false);
  });

  it("leaves a notice named once by its title alone, detail unspoken", () => {
    const { rerender } = render(slot(THREE));
    rerender(
      slot([
        { id: "d", rank: 0, title: "Busy", line: "Wait" },
        { id: "u", rank: 1, title: "Update", line: "Ready" },
      ]),
    );
    const item = screen.getByRole("menuitem", { name: "Update" });
    expect(item.textContent).toBe("Update");
  });
});
