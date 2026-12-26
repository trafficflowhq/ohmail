/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountRow } from "../../src/mail/index.js";

afterEach(cleanup);

describe("the offer of a mailbox row", () => {
  const [homeToggle, officeToggle] = [vi.fn(), vi.fn()];
  const [homePress, officePress] = [vi.fn(), vi.fn()];

  const rows = () => (
    <>
      <AccountRow
        name="Home"
        address="Home"
        state="Disconnected"
        expanded={false}
        onToggle={homeToggle}
        offer={{ label: "Organize here", onPress: homePress }}
      />
      <AccountRow
        name="Office"
        address="Office"
        state="Disconnected"
        expanded={false}
        onToggle={officeToggle}
        offer={{ label: "Organize here", onPress: officePress }}
      />
    </>
  );

  it("each offer is found by its mailbox, said as its description", () => {
    render(rows());
    expect(screen.getByRole("button", { name: "Organize here", description: "Home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Organize here", description: "Office" })).toBeTruthy();
  });

  it("a press runs only its own mailbox, and the row still says its state", () => {
    render(rows());
    fireEvent.click(screen.getByRole("button", { name: "Organize here", description: "Office" }));
    expect(officePress).toHaveBeenCalledTimes(1);
    expect(homePress).not.toHaveBeenCalled();
    expect([homeToggle.mock.calls.length, officeToggle.mock.calls.length]).toEqual([0, 0]);
    expect(screen.getByRole("button", { name: /Office/, description: "Disconnected" })).toBeTruthy();
  });
});
