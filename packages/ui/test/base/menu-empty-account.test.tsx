/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MenuGroup, MenuItem } from "../../src/base/index.js";

afterEach(cleanup);

describe("MenuGroup with an empty account", () => {
  function TwoGroups() {
    return (
      <div role="menu">
        <MenuGroup title="Team">
          <MenuItem many checked onPress={() => {}}>
            Show Team
          </MenuItem>
        </MenuGroup>
        <MenuGroup title="Travel">{[]}</MenuGroup>
      </div>
    );
  }

  it("keeps the heading of an empty group but says no group", () => {
    render(<TwoGroups />);
    expect(screen.getByRole("heading", { name: "Travel", level: 4 })).toBeDefined();
    expect(screen.queryByRole("group", { name: "Travel" })).toBeNull();
    expect(screen.getAllByRole("group")).toHaveLength(1);
  });

  it("keeps the checked item of a populated group", () => {
    render(<TwoGroups />);
    const team = screen.getByRole("group", { name: "Team" });
    const item = within(team).getByRole("menuitemcheckbox", { name: "Show Team" });
    expect(item.getAttribute("aria-checked")).toBe("true");
  });
});
