/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Switch } from "../../src/base/Primitives/Switch.js";

afterEach(cleanup);

describe("the switch explanation is heard when aria-description is skipped", () => {
  it("hears a labelled switch with its description after the attribute is removed", () => {
    const { container } = render(
      <Switch label="Network" description="Port information" on={false} labelled />,
    );
    container.querySelector('[role="switch"]')?.removeAttribute("aria-description");
    const button = screen.getByRole("switch", { name: "Network", description: "Port information" });
    expect(button.getAttribute("aria-checked")).toBe("false");
  });

  it("uses the existing description sentence and adds no hidden node", () => {
    render(
      <>
        <span id="note">External</span>
        <Switch label="Server" description="Port information" describedBy="note" on={false} />
      </>,
    );
    const button = screen.getByRole("switch", { name: "Server", description: "External" });
    expect(button.getAttribute("aria-describedby")).toBe("note");
    expect(document.querySelectorAll("[hidden]")).toHaveLength(0);
  });
});
