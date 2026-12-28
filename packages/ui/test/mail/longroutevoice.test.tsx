/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ActionPanel } from "../../src/mail/Reading/ActionPanel.js";

afterEach(cleanup);

/* A reader that takes no aria-description hears the words from the hidden node it describes itself by. */
function spokenDescription(button: Element): string | null {
  const id = button.getAttribute("aria-describedby");
  if (!id) return null;
  return document.getElementById(id)?.textContent ?? null;
}

function panel() {
  return (
    <ActionPanel
      label="Actions"
      items={[
        {
          id: "place",
          label: "News",
          name: "Route Pro… to News",
          tooltip: "Route Project Newsletter to News",
        },
      ]}
    />
  );
}

it("the full sentence behind a shortened name reaches an older reader", () => {
  render(panel());
  const button = screen.getByRole("button", { name: "Route Pro… to News" });
  expect(button.getAttribute("aria-label")).toBe("Route Pro… to News");
  expect(spokenDescription(button)).toBe("Route Project Newsletter to News");
});

it("a name that says all of it adds nothing", () => {
  const { rerender } = render(panel());
  rerender(
    <ActionPanel
      label="Actions"
      items={[{ id: "place", label: "News", name: "Route to News", tooltip: "Route to News" }]}
    />,
  );
  const button = screen.getByRole("button", { name: "Route to News" });
  expect(button.getAttribute("aria-describedby")).toBeNull();
  expect(button.getAttribute("aria-description")).toBeNull();
  expect(button.getAttribute("data-tip")).toBe("Route to News");
});
