/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MenuItem } from "../../src/base/index.js";

afterEach(cleanup);

describe("MenuItem note as spoken description", () => {
  it("labels the note of a plainly named row with its name", () => {
    render(
      <>
        <MenuItem label="New event" note="Mon, 08:00">
          New event
        </MenuItem>
        <MenuItem label="Spam" note="+ abmelden">
          Spam
        </MenuItem>
      </>,
    );
    expect(screen.getByRole("menuitem", { name: "New event", description: "Mon, 08:00" })).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Spam", description: "+ abmelden" })).toBeDefined();
  });

  it("lets an explicit description keep precedence over the note", () => {
    render(
      <MenuItem label="News" description="Daily mail" note="Mon 08:00">
        News
      </MenuItem>,
    );
    const item = screen.getByRole("menuitem", { name: "News", description: "Daily mail" });
    expect(item).toBeDefined();
    expect(item.getAttribute("aria-describedby")).not.toBeNull();
    const described = document.getElementById(item.getAttribute("aria-describedby") ?? "");
    expect(described?.textContent).toBe("Daily mail");
  });
});
