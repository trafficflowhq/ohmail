/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GroupHeading } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
});

describe("the filter heading's menu state", () => {
  it("reports its expanded state while it opens a menu, both shut and open", () => {
    const { rerender } = render(
      <GroupHeading opensMenu expanded={false} count="3">
        All
      </GroupHeading>,
    );
    const button = screen.getByRole("button", { name: /All/ });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    rerender(
      <GroupHeading opensMenu expanded={true} count="3">
        All
      </GroupHeading>,
    );
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("stays without an expanded state when a menu heading has none", () => {
    const { rerender } = render(
      <GroupHeading opensMenu count="3">
        All
      </GroupHeading>,
    );
    const button = screen.getByRole("button", { name: /All/ });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.hasAttribute("aria-expanded")).toBe(false);
    rerender(
      <GroupHeading opensMenu expanded={true} count="3">
        All
      </GroupHeading>,
    );
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });
});
